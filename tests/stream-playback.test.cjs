const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const ts = require("typescript");

const source = fs.readFileSync(path.join(__dirname, "../src/components/stream/live-playback.ts"), "utf8");
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const url = "https://relay.example/live/11111111-1111-4111-8111-111111111111/index.m3u8";
const flush = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };

function fakeClock() {
  let now = 1000;
  let next = 1;
  const timers = new Map();
  const add = (fn, delay, interval = 0) => {
    const id = next++;
    timers.set(id, { fn, at: now + delay, interval });
    return id;
  };
  return {
    now: () => now,
    timers,
    setTimeout: (fn, delay) => add(fn, delay),
    clearTimeout: id => timers.delete(id),
    setInterval: (fn, delay) => add(fn, delay, delay),
    clearInterval: id => timers.delete(id),
    advance(ms) {
      const end = now + ms;
      for (let calls = 0; calls < 10000; calls++) {
        const nextTimer = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!nextTimer) { now = end; return; }
        const [id, timer] = nextTimer;
        now = timer.at;
        if (timer.interval) timer.at += timer.interval;
        else timers.delete(id);
        timer.fn();
      }
      assert.fail("An unbounded timer loop was created");
    },
  };
}

async function player(options = {}) {
  const clock = fakeClock();
  const handlers = new Map();
  const values = { playing: [], error: [], needsTap: [] };
  const media = {
    currentTime: 0, paused: true, ended: false, seeking: false, readyState: 3,
    error: null, autoplay: true, src: "", playCalls: 0, loadCalls: 0,
    rejectPlay: options.rejectPlay,
    seekable: { length: 1, start: () => 90, end: () => 110 },
    canPlayType: () => options.native ? "probably" : "",
    addEventListener(name, fn) { if (!handlers.has(name)) handlers.set(name, new Set()); handlers.get(name).add(fn); },
    removeEventListener(name, fn) { handlers.get(name)?.delete(fn); },
    emit(name) { for (const fn of handlers.get(name) || []) fn(); },
    play() {
      this.playCalls++;
      if (this.rejectPlay) return Promise.reject(this.rejectPlay);
      this.paused = false;
      this.emit("play");
      return Promise.resolve();
    },
    pause() { this.paused = true; this.emit("pause"); },
    load() {
      this.loadCalls++;
      this.currentTime = 0;
      this.readyState = 0;
      this.paused = true;
      this.error = null;
      this.emit("pause");
    },
    removeAttribute(name) { if (name === "src") this.src = ""; },
  };
  const instances = [];
  class FakeHls {
    static Events = { ERROR: "error", MANIFEST_PARSED: "manifest" };
    static ErrorTypes = { NETWORK_ERROR: "network", MEDIA_ERROR: "media" };
    static isSupported() { return true; }
    constructor(config) {
      this.config = config;
      this.events = new Map();
      this.loads = []; this.starts = []; this.mediaRecoveries = 0;
      this.stops = 0; this.destroyed = false; this.liveSyncPosition = 102;
      instances.push(this);
    }
    on(name, fn) { this.events.set(name, fn); }
    emit(name, data) { this.events.get(name)?.(name, data); }
    loadSource(source) { this.loads.push(source); }
    attachMedia(el) { this.media = el; }
    startLoad(position) { this.starts.push(position); }
    stopLoad() { this.stops++; }
    recoverMediaError() { this.mediaRecoveries++; this.media.load(); }
    destroy() { this.destroyed = true; this.events.clear(); }
  }
  const exports = {};
  const document = { hidden: false };
  vm.runInNewContext(compiled, {
    exports, window: clock, document,
    Date: class extends Date { static now() { return clock.now(); } },
    require: () => { throw Error("Unexpected runtime import"); },
  });
  const callbacks = Object.fromEntries(Object.keys(values).map(key => [key, value => values[key].push(value)]));
  let finishImport;
  const loader = options.deferImport
    ? () => new Promise(resolve => { finishImport = () => resolve({ default: FakeHls }); })
    : async () => ({ default: FakeHls });
  const release = exports.attachLivePlayback(media, url, callbacks, loader);
  await flush();
  return {
    media, clock, values, release, instances, handlers, document, finishImport,
    get hls() { return instances[0]; },
    begin() { media.paused = false; media.emit("play"); media.emit("playing"); },
    advancePlayback(seconds) {
      for (let i = 0; i < seconds; i++) {
        clock.advance(1000);
        media.currentTime++;
        media.emit("timeupdate");
      }
    },
  };
}

