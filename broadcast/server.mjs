import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdir, readFile, rm, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { WebSocket, WebSocketServer } from 'ws';
import { dropZoomPublisher, privateRtmpPort, runZoomEdge } from './zoom.mjs';

const port = Number(process.env.PORT || 8080);
const publicOrigin = new URL(process.env.PUBLIC_BASE_URL || (process.env.RAILWAY_PUBLIC_DOMAIN
  ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : `http://localhost:${port}`)).origin;
const allowedOrigins = new Set((process.env.STREAM_ALLOWED_ORIGINS ||
  'https://weare1mission.com,https://www.weare1mission.com,https://floor.weare1mission.com').split(',').map(s => s.trim()).filter(Boolean));
const authOrigin = process.env.NODE_ENV === 'test' && process.env.TEST_REDEEM_PORT
  ? `http://127.0.0.1:${Number(process.env.TEST_REDEEM_PORT)}` : 'https://weare1mission.com';
const root = path.join(tmpdir(), `one-mission-broadcast-${port}`);
await rm(root, { recursive: true, force: true });
await mkdir(root, { recursive: true, mode: 0o700 });

let pendingVerification = 0;
let host = null;
let closing = false;
const sockets = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 * 1024, perMessageDeflate: false });

async function authenticate(token, zoom = false) {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token) || pendingVerification >= 8) return false;
  pendingVerification++;
  try {
    const response = await fetch(authOrigin + (zoom ? '/api/stream/zoom/verify' : '/api/stream/redeem'), { method: 'POST', redirect: 'error',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }),
      signal: AbortSignal.timeout(4000) });
    return response.status === 200 && (await response.json()).valid === true;
  } catch { return false; }
  finally { pendingVerification--; }
}

function json(res, status, data, headOnly = false) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' });
  res.end(headOnly ? undefined : JSON.stringify(data));
}

// Revalidate a playlist against the same private admission that guards chat.
// The relay never receives names, emails, database credentials or a chat pass.
const validations = new Map();
const pendingChecks = new Map();
const cacheTime = process.env.NODE_ENV === 'test' ? 500 : 10_000;
const segmentSecret = randomBytes(32);
function segmentKey(session, file) {
  return createHmac('sha256', segmentSecret).update(session + '/' + file).digest('base64url');
}

async function checkViewer(session, pass) {
  if (!pass || !/^(?:[0-9a-f-]{36}|host)\.[\w-]{43}$/.test(pass)) return 403;
  const key = session + ':' + pass;
  const previous = validations.get(key);
  // Refresh while the ticket is still valid so routine rechecks don't
  // hold up a playlist. Never extend the expiry on a failed refresh.
  const valid = previous > Date.now();
  if (valid && previous - Date.now() > Math.min(3500, cacheTime / 3)) return 200;
  if (valid && (pendingChecks.has(key) || pendingChecks.size >= 512)) return 200;
  if (pendingChecks.has(key)) return pendingChecks.get(key);
  if (pendingChecks.size >= 512) return 503;
  const verify = async () => {
    try {
      const result = await fetch(authOrigin + '/api/stream/playback', {
        method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ session, pass }), signal: AbortSignal.timeout(4000),
      });
      if (result.status === 403 || result.status === 401) {
        validations.delete(key);
        return 403;
      }
      if (result.ok && (await result.json()).valid === true) {
        if (validations.size >= 50000) validations.delete(validations.keys().next().value);
        validations.set(key, Date.now() + cacheTime);
        return 200;
      }
    } catch { /* Short grace only for a previously authorized player, never for a denial. */ }
    return previous && Date.now() - previous < 10000 ? 200 : 503;
  };
  const checking = verify().finally(() => pendingChecks.delete(key));
  pendingChecks.set(key, checking);
  return valid ? 200 : checking;
}
setInterval(() => {
  for (const [key, until] of validations) if (until + 10_000 < Date.now()) validations.delete(key);
}, 30000).unref();

// Coalesce simultaneous requests for the same immutable part. Retain only
// recent files and never cache a failed read or a viewer access decision here.
const parts = new Map();
function readPart(file) {
  const existing = parts.get(file);
  if (existing && existing.until > Date.now()) return existing.bytes;
  if (parts.size >= 24) parts.delete(parts.keys().next().value);
  const bytes = readFile(file).catch(error => {
    if (parts.get(file)?.bytes === bytes) parts.delete(file);
    throw error;
  });
  parts.set(file, { bytes, until: Date.now() + 12000 });
  return bytes;
}

