import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { performance } from 'node:perf_hooks';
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

function fixture(format, { duration = 10, audio = true } = {}) {
  const codec = format === 'webm' ? ['-c:v', 'libvpx', '-deadline', 'realtime', '-c:a', 'libopus'] :
    ['-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', '-movflags', 'frag_keyframe+empty_moov+default_base_moof'];
  const result = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=15',
    ...(audio ? ['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000'] : []),
    '-t', String(duration), '-g', '15', '-threads', '1', ...codec, '-f', format, 'pipe:1'],
    { maxBuffer: 8 * 1024 * 1024 });
  assert.equal(result.status, 0, result.stderr.toString());
  return result.stdout;
}

function mediaLines(list) { return list.split('\n').filter(line => line && !line.startsWith('#')); }
function sequence(list) { return Number(/#EXT-X-MEDIA-SEQUENCE:(\d+)/.exec(list)?.[1]); }

async function inspectPlayback(playbackUrl, audio = true) {
  const response = await fetch(playbackUrl);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('access-control-allow-origin'), '*');
  const master = await response.text();
  assert.match(master, /#EXT-X-STREAM-INF:BANDWIDTH=1100000.*RESOLUTION=854x480/);
  assert.match(master, /#EXT-X-STREAM-INF:BANDWIDTH=2400000.*RESOLUTION=1280x720/);
  const variants = mediaLines(master);
  assert.deepEqual(variants, ['480p/index.m3u8', '720p/index.m3u8']);
  const streams = [];
  for (const [index, variant] of variants.entries()) {
    const url = new URL(variant, playbackUrl);
    const response = await fetch(url);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const list = await response.text();
    assert.match(list, /#EXT-X-INDEPENDENT-SEGMENTS/);
    const segment = mediaLines(list)[0];
    assert.match(segment, /^part\d+\.ts$/);
    const segmentUrl = new URL(segment, url);
    const ts = await fetch(segmentUrl);
    assert.equal(ts.headers.get('content-type'), 'video/mp2t');
    assert.equal(ts.headers.get('cache-control'), 'public, max-age=60, s-maxage=60, immutable');
    const data = Buffer.from(await ts.arrayBuffer());
    const decoded = spawnSync('ffmpeg', ['-v', 'error', '-i', 'pipe:0', '-map', '0:v', ...(audio ? ['-map', '0:a'] : []), '-f', 'null', '-'], { input: data });
    assert.equal(decoded.status, 0, decoded.stderr.toString());
    const probed = spawnSync('ffprobe', ['-v', 'error', '-read_intervals', '%+0.1', '-show_entries',
      'stream=codec_type,width,height,r_frame_rate,start_time:frame=media_type,key_frame,best_effort_timestamp_time', '-of', 'json', '-i', 'pipe:0'], { input: data });
    assert.equal(probed.status, 0, probed.stderr.toString());
    const info = JSON.parse(probed.stdout);
    const video = info.streams.find(stream => stream.codec_type === 'video');
    assert.equal(video.width, index === 0 ? 854 : 1280);
    assert.equal(video.height, index === 0 ? 480 : 720);
    assert.equal(video.r_frame_rate, '25/1');
    assert.equal(info.streams.some(stream => stream.codec_type === 'audio'), audio);
    const firstFrame = info.frames.find(frame => frame.media_type === 'video');
    assert.equal(firstFrame.key_frame, 1);
    const head = await fetch(segmentUrl, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(Number(head.headers.get('content-length')), data.length);
    assert.equal((await head.arrayBuffer()).byteLength, 0);
    streams.push({ url, segmentUrl, list, firstPts: Number(firstFrame.best_effort_timestamp_time) });
  }
  // Independent segments can switch at the same playback timestamp without a timeline gap.
  assert.equal(streams[0].firstPts, streams[1].firstPts);
  assert.equal(/#EXTINF:([^,]+)/.exec(streams[0].list)[1], /#EXTINF:([^,]+)/.exec(streams[1].list)[1]);
  const missing = await fetch(new URL('1080p/index.m3u8', playbackUrl));
  assert.equal(missing.status, 404);
  assert.equal(missing.headers.get('cache-control'), 'no-store');
  return streams;
}

test('adaptive HLS, capture interruption, retained segments, authentication, and Zoom reconnects', { timeout: 180_000 }, async t => {
  const zoomKey = randomBytes(32).toString('base64url');
  const tickets = new Set();
  function issue() { const key = randomBytes(32).toString('base64url'); tickets.add(key); return key; }
  const redeem = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const key = JSON.parse(body).token;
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
  const ports = [];
  for (let i = 0; i < 4; i++) {
    const server = createServer();
    ports.push(await listen(server));
    await new Promise(resolve => server.close(resolve));
  }
  const [rtmpPort, privateRtmpPort, controlPort, callbackPort] = ports;
  const relay = spawn(process.execPath, [new URL('./server.mjs', import.meta.url).pathname], { env: {
    ...process.env, NODE_ENV: 'test', PORT: String(port), PUBLIC_BASE_URL: origin,
    STREAM_ALLOWED_ORIGINS: origin, TEST_REDEEM_PORT: String(redemptionPort),
    TEST_RTMP_PORT: String(rtmpPort), TEST_PRIVATE_RTMP_PORT: String(privateRtmpPort),
    TEST_CONTROL_PORT: String(controlPort), TEST_CALLBACK_PORT: String(callbackPort) }, stdio: ['ignore', 'pipe', 'pipe'] });
  const relayMessages = [];
  relay.stdout.on('data', chunk => { relayMessages.push(chunk.toString()); });
  relay.stderr.on('data', b => process.stderr.write(b));
  t.after(async () => {
    if (relay.exitCode !== null) return;
    const ended = once(relay, 'close');
    relay.kill('SIGTERM');
    await ended;
  });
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
  function zoom(key, duration = 15, source = 'testsrc2=s=320x180:r=15') {
    const rtmp = `rtmp://127.0.0.1:${rtmpPort}/zoom/live?token=${key}`;
    const publisher = spawn('ffmpeg', ['-v', 'error', '-re', '-f', 'lavfi', '-i', source,
      '-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=48000', '-t', String(duration), '-c:v', 'libx264',
      '-threads', '1', '-preset', 'ultrafast', '-g', '25', '-c:a', 'aac', '-f', 'flv', rtmp], { stdio: 'ignore' });
    t.after(() => publisher.kill('SIGTERM'));
    return { publisher, ended: once(publisher, 'close') };
  }
  const invalid = await connect(randomBytes(32).toString('base64url'));
  assert.equal(invalid.message.type, 'error');
  for (const [index, capture] of [
    { format: 'webm', audio: true, duration: 12 },
    { format: 'mp4', audio: true, duration: 10 },
    { format: 'webm', audio: false, duration: 10 },
    { format: 'webm', audio: true, duration: 50 },
  ].entries()) {
    const token = issue();
    const media = fixture(capture.format, capture);
    const { ws, message } = await connect(token);
    assert.equal(message.type, 'ready');
    if (index === 0) assert.notEqual((await zoom(zoomKey).ended)[0], 0);
    assert.equal((await connect(token)).message.type, 'error');
    assert.match((await connect(issue())).message.message, /already in progress/);
    const send = (from, to) => { for (let i = from; i < to; i += 4096) ws.send(media.subarray(i, Math.min(i + 4096, to))); };
    const split = index === 0 ? Math.floor(media.length / 2) : media.length;
    send(0, split);
    const playbackUrl = await until(async () => (await status()).playbackUrl);
    const streams = await inspectPlayback(playbackUrl, capture.audio);
    if (index === 0) {
      const before = await (await fetch(streams[0].url)).text();
      await delay(8000); // A capture/upload hiccup must not discard the authenticated session.
      assert.equal((await status()).playbackUrl, playbackUrl);
      send(split, media.length);
      await until(async () => mediaLines(await (await fetch(streams[0].url)).text()).at(-1) !== mediaLines(before).at(-1));
    }
    if (capture.duration === 50) {
      await until(async () => sequence(await (await fetch(streams[0].url)).text()) >= 8, 20_000);
      for (const stream of streams) {
        const current = await (await fetch(stream.url)).text();
        assert.equal(mediaLines(current).length, 15);
        assert.equal(mediaLines(current).includes(stream.segmentUrl.pathname.split('/').at(-1)), false);
        assert.equal((await fetch(stream.segmentUrl)).status, 200, 'A delayed viewer can still retrieve a segment outside the live playlist');
      }
    }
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
    const rawPlayback = spawnSync('ffmpeg', ['-v', 'error', '-i', `rtmp://127.0.0.1:${rtmpPort}/zoom/live`, '-t', '1', '-f', 'null', '-'], { timeout: 3000 });
    assert.equal(rawPlayback.error, undefined);
    assert.notEqual(rawPlayback.status, 0);
    await inspectPlayback(playbackUrl);
    publisher.kill('SIGTERM');
    await ended;
    await until(async () => !(await status()).live);
    // Wait for the ending encoder to release its single-host lock before simulating Zoom's reconnect.
    await delay(500);
  }

  // Keep encoding a representative 720p25 feed while fifty independent local viewers
  // poll state, fetch their rendition, and consume each current segment for 25 seconds.
  const { publisher, ended } = zoom(zoomKey, 45, 'testsrc2=s=1280x720:r=25');
  const playbackUrl = await until(async () => (await status()).playbackUrl, 12_000);
  const streams = await inspectPlayback(playbackUrl);
  const latencies = [];
  const firstList = await (await fetch(streams[1].url)).text();
  const started = performance.now();
  async function measured(url, asText = false) {
    const start = performance.now();
    const response = await fetch(url);
    assert.equal(response.status, 200);
    const body = asText ? await response.text() : await response.arrayBuffer();
    latencies.push(performance.now() - start);
    return body;
  }
  while (performance.now() - started < 25_000) {
    const round = performance.now();
    await Promise.all(Array.from({ length: 50 }, async (_, viewer) => {
      await measured(`${origin}/status`);
      const variant = streams[viewer % 2].url;
      const list = await measured(variant, true);
      await measured(new URL(mediaLines(list).at(-2) || mediaLines(list).at(-1), variant));
    }));
    await delay(Math.max(0, 2000 - (performance.now() - round)));
  }
  const wallSeconds = (performance.now() - started) / 1000;
  const lastList = await (await fetch(streams[1].url)).text();
  const mediaSeconds = (sequence(lastList) - sequence(firstList)) * 2;
  // Before the window fills, sequence stays zero; count the growing window as well.
  const progressSeconds = mediaSeconds + (mediaLines(lastList).length - mediaLines(firstList).length) * 2;
  latencies.sort((a, b) => a - b);
  const p95Ms = latencies[Math.floor(latencies.length * 0.95)];
  console.log(JSON.stringify({ localRelayBenchmark: { viewers: 50, requests: latencies.length,
    wallSeconds: Number(wallSeconds.toFixed(2)), mediaSeconds: progressSeconds,
    p95Ms: Math.round(p95Ms), maxMs: Math.round(latencies.at(-1)) } }));
  assert.ok(progressSeconds / wallSeconds >= 0.8, 'The adaptive encoder must keep up with a real-time source');
  assert.ok(p95Ms < 2000, 'Local requests should complete within one media segment');
  assert.ok(relayMessages.join('').includes('broadcast_health'));
  assert.equal(relayMessages.join('').includes(zoomKey), false);
  publisher.kill('SIGTERM');
  await ended;
  await until(async () => !(await status()).live);
});