test("normal HLS uses an eight-second safety buffer and bounded latency", async t => {
  const p = await player(); t.after(p.release);
  assert.equal(p.hls.config.lowLatencyMode, false);
  assert.equal(p.hls.config.liveSyncDuration, 8);
  assert.equal(p.hls.config.liveMaxLatencyDuration, 16);
  assert.equal(p.hls.config.liveSyncOnStallIncrease, 0);
  p.hls.emit("error", { fatal: false, type: "network" });
  p.clock.advance(60000);
  assert.deepEqual(p.hls.loads, [url]);
  assert.equal(p.hls.starts.length, 0, "Do not duplicate hls.js's own nonfatal retry handling");
});

test("fatal network recovery is delayed, capped, and reloads a missing initial manifest", async t => {
  const p = await player(); t.after(p.release);
  p.hls.emit("error", { fatal: true, type: "network" });
  p.clock.advance(1499);
  assert.equal(p.hls.loads.length, 1);
  p.clock.advance(1);
  assert.equal(p.hls.loads.length, 2, "startLoad cannot recover a manifest that was never parsed");
  p.hls.emit("manifest");
  p.hls.emit("error", { fatal: true, type: "network" });
  p.clock.advance(6000);
  p.hls.emit("error", { fatal: true, type: "network" });
  p.clock.advance(10000);
  assert.deepEqual(p.hls.starts, [102, 102]);
  p.hls.emit("error", { fatal: true, type: "network" });
  assert.equal(p.values.error.at(-1), true);
  p.clock.advance(120000);
  assert.equal(p.hls.loads.length + p.hls.starts.length, 4, "Initial load plus three recovery attempts only");
  assert.equal(p.hls.stops, 1);
});

test("media recovery resets MediaSource only when the media element has an error", async t => {
  const p = await player(); t.after(p.release);
  p.hls.emit("manifest");
  p.hls.emit("error", { fatal: true, type: "media" });
  p.clock.advance(1500);
  assert.equal(p.hls.mediaRecoveries, 0);
  assert.deepEqual(p.hls.starts, [102]);
  p.media.error = { code: 3 };
  p.hls.emit("error", { fatal: true, type: "media" });
  p.clock.advance(6000);
  assert.equal(p.hls.mediaRecoveries, 1);
  p.media.readyState = 3;
  p.media.emit("canplay");
  assert.equal(p.media.playCalls, 1, "A recovery-generated pause does not erase the viewer's playback intent");
});

test("a silent freeze is recovered only after playback has actually begun", async t => {
  const p = await player(); t.after(p.release);
  p.hls.emit("manifest");
  p.clock.advance(60000);
  assert.equal(p.hls.starts.length, 0);
  p.begin();
  p.clock.advance(12000);
  assert.equal(p.hls.starts.length, 0, "Watchdog recovery also honors its backoff");
  p.clock.advance(1500);
  assert.deepEqual(p.hls.starts, [102]);
});

test("a requested but silent first playback gets a longer startup grace period", async t => {
  const p = await player({ native: true }); t.after(p.release);
  p.media.readyState = 0;
  p.media.seekable = { length: 0 };
  await p.media.play();
  p.clock.advance(29999);
  assert.equal(p.media.loadCalls, 0, "Starting a stream must not use the shorter midstream stall deadline");
  p.clock.advance(1);
  p.clock.advance(1500);
  assert.equal(p.media.loadCalls, 1);
  p.clock.advance(180000);
  assert.equal(p.media.loadCalls, 3, "Even a silent native reload has a bounded recovery budget");
  assert.equal(p.values.error.at(-1), true);
});

