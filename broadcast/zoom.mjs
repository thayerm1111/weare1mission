import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';

const testing = process.env.NODE_ENV === 'test';
const rtmpPort = testing && process.env.TEST_RTMP_PORT ? Number(process.env.TEST_RTMP_PORT) : 1935;
export const privateRtmpPort = testing && process.env.TEST_PRIVATE_RTMP_PORT ? Number(process.env.TEST_PRIVATE_RTMP_PORT) : 1938;
const controlPort = testing && process.env.TEST_CONTROL_PORT ? Number(process.env.TEST_CONTROL_PORT) : 1936;
const callbackPort = testing && process.env.TEST_CALLBACK_PORT ? Number(process.env.TEST_CALLBACK_PORT) : 1937;
const nginxBin = (testing && process.env.TEST_NGINX_BIN) || '/usr/sbin/nginx';
const rtmpModule = (testing && process.env.TEST_RTMP_MODULE) || '/usr/lib/nginx/modules/ngx_rtmp_module.so';

export async function runZoomEdge(root, { publish, done, failed }) {
  const callback = createServer(async (req, res) => {
    const reply = status => { res.writeHead(status); res.end(); };
    if (req.method !== 'POST' || !['/publish', '/done'].includes(req.url)) return reply(404);
    try {
      let body = '';
      for await (const part of req) {
        if (body.length + part.length > 4096) return reply(413);
        body += part.toString();
      }
      const data = new URLSearchParams(body);
      if (['app', 'name', 'clientid'].some(key => data.getAll(key).length !== 1) || data.get('app') !== 'zoom' ||
          data.get('name') !== 'live' || !/^\d{1,15}$/.test(data.get('clientid') || '')) return reply(403);
      const client = data.get('clientid');
      if (req.url === '/done') { done(client); return reply(200); }
      if (data.getAll('token').length !== 1) return reply(403);
      reply(await publish(client, data.get('token')) ? 200 : 403);
    } catch { if (!res.headersSent) reply(400); }
  });
  callback.requestTimeout = 6000;
  callback.listen(callbackPort, '127.0.0.1');
  await once(callback, 'listening');
  // nginx handles RTMP handshakes. The callback and raw playback are local-only.
  // The publisher's query string is never written to a log or passed to ffmpeg.
  const config = `load_module "${rtmpModule}";
    daemon off; master_process off; worker_processes 1;
    pid "${root}/nginx.pid"; error_log /dev/null crit;
    events { worker_connections 256; }
    rtmp { access_log off; server { listen ${rtmpPort}; chunk_size 4096; timeout 45s; ping 15s; ping_timeout 10s;
      application zoom { live on; record off; drop_idle_publisher 30s;
        deny play all; push rtmp://127.0.0.1:${privateRtmpPort}/internal;
        on_publish http://127.0.0.1:${callbackPort}/publish;
        on_publish_done http://127.0.0.1:${callbackPort}/done;
      }
    } server { listen 127.0.0.1:${privateRtmpPort};
      application internal { live on; record off; }
    } }
    http { access_log off;
      client_body_temp_path "${root}/body"; proxy_temp_path "${root}/proxy";
      fastcgi_temp_path "${root}/fastcgi"; uwsgi_temp_path "${root}/uwsgi"; scgi_temp_path "${root}/scgi";
      server { listen 127.0.0.1:${controlPort}; location /control { rtmp_control drop; } }
    }`;
  const configPath = path.join(root, 'nginx.conf');
  await writeFile(configPath, config, { mode: 0o600 });
  const child = spawn(nginxBin, ['-p', root, '-c', configPath, '-e', '/dev/null'], { stdio: ['ignore', 'ignore', 'inherit'] });
  let stopped = false;
  const onFailure = () => { if (!stopped) { stopped = true; callback.close(); failed(); } };
  child.on('error', onFailure);
  child.on('exit', onFailure);
  for (let attempt = 0; attempt < 50; attempt++) {
    if (stopped) throw Error('Zoom ingress failed to start');
    const available = await new Promise(resolve => {
      const socket = connect(rtmpPort, '127.0.0.1');
      socket.once('connect', () => { socket.destroy(); resolve(true); });
      socket.once('error', () => resolve(false));
    });
    if (available) return () => { stopped = true; callback.close(); child.kill('SIGTERM'); };
    await delay(60);
  }
  child.kill('SIGTERM');
  throw new Error('Zoom ingress readiness timeout');
}

export async function dropZoomPublisher(client) {
  await fetch(`http://127.0.0.1:${controlPort}/control/drop/publisher?app=zoom&name=live&clientid=${client}`, { signal: AbortSignal.timeout(1000) }).catch(() => {});
}
