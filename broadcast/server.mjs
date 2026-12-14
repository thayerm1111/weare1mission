import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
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

// Start with the economical rendition. Players can move up to 720p as bandwidth permits.
// Both outputs have identical timestamps, frame rates and two-second keyframe boundaries.
const renditions = [
  { name: '480p', width: 854, height: 480, video: 750, maxrate: 900, audio: 64, threads: 1, bandwidth: 1_100_000, average: 850_000 },
  { name: '720p', width: 1280, height: 720, video: 1800, maxrate: 2100, audio: 96, threads: 2, bandwidth: 2_400_000, average: 1_950_000 },
];
const masterPlaylist = Buffer.from('#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-INDEPENDENT-SEGMENTS\n' + renditions.map(r =>
  `#EXT-X-STREAM-INF:BANDWIDTH=${r.bandwidth},AVERAGE-BANDWIDTH=${r.average},RESOLUTION=${r.width}x${r.height},FRAME-RATE=25.000\n${r.name}/index.m3u8\n`).join(''));
const playlistCache = new Map();
const playlistCacheMs = 300;
let statusCache = null;
const eventLoop = monitorEventLoopDelay({ resolution: 20 });
eventLoop.enable();
const httpStats = { requests: 0, errors: 0, aborted: 0, overTwoSeconds: 0, maxMs: 0 };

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

// Coalesce concurrent polling reads without permitting a CDN/browser to cache live state.
// Only our small, generated playlists enter this bounded cache; segment bodies are streamed.
function readPlaylist(file) {
  const now = Date.now();
  const cached = playlistCache.get(file);
  if (cached && (cached.pending || cached.expires > now)) return cached.promise;
  const entry = { pending: true, expires: 0, promise: null };
  entry.promise = Promise.all([readFile(file), stat(file)]).then(([body, info]) => {
    entry.pending = false;
    entry.expires = Date.now() + playlistCacheMs;
    return { body, mtimeMs: info.mtimeMs };
  }).catch(error => {
    if (playlistCache.get(file) === entry) playlistCache.delete(file);
    throw error;
  });
  playlistCache.delete(file);
  playlistCache.set(file, entry);
  while (playlistCache.size > 32) playlistCache.delete(playlistCache.keys().next().value);
  return entry.promise;
}

function broadcastStatus() {
  if (statusCache && (statusCache.pending || statusCache.expires > Date.now())) return statusCache.promise;
  const session = host;
  if (!session || session.ending) return Promise.resolve({ live: false, playbackUrl: null });
  const entry = { pending: true, expires: 0, promise: null };
  entry.promise = Promise.all(renditions.map(r => readPlaylist(path.join(session.directory, r.name, 'index.m3u8')).catch(() => null)))
    .then(playlists => {
      entry.pending = false;
      entry.expires = Date.now() + playlistCacheMs;
      // Never advertise a master whose fallback is not yet playable.
      const live = host === session && !session.ending && playlists.every(p => p && Date.now() - p.mtimeMs < 25_000);
      return { live, playbackUrl: live ? `${publicOrigin}/live/${session.id}/index.m3u8` : null };
    });
  statusCache = entry;
  return entry.promise;
}