test("pausing during startup prevents both startup recovery and a later canplay autoplay", async t => {
  const p = await player({ native: true }); t.after(p.release);
  await p.media.play();
  p.clock.advance(10000);
  p.media.pause();
  p.clock.advance(60000);
  p.media.emit("canplay");
  assert.equal(p.media.loadCalls, 0);
  assert.equal(p.media.playCalls, 1);
});

test("first playback arriving during startup grace is not interrupted", async t => {
  const p = await player(); t.after(p.release);
  p.hls.emit("manifest");
  await p.media.play();
  p.clock.advance(20000);
  p.media.emit("playing");
  p.advancePlayback(40);
  assert.equal(p.hls.starts.length, 0);
  assert.equal(p.values.error.at(-1), false);
});

test("real progress cancels a pending stall retry", async t => {
  const p = await player(); t.after(p.release);
  p.hls.emit("manifest");
  p.begin(); p.clock.advance(12000);
  p.media.currentTime = 1; p.media.emit("timeupdate");
  p.clock.advance(3000);
  assert.equal(p.hls.starts.length, 0);
  assert.equal(p.values.playing.at(-1), true);
});

test("a deliberate pause cancels pending recovery and canplay cannot restart it", async t => {
  const p = await player(); t.after(p.release);
  p.hls.emit("manifest");
  p.begin();
  p.hls.emit("error", { fatal: true, type: "network" });
  p.media.pause();
  p.media.emit("canplay");
  p.clock.advance(60000);
  assert.equal(p.hls.starts.length, 0);
  assert.equal(p.media.playCalls, 0);
  assert.equal(p.values.playing.at(-1), false);
  await p.media.play();
  p.clock.advance(1500);
  assert.equal(p.hls.starts.length, 1, "The viewer may explicitly resume the pending recovery");
});

test("autoplay rejection shows Watch live and prevents automatic retries until user play", async t => {
  const p = await player({ rejectPlay: { name: "NotAllowedError" } }); t.after(p.release);
  p.hls.emit("manifest");
  p.media.emit("canplay"); await flush();
  assert.equal(p.values.needsTap.at(-1), true);
  p.hls.emit("error", { fatal: true, type: "network" });
  p.clock.advance(60000);
  assert.equal(p.hls.starts.length, 0);
  assert.equal(p.media.playCalls, 1);
  p.media.rejectPlay = null;
  await p.media.play(); p.clock.advance(1500);
  assert.equal(p.hls.starts.length, 1);
  assert.equal(p.values.needsTap.at(-1), false);
});

test("sustained playback replenishes recovery, while brief progress does not", async t => {
  const p = await player(); t.after(p.release);
  p.hls.emit("manifest"); p.begin();
  p.hls.emit("error", { fatal: true, type: "network" }); p.clock.advance(1500);
  p.advancePlayback(31);
  p.hls.emit("error", { fatal: true, type: "network" }); p.clock.advance(1500);
  assert.equal(p.hls.starts.length, 2, "Thirty seconds of real playback begins a new recovery budget");
  p.advancePlayback(1);
  p.hls.emit("error", { fatal: true, type: "network" }); p.clock.advance(6000);
  p.advancePlayback(1);
  p.hls.emit("error", { fatal: true, type: "network" }); p.clock.advance(10000);
  p.hls.emit("error", { fatal: true, type: "network" });
  assert.equal(p.values.error.at(-1), true, "Brief bursts do not permit an endless retry loop");
});

test("native HLS retries transient load and decode errors without reloading the host page", async t => {
  for (const code of [2, 3, 4]) {
    const p = await player({ native: true }); t.after(p.release);
    p.begin(); p.media.error = { code }; p.media.emit("error");
    p.clock.advance(1500);
    assert.equal(p.media.loadCalls, 1, `Native error ${code}`);
    assert.equal(p.media.src, url);
    p.media.readyState = 3; p.media.emit("canplay");
    assert.equal(p.media.playCalls, 1);
    assert.equal(p.instances.length, 0);
  }
});