// The only viewer-specific playlist is the master. Both media playlists
// are still authorized on every request, before accessing these shared bytes.
function masterPlaylist(pass) {
  const query = '?pass=' + encodeURIComponent(pass);
  return Buffer.from([
    '#EXTM3U', '#EXT-X-VERSION:6', '#EXT-X-INDEPENDENT-SEGMENTS',
    '#EXT-X-STREAM-INF:BANDWIDTH=2000000,AVERAGE-BANDWIDTH=1450000',
    'hd.m3u8' + query,
    '#EXT-X-STREAM-INF:BANDWIDTH=800000,AVERAGE-BANDWIDTH=560000',
    'mobile.m3u8' + query, '',
  ].join('\n'));
}

// A room often asks for the very same manifest at once. Coalesce reads
// and signing for a fraction of one two-second segment. Never cache errors.
const playlists = new Map();
function readPlaylist(session, file) {
  const existing = playlists.get(file);
  if (existing && existing.until > Date.now()) return existing.bytes;
  if (playlists.size >= 8) playlists.delete(playlists.keys().next().value);
  const bytes = readFile(file, 'utf8').then(list => Buffer.from(list.replace(
    /^(?:part|small)\d{6,9}\.ts$/gm, part => segmentKey(session, part) + '/' + part
  ))).catch(error => {
    if (playlists.get(file)?.bytes === bytes) playlists.delete(file);
    throw error;
  });
  playlists.set(file, { bytes, until: Date.now() + 150 });
  return bytes;
}

const server = createServer(async (req, res) => {
  const head = req.method === 'HEAD';
  if (req.method !== 'GET' && !head) return json(res, 405, { error: 'Method not allowed' });
  const route = req.url.split('?')[0];
  try {
    if (route === '/health') return json(res, closing ? 503 : 200, { ok: !closing }, head);
    if (route === '/status') {
      const session = host;
      const recent = session && !session.ending;
      const tracks = recent && await Promise.all(['index.m3u8', 'mobile.m3u8'].map(
        name => stat(path.join(session.directory, name)).catch(() => null)
      ));
      const live = Boolean(tracks && tracks.every(track => track && Date.now() - track.mtimeMs < 25_000)
        && host === session && !session.ending);
      return json(res, 200, { live, playbackUrl: live ? `${publicOrigin}/live/${session.id}/index.m3u8` : null }, head);
    }
    const match = /^\/live\/([a-f0-9-]{36})\/(?:((?:index|hd|mobile)\.m3u8)|([\w-]{43})\/((?:part|small)\d{6,9}\.ts))$/.exec(route);
    if (!match) return json(res, 404, { error: 'Not found' }, head);
    const [, session, playlist, signature, segment] = match;
    const file = path.join(root, session, playlist === 'hd.m3u8' ? 'index.m3u8' : playlist || segment);
    const headers = { 'Content-Type': playlist ? 'application/vnd.apple.mpegurl' : 'video/mp2t',
      'Cache-Control': playlist ? 'private, no-store' : 'public, max-age=12, immutable',
      'Access-Control-Allow-Origin': '*', 'X-Content-Type-Options': 'nosniff' };
    if (playlist) {
      const params = new URL(req.url, publicOrigin).searchParams;
      const pass = params.get('pass');
      const decision = await checkViewer(session, pass);
      if (decision !== 200) return json(res, decision, { error: 'Join the broadcast to watch' }, head);
      // Existing players and relay versions can still use index.m3u8 directly.
      // An authorized master references two private playlists. Signed segment
      // URLs are shared between viewers and never contain the viewer's ticket.
      const body = playlist === 'index.m3u8' && params.get('adaptive') === '1'
        ? masterPlaylist(pass) : await readPlaylist(session, file);
      res.writeHead(200, { ...headers, 'Content-Length': body.length });
      return res.end(head ? undefined : body);
    }
    if (!timingSafeEqual(Buffer.from(signature), Buffer.from(segmentKey(session, segment)))) {
      return json(res, 403, { error: 'Invalid segment' }, head);
    }
    // Segment names are unique and ffmpeg publishes them with an atomic rename.
    const bytes = await readPart(file);
    res.writeHead(200, { ...headers, 'Content-Length': bytes.length });
    res.end(head ? undefined : bytes);
  } catch (err) {
    if (!res.headersSent) json(res, err.code === 'ENOENT' ? 404 : 503, { error: 'Media unavailable' }, head);
    else res.destroy();
  }
});