const server = createServer(async (req, res) => {
  const received = performance.now();
  let completed = false;
  res.once('finish', () => {
    completed = true;
    const ms = performance.now() - received;
    httpStats.requests++;
    if (res.statusCode >= 400) httpStats.errors++;
    if (ms > 2000) httpStats.overTwoSeconds++;
    httpStats.maxMs = Math.max(httpStats.maxMs, ms);
  });
  res.once('close', () => { if (!completed) httpStats.aborted++; });
  const head = req.method === 'HEAD';
  if (req.method !== 'GET' && !head) return json(res, 405, { error: 'Method not allowed' });
  const route = req.url.split('?')[0];
  try {
    if (route === '/health') return json(res, closing ? 503 : 200, { ok: !closing }, head);
    if (route === '/status') return json(res, 200, await broadcastStatus(), head);
    const match = /^\/live\/([a-f0-9-]{36})\/(index\.m3u8|(?:480p|720p)\/(?:index\.m3u8|part\d{6,9}\.ts))$/.exec(route);
    if (!match) return json(res, 404, { error: 'Not found' }, head);
    const file = path.join(root, match[1], match[2]);
    const playlist = match[2].endsWith('index.m3u8');
    const headers = { 'Content-Type': playlist ? 'application/vnd.apple.mpegurl' : 'video/mp2t',
      'Cache-Control': playlist ? 'no-store' : 'public, max-age=60, s-maxage=60, immutable',
      'Access-Control-Allow-Origin': '*', 'X-Content-Type-Options': 'nosniff' };
    if (playlist) {
      const { body } = await readPlaylist(file);
      res.writeHead(200, { ...headers, 'Content-Length': body.length });
      return res.end(head ? undefined : body);
    }
    // Segment names are unique and ffmpeg publishes them with an atomic rename.
    const info = await stat(file);
    res.writeHead(200, { ...headers, 'Content-Length': info.size });
    if (head) return res.end();
    const stream = createReadStream(file);
    stream.on('error', () => res.destroy());
    res.on('close', () => stream.destroy());
    stream.pipe(res);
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

function encoderArgs(session) {
  const source = session.zoomClient
    ? ['-protocol_whitelist', 'tcp,rtmp', '-f', 'flv', '-i', `rtmp://127.0.0.1:${privateRtmpPort}/internal/live`]
    : ['-protocol_whitelist', 'pipe', '-format_whitelist', 'matroska,webm,mov,mp4,m4a,3gp,3g2,mj2', '-i', 'pipe:0'];
  return [ '-hide_banner', '-loglevel', 'error', '-nostdin', '-filter_threads', '1',
    '-progress', 'pipe:3', '-stats_period', '5',
    '-probesize', '512k', '-analyzeduration', '1000000', '-threads', '2', ...source,
    ...renditions.flatMap(r => [
      '-map', '0:v:0', '-map', '0:a:0?',
      '-vf', `scale=${r.width}:${r.height}:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=${r.width}:${r.height}:(ow-iw)/2:(oh-ih)/2,setsar=1`,
      '-r', '25', '-c:v', 'libx264', '-threads:v', String(r.threads), '-preset', 'veryfast', '-tune', 'zerolatency',
      '-pix_fmt', 'yuv420p', '-b:v', `${r.video}k`, '-maxrate', `${r.maxrate}k`, '-bufsize', `${r.video * 2}k`,
      '-g', '50', '-keyint_min', '50', '-sc_threshold', '0', '-force_key_frames', 'expr:gte(t,n_forced*2)',
      '-c:a', 'aac', '-b:a', `${r.audio}k`, '-ar', '48000', '-ac', '2',
      '-f', 'hls', '-hls_time', '2', '-hls_list_size', '15', '-hls_delete_threshold', '20',
      '-hls_flags', 'delete_segments+independent_segments+temp_file',
      '-hls_segment_filename', `${r.name}/part%06d.ts`, `${r.name}/index.m3u8`,
    ]) ];
}

function stop(session, sourceGone = false) {
  if (!session || session.ending) return;
  session.ending = true;
  statusCache = null;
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
  statusCache = null;
  if (session.zoomClient && !session.ending) void dropZoomPublisher(session.zoomClient);
  if (session.ws?.readyState === WebSocket.OPEN) {
    if (session.ending) session.ws.close(1000, 'Broadcast ended');
    else reject(session.ws, 'Encoder stopped. Restart the broadcast.', 1011);
  }
  // Keep the HLS tail available to viewers who are several segments behind the host.
  setTimeout(() => rm(session.directory, { recursive: true, force: true }).catch(() => {}), 90_000).unref();
}

async function start(session) {
  await mkdir(session.directory, { mode: 0o700 });
  await Promise.all(renditions.map(r => mkdir(path.join(session.directory, r.name), { mode: 0o700 })));
  await writeFile(path.join(session.directory, 'index.m3u8'), masterPlaylist);
  if (session.ending || (session.ws && session.ws.readyState !== WebSocket.OPEN)) return finish(session);
  const encoder = spawn('ffmpeg', encoderArgs(session), { cwd: session.directory, stdio: ['pipe', 'ignore', 'inherit', 'pipe'] });
  session.encoder = encoder;
  let progress = '';
  encoder.stdio[3].on('data', chunk => {
    progress = (progress + chunk.toString()).slice(-8192);
    const lines = progress.split('\n');
    progress = lines.pop();
    for (const line of lines) {
      const [key, raw] = line.split('=');
      const value = Number.parseFloat(raw);
      if (!Number.isFinite(value)) continue;
      if (key === 'out_time_us') session.outputSeconds = value / 1_000_000;
      if (key === 'speed') session.encoderSpeed = value;
    }
  });
  encoder.stdin.on('error', () => stop(session));
  encoder.once('error', () => finish(session));
  encoder.once('close', (code, signal) => {
    console.log(JSON.stringify({ event: 'broadcast_encoder_exit', source: session.zoomClient ? 'zoom' : 'browser', expected: session.ending, code, signal }));
    finish(session);
  });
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
    allowance: 8 * 1024 * 1024, inputBytes: 0, maxInputGapMs: 0, outputSeconds: 0, encoderSpeed: null,
    ending: false, finished: false, ready: false, encoder: null };
  host = session;
  statusCache = null;
  console.log(JSON.stringify({ event: 'broadcast_started', source: session.zoomClient ? 'zoom' : 'browser', renditions: renditions.map(r => r.name) }));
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
    session.maxInputGapMs = Math.max(session.maxInputGapMs, now - session.lastInput);
    session.inputBytes += data.length;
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
    const playlist = await stat(path.join(session.directory, '720p', 'index.m3u8')).catch(() => null);
    if (playlist) session.lastInput = playlist.mtimeMs;
  }
  if (host === session && (Date.now() - session.lastInput > 30_000 || Date.now() - session.started > 6 * 3600_000)) stop(session);
}, 5000).unref();

setInterval(() => {
  const session = host;
  console.log(JSON.stringify({ event: 'broadcast_health', liveSession: Boolean(session && !session.ending),
    http: { ...httpStats, maxMs: Math.round(httpStats.maxMs) },
    eventLoopMaxMs: Math.round(eventLoop.max / 1_000_000),
    ...(session ? { source: session.zoomClient ? 'zoom' : 'browser',
      ...(session.zoomClient ? { outputPlaylistAgeMs: Date.now() - session.lastInput } :
        { inputAgeMs: Date.now() - session.lastInput, maxInputGapMs: session.maxInputGapMs, inputBytes: session.inputBytes }),
      outputSeconds: session.outputSeconds, encoderSpeed: session.encoderSpeed } : {}),
  }));
  for (const key of Object.keys(httpStats)) httpStats[key] = 0;
  if (session) session.maxInputGapMs = 0;
  eventLoop.reset();
}, 30_000).unref();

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
