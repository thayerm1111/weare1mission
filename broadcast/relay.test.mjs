import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import WebSocket from 'ws';

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

async function until(check, timeout = 10_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await delay(80);
  }
  throw new Error('Timed out waiting for the relay');
}

function fixture(format) {
  const codec = format === 'webm' ? ['-c:v', 'libvpx', '-deadline', 'realtime', '-c:a', 'libopus'] :
    ['-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', '-movflags', 'frag_keyframe+empty_moov+default_base_moof'];
  const result = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=15',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '10', '-g', '15', '-threads', '1', ...codec, '-f', format, 'pipe:1'],
    { maxBuffer: 8 * 1024 * 1024 });
  assert.equal(result.status, 0, result.stderr.toString());
  return result.stdout;
}

test('admitted HLS playback, authenticated single host, and a clean second broadcast', { timeout: 90_000 }, async t => {
  const zoomKey = randomBytes(32).toString('base64url');
  const tickets = new Set();
  const viewer = 'a76f93bc-f8a0-4b3e-b6b3-15b956c33771.' + randomBytes(32).toString('base64url');
  let allowedSession;
  let revoked = false;
  async function playlistFor(url) {
    allowedSession = new URL(url).pathname.split('/')[2];
    return fetch(url + '?pass=' + viewer);
  }
  async function checkAdaptive(url) {
    const master = await fetch(url + '?pass=' + viewer + '&adaptive=1');
    assert.equal(master.status, 200);
    assert.equal(master.headers.get('cache-control'), 'private, no-store');
    const text = await master.text();
    assert.equal(text.match(/#EXT-X-STREAM-INF:/g)?.length, 2);
    const variants = text.split('\n').filter(line => line && !line.startsWith('#')).map(line => new URL(line, url));
    assert.deepEqual(variants.map(v => v.pathname.split('/').pop()), ['hd.m3u8', 'mobile.m3u8']);
    const tracks = await Promise.all(variants.map(async variant => {
      assert.equal(variant.searchParams.get('pass'), viewer);
      const missing = new URL(variant);
      missing.search = '';
      assert.equal((await fetch(missing)).status, 403);
      const result = await fetch(variant);
      assert.equal(result.status, 200);
      const media = await result.text();
      assert.ok(!media.includes(viewer));
      const part = media.split('\n').find(line => line && !line.startsWith('#'));
      assert.match(part, /^[\w-]{43}\/(?:part|small)\d+\.ts$/);
      const chunk = await fetch(new URL(part, variant));
      assert.equal(chunk.status, 200);
      const bytes = Buffer.from(await chunk.arrayBuffer());
      const probe = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,start_time', '-of', 'json', 'pipe:0'], { input: bytes });
      assert.equal(probe.status, 0, probe.stderr.toString());
      const streams = JSON.parse(probe.stdout.toString()).streams;
      assert.deepEqual(streams.map(s => s.codec_name).sort(), ['aac', 'h264']);
      return { part, pts: streams.find(s => s.codec_name === 'h264').start_time };
    }));
    assert.equal(tracks[0].pts, tracks[1].pts);
    assert.match(tracks[0].part, /\/part/);
    assert.match(tracks[1].part, /\/small/);
    assert.equal((await fetch(new URL(tracks[0].part.replace('/part','/small'),url))).status, 403);
  }
  function issue() { const key = randomBytes(32).toString('base64url'); tickets.add(key); return key; }
  const redeem = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const { token: key, session, pass } = JSON.parse(body);
    if (req.url === '/api/stream/playback') {
      const valid = !revoked && req.method === 'POST' && session === allowedSession && pass === viewer;
      res.writeHead(valid ? 200 : 403, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ valid }));
    }
    const valid = req.method === 'POST' && (req.url === '/api/stream/zoom/verify' ? key === zoomKey :
      req.url === '/api/stream/redeem' && tickets.delete(key));
    res.writeHead(valid ? 200 : 403, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ valid }));
  });
  const redemptionPort = await listen(redeem);
  t.after(() => redeem.close());
  const probe = createServer();
  const port = await listen(probe);
  await new Promise(resolve => probe.close(resolve));
  const origin = `http://127.0.0.1:${port}`;
  const relay = spawn(process.execPath, [new URL('./server.mjs', import.meta.url).pathname], { env: {
    ...process.env, NODE_ENV: 'test', PORT: String(port), PUBLIC_BASE_URL: origin,
    STREAM_ALLOWED_ORIGINS: origin, TEST_REDEEM_PORT: String(redemptionPort) }, stdio: ['ignore', 'ignore', 'pipe'] });
  relay.stderr.on('data', b => process.stderr.write(b));
  t.after(() => relay.kill('SIGTERM'));
  const status = async () => (await fetch(`${origin}/status`)).json();
  await until(async () => (await fetch(`${origin}/health`).catch(() => null))?.ok);
  assert.deepEqual(await status(), { live: false, playbackUrl: null });
  const endpoint = `ws://127.0.0.1:${port}/ingest`;
  const badOrigin = new WebSocket(endpoint, { origin: 'https://outside.example' });
  const [upgradeError] = await once(badOrigin, 'error');
  assert.match(upgradeError.message, /403/);

  async function connect(token) {
    const ws = new WebSocket(endpoint, { origin });
    await once(ws, 'open');
    const response = once(ws, 'message');
    ws.send(JSON.stringify({ type: 'auth', token }));
    const [message] = await response;
    return { ws, message: JSON.parse(message) };
  }
  function zoom(key) {
    const rtmp = `rtmp://127.0.0.1:1935/zoom/live?token=${key}`;
    const publisher = spawn('ffmpeg', ['-v', 'error', '-re', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=15',
      '-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=48000', '-t', '15', '-c:v', 'libx264',
      '-threads', '1', '-preset', 'ultrafast', '-g', '15', '-c:a', 'aac', '-f', 'flv', rtmp], { stdio: 'ignore' });
    t.after(() => publisher.kill('SIGTERM'));
    return { publisher, ended: once(publisher, 'close') };
  }
  const invalid = await connect(randomBytes(32).toString('base64url'));
  assert.equal(invalid.message.type, 'error');
  for (const format of ['webm', 'mp4']) {
    const token = issue();
    const media = fixture(format);
    const { ws, message } = await connect(token);
    assert.equal(message.type, 'ready');
    if (format === 'webm') assert.notEqual((await zoom(zoomKey).ended)[0], 0);
    assert.equal((await connect(token)).message.type, 'error');
    assert.match((await connect(issue())).message.message, /already in progress/);
    for (let i = 0; i < media.length; i += 4096) ws.send(media.subarray(i, i + 4096));
    const playbackUrl = await until(async () => (await status()).playbackUrl);
    assert.equal((await fetch(playbackUrl)).status, 403);
    assert.equal((await fetch(playbackUrl + '?pass=host.' + 'a'.repeat(43))).status, 403);
    const response = await playlistFor(playbackUrl);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.equal(response.headers.get('access-control-allow-origin'), '*');
    const list = await response.text();
    const segment = list.split('\n').find(line => /^[\w-]{43}\/part\d+\.ts$/.test(line));
    assert.ok(segment);
    assert.ok(!list.includes(viewer));
    assert.equal((await fetch(new URL(segment.split('/')[1], playbackUrl))).status, 404);
    assert.equal((await fetch(new URL(segment.replace(/part[0-9]+/, 'part888888'), playbackUrl))).status, 403);
    const ts = await fetch(new URL(segment, playbackUrl));
    assert.equal(ts.headers.get('content-type'), 'video/mp2t');
    const data = Buffer.from(await ts.arrayBuffer());
    // A crowd fetching one part must receive identical, independently
    // decodable bytes. Cached bytes must still require the correct signature.
    const peers = await Promise.all(Array.from({ length: 24 }, async () => {
      const response = await fetch(new URL(segment, playbackUrl));
      assert.equal(response.status, 200);
      return Buffer.from(await response.arrayBuffer());
    }));
    for (const copy of peers) assert.ok(data.equals(copy));
    const wrongKey = (segment[0] === 'a' ? 'b' : 'a') + segment.slice(1);
    assert.equal((await fetch(new URL(wrongKey, playbackUrl))).status, 403);
    const head = await fetch(new URL(segment, playbackUrl), { method: 'HEAD' });
    assert.equal(Number(head.headers.get('content-length')), data.length);
    assert.equal((await head.arrayBuffer()).byteLength, 0);
    const decoded = spawnSync('ffmpeg', ['-v', 'error', '-i', 'pipe:0', '-map', '0:v', '-map', '0:a', '-f', 'null', '-'], { input: data });
    assert.equal(decoded.status, 0, decoded.stderr.toString());
    await checkAdaptive(playbackUrl);
    revoked = true;
    await delay(550);
    assert.equal((await playlistFor(playbackUrl)).status, 403);
    assert.equal((await fetch(playbackUrl + '?pass=' + viewer + '&adaptive=1')).status, 403);
    assert.equal((await fetch(playbackUrl.replace('index.', 'mobile.') + '?pass=' + viewer)).status, 403);
    revoked = false;
    const end = once(ws, 'close');
    ws.send(JSON.stringify({ type: 'end' }));
    const [code] = await end;
    assert.equal(code, 1000);
    assert.deepEqual(await status(), { live: false, playbackUrl: null });
    assert.equal((await connect(token)).message.type, 'error');
  }
  assert.notEqual((await zoom(randomBytes(32).toString('base64url')).ended)[0], 0);
  for (let attempt = 0; attempt < 2; attempt++) {
    const { publisher, ended } = zoom(zoomKey);
    const playbackUrl = await until(async () => (await status()).playbackUrl, 12_000);
    assert.match((await connect(issue())).message.message, /already in progress/);
    const rawPlayback = spawnSync('ffmpeg', ['-v', 'error', '-i', 'rtmp://127.0.0.1:1935/zoom/live', '-t', '1', '-f', 'null', '-'], { timeout: 3000 });
    assert.equal(rawPlayback.error, undefined);
    assert.notEqual(rawPlayback.status, 0);
    const playlist = await (await playlistFor(playbackUrl)).text();
    const segment = playlist.split('\n').find(line => /^[\w-]{43}\/part\d+\.ts$/.test(line));
    assert.ok(segment);
    const packet = Buffer.from(await (await fetch(new URL(segment, playbackUrl))).arrayBuffer());
    const result = spawnSync('ffmpeg', ['-v', 'error', '-i', 'pipe:0', '-map', '0:a', '-map', '0:v', '-f', 'null', '-'], { input: packet });
    assert.equal(result.status, 0, result.stderr.toString());
    await checkAdaptive(playbackUrl);
    publisher.kill('SIGTERM');
    await ended;
    await until(async () => !(await status()).live);
    // Wait for the ending encoder to release its single-host lock before simulating Zoom's reconnect.
    await delay(500);
  }
});