server.headersTimeout = 10_000;
server.requestTimeout = 15_000;
server.on('upgrade', (req, socket, initialData) => {
  if (closing || req.url !== '/ingest' || !allowedOrigins.has(req.headers.origin) || sockets.clients.size > 32) {
    socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    return;
  }
  sockets.handleUpgrade(req, socket, initialData, ws => sockets.emit('connection', ws));
});

function reject(ws, reason, code = 1008) {
  if (ws.readyState !== WebSocket.OPEN) return;
  ws.send(JSON.stringify({ type: 'error', message: reason }));
  ws.close(code, reason);
}

// Keep optional audio optional for either ingest format. Use the same clock,
// frame cadence and closed GOP boundaries so switching costs no extra frames.
function rendition(mobile) {
  const [width, height] = mobile ? [768, 432] : [1280, 720];
  const scale = `scale=w='min(iw,${width})':h='min(ih,${height})':force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1`;
  return [
    '-map', '0:v:0', '-map', '0:a:0?', '-vf', scale,
    '-r', '24', '-c:v', 'libx264', '-threads', mobile ? '1' : '2',
    '-preset', mobile ? 'superfast' : 'veryfast', '-tune', 'zerolatency',
    '-pix_fmt', 'yuv420p', '-crf', mobile ? '25' : '22', '-maxrate', mobile ? '520k' : '1500k',
    '-bufsize', mobile ? '600k' : '1800k', '-g', '48', '-keyint_min', '48', '-sc_threshold', '0',
    '-c:a', 'aac', '-b:a', mobile ? '64k' : '96k', '-ar', '48000', '-ac', '2',
    '-f', 'hls', '-hls_time', '2', '-hls_list_size', '12', '-hls_delete_threshold', '6',
    '-hls_flags', 'delete_segments+independent_segments+temp_file',
    '-hls_segment_filename', mobile ? 'small%06d.ts' : 'part%06d.ts',
    mobile ? 'mobile.m3u8' : 'index.m3u8',
  ];
}

function encoderArgs(session) {
  const source = session.zoomClient
    ? ['-protocol_whitelist', 'tcp,rtmp', '-f', 'flv', '-i', `rtmp://127.0.0.1:${privateRtmpPort}/internal/live`]
    : ['-protocol_whitelist', 'pipe', '-format_whitelist', 'matroska,webm,mov,mp4,m4a,3gp,3g2,mj2', '-i', 'pipe:0'];
  return [ '-hide_banner', '-loglevel', 'error', '-nostdin', '-filter_threads', '1',
    '-probesize', '512k', '-analyzeduration', '1000000', '-threads', '2', ...source,
    ...rendition(false), ...rendition(true) ];
}

function stop(session, sourceGone = false) {
  if (!session || session.ending) return;
  session.ending = true;
  if (session.zoomClient) {
    if (!sourceGone) void dropZoomPublisher(session.zoomClient);
    session.encoder?.kill('SIGTERM');
  } else { session.encoder?.stdin.end(); }
  if (session.encoder) {
    session.killTimer = setTimeout(() => session.encoder.kill('SIGKILL'), session.zoomClient ? 250 : 4000);
    session.killTimer.unref();
  }
}

function finish(session) {
  if (session.finished) return;
  session.finished = true;
  clearTimeout(session.killTimer);
  if (host === session) host = null;
  if (session.zoomClient && !session.ending) void dropZoomPublisher(session.zoomClient);
  if (session.ws?.readyState === WebSocket.OPEN) {
    if (session.ending) session.ws.close(1000, 'Broadcast ended');
    else reject(session.ws, 'Encoder stopped. Restart the broadcast.', 1011);
  }
  // Keep the HLS tail available to viewers who are several segments behind the host.
  setTimeout(() => rm(session.directory, { recursive: true, force: true }).catch(() => {}), 32_000).unref();
}