test("hidden and deliberately seeking players are not mistaken for a frozen stream", async t => {
  const p = await player(); t.after(p.release);
  p.hls.emit("manifest"); p.begin();
  p.document.hidden = true; p.clock.advance(60000);
  p.document.hidden = false; p.media.seeking = true; p.clock.advance(60000);
  assert.equal(p.hls.starts.length, 0);
});

test("cleanup cancels every timer, removes listeners, and destroys the old HLS instance", async () => {
  const p = await player();
  p.hls.emit("error", { fatal: true, type: "network" });
  p.release(); p.clock.advance(120000);
  assert.equal(p.clock.timers.size, 0);
  assert.equal([...p.handlers.values()].reduce((sum, handlers) => sum + handlers.size, 0), 0);
  assert.equal(p.hls.destroyed, true);
  assert.equal(p.hls.loads.length, 1);
  assert.equal(p.media.src, "");
});

test("changing sources before hls.js resolves cannot create a stale player", async () => {
  const p = await player({ deferImport: true });
  p.release(); p.finishImport(); await flush();
  assert.equal(p.instances.length, 0);
  assert.equal(p.clock.timers.size, 0);
});

async function room(responses) {
  const roomSource = fs.readFileSync(path.join(__dirname, "../src/components/stream/StreamRoom.tsx"), "utf8");
  const js = ts.transpileModule(roomSource, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText;
  const clock = fakeClock();
  const cells = [];
  const effects = [];
  const requests = [];
  const exports = {};
  const react = {
    useState(initial) {
      const cell = { value: initial }; cells.push(cell);
      return [initial, next => { cell.value = typeof next === "function" ? next(cell.value) : next; }];
    },
    useCallback: fn => fn,
    useRef: value => ({ current: value }),
    useEffect: effect => effects.push(effect),
  };
  vm.runInNewContext(js, {
    exports, window: clock, URL, AbortController,
    fetch: async (url, options) => {
      requests.push({ url: String(url), options });
      const next = responses.shift();
      if (next instanceof Error) throw next;
      if (typeof next === "function") return next();
      if (!next) throw Error("No more status responses");
      return { ok: true, json: async () => next };
    },
    require: name => name === "react" ? react : name === "react/jsx-runtime"
      ? { jsx: () => null, jsxs: () => null, Fragment: "fragment" } : {},
  });
  exports.StreamRoom({ relay: "https://relay.example", host: false });
  const release = effects[0]();
  await flush();
  return { clock, requests, release, state: () => cells[0].value };
}

test("live status polling slows to ten seconds and requires two offline confirmations", async t => {
  const live = { live: true, playbackUrl: url };
  const p = await room([live, { live: false }, live, { live: false }, { live: false }]);
  t.after(p.release);
  assert.equal(p.state().state, "live");
  const initial = p.state();
  p.clock.advance(9999); await flush();
  assert.equal(p.requests.length, 1);
  p.clock.advance(1); await flush();
  assert.equal(p.state(), initial, "One offline heartbeat must not unmount the live player");
  p.clock.advance(4500); await flush();
  assert.equal(p.state(), initial, "Repeated live status keeps the same player state");
  p.clock.advance(10000); await flush();
  assert.equal(p.state().state, "live");
  p.clock.advance(4500); await flush();
  assert.equal(p.state().state, "offline");
});

test("status request failures do not count as offline confirmations; cleanup aborts polling", async t => {
  const p = await room([
    { live: true, playbackUrl: url }, { live: false }, Error("temporary network loss"), { live: false },
  ]);
  t.after(p.release);
  p.clock.advance(10000); await flush();
  p.clock.advance(4500); await flush();
  p.clock.advance(10000); await flush();
  assert.equal(p.state().state, "live");
  p.release();
  assert.equal(p.requests.at(-1).options.signal.aborted, true);
  p.clock.advance(60000); await flush();
  assert.equal(p.requests.length, 4);
  assert.equal(p.clock.timers.size, 0);
});