async function start(session) {
  await mkdir(session.directory, { mode: 0o700 });
  if (session.ending || (session.ws && session.ws.readyState !== WebSocket.OPEN)) return finish(session);
  const encoder = spawn('ffmpeg', encoderArgs(session), { cwd: session.directory, stdio: ['pipe', 'ignore', 'inherit'] });
  session.encoder = encoder;
  encoder.stdin.on('error', () => stop(session));
  encoder.once('error', () => finish(session));
  encoder.once('close', () => finish(session));
  encoder.once('spawn', () => {
    if (session.ending || (session.ws && session.ws.readyState !== WebSocket.OPEN)) return stop(session);
    session.ready = true;
    session.ws?.send(JSON.stringify({ type: 'ready' }));
  });
}

function startSession(source) {
  const id = randomUUID();
  const now = Date.now();
  const session = { ...source, id, directory: path.join(root, id), started: now, lastInput: now,
    allowance: 8 * 1024 * 1024, ending: false, finished: false, ready: false, encoder: null };
  host = session;
  start(session).catch(() => finish(session));
  return session;
}

sockets.on('connection', ws => {
  let session;
  let verifying = false;
  const authTimeout = setTimeout(() => ws.terminate(), 5000);
  ws.on('error', () => ws.terminate());
  ws.on('close', () => { clearTimeout(authTimeout); stop(session); });
  ws.on('message', async (data, binary) => {
    if (!session) {
      if (verifying || binary || data.length > 3000) return reject(ws, 'Invalid credentials');
      let msg;
      try { msg = JSON.parse(data.toString()); } catch { return reject(ws, 'Invalid credentials'); }
      verifying = true;
      if (msg?.type !== 'auth' || !await authenticate(msg.token)) return reject(ws, 'Invalid or expired credentials');
      if (ws.readyState !== WebSocket.OPEN || closing) return;
      if (host) return reject(ws, 'Another broadcast is already in progress');
      clearTimeout(authTimeout);
      session = startSession({ ws });
      return;
    }
    if (!binary) {
      let msg;
      try { if (data.length < 128) msg = JSON.parse(data.toString()); } catch { /* reject below */ }
      if (msg?.type === 'end') return stop(session);
      return reject(ws, 'Unknown control message');
    }
    if (session.ending) return;
    if (!session.ready) return reject(ws, 'Wait for the encoder');
    const now = Date.now();
    // Allow 16 Mbit/s with room for a mobile browser that delivers several chunks together.
    session.allowance = Math.min(8 * 1024 * 1024, session.allowance + (now - session.lastInput) * 2000) - data.length;
    if (session.allowance < 0) return reject(ws, 'Capture bitrate is too high');
    session.lastInput = now;
    if (!session.encoder.stdin.write(data) && !ws.isPaused) {
      ws.pause();
      session.encoder.stdin.once('drain', () => { if (ws.readyState === WebSocket.OPEN) ws.resume(); });
    }
  });
});

setInterval(async () => {
  const session = host;
  if (!session || session.ending) return;
  if (session.zoomClient) {
    const playlist = await stat(path.join(session.directory, 'index.m3u8')).catch(() => null);
    if (playlist) session.lastInput = playlist.mtimeMs;
  }
  if (host === session && (Date.now() - session.lastInput > 30_000 || Date.now() - session.started > 6 * 3600_000)) stop(session);
}, 5000).unref();

let closeZoom;
function shutdown(failure = false) {
  if (closing) return;
  closing = true;
  stop(host);
  closeZoom?.();
  for (const socket of sockets.clients) socket.close(1001, 'Relay restarting');
  server.close();
  if (failure) process.exitCode = 1;
  setTimeout(() => process.exit(process.exitCode || 0), 4500).unref();
}
process.on('SIGTERM', () => shutdown());
process.on('SIGINT', () => shutdown());
closeZoom = await runZoomEdge(root, {
  publish: async (client, token) => {
    if (host || closing || !await authenticate(token, true) || host || closing) return false;
    startSession({ zoomClient: client });
    return true;
  },
  done: client => { if (host?.zoomClient === client) stop(host, true); },
  failed: () => shutdown(true),
});
server.listen(port, '0.0.0.0', () => console.log(`Broadcast relay listening on ${port}`));
