const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("typescript");

const relay = "https://relay.example";
const playbackUrl = relay + "/live/18c9cf1f-11e7-4de5-936e-426870509d28/index.m3u8?pass=test-ticket";
const fileName = require.resolve("../src/components/stream/BroadcastPlayer.tsx");
const code = ts.transpileModule(fs.readFileSync(fileName, "utf8"), {
  fileName, compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText;

// Exercise the poller and player without an account, cookies, storage or a real broadcast.
function guest(t, embedded = false, joined, Hls) {
  const slots = [], effects = [], timers = new Map(), requests = [], playback = [];
  let now = 100000;
  let index, state, controls, attempts = 0;
  const video = Object.assign(new EventTarget(), {
    currentTime: 0, paused: true, canPlayType: () => Hls ? "" : "probably", loads: 0, load() { this.loads++; }, removeAttribute(key) { delete this[key]; },
    async play() {
      if (!embedded && ++attempts === 1) throw new DOMException("Tap required", "NotAllowedError");
      this.paused = false;
      this.dispatchEvent(new Event("playing"));
      controls.video.onPlaying?.();
    },
  });
  const hooks = {
    useState(initial) {
      const i = index++;
      if (!(i in slots)) slots[i] = initial;
      return [slots[i], next => { slots[i] = typeof next === "function" ? next(slots[i]) : next; }];
    },
    useRef(initial) { return slots[index++] ??= { current: initial }; },
    useEffect(run, deps) {
      const i = index++, old = slots[i];
      if (!old || deps.some((value, j) => value !== old.deps[j])) {
        effects.push(() => { old?.cleanup?.(); slots[i] = { deps, cleanup: run() }; });
      }
    },
  };
  const jsx = (type, props) => ({ type, props });
  const player = {};
  vm.runInNewContext(code, {
    exports: player, URL, AbortController, Date: { now: () => now }, document: new EventTarget(),
    require(name) {
      if (name === "react") return hooks;
      if (name === "react/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "fragment" };
      if (name === "lucide-react") return {};
      if (name === "hls.js" && Hls) return { default: Hls };
      throw Error("Unexpected player dependency: " + name);
    },
    window: { setTimeout(fn, ms) { timers.set(fn, now + ms); return fn; }, clearTimeout(id) { timers.delete(id); } },
    fetch: (url, options) => new Promise(resolve => requests.push({ url, options, resolve })),
  }, { filename: fileName });
  function visit(node) {
    if (Array.isArray(node)) return node.map(visit).join("");
    if (!node || typeof node !== "object") return typeof node === "string" ? node : "";
    if (typeof node.type === "function") return visit(node.type(node.props));
    assert.ok(!["form", "input", "dialog"].includes(node.type), "the player itself has no additional form after admission");
    const label = visit(node.props.children).trim();
    if (node.type === "video") { node.props.ref.current = video; controls.video = node.props; }
    if (node.type === "button") controls[label] = node.props.onClick;
    return label;
  }
  const onPlaybackChange = (url, playing) => playback.push([url, playing]);
  function render() {
    index = 0;
    controls = {};
    state = player.useBroadcast(relay, "room-pass", joined);
    visit(player.BroadcastStage({ state, muted: false, onPlaybackChange }));
    slots.splice(index).forEach(slot => slot?.cleanup?.());
    effects.splice(0).forEach(effect => effect());
  }
  t.after(() => { slots.forEach(slot => slot?.cleanup?.()); assert.equal(timers.size, 0); });
  render();
  return {
    video, playback, requests, get controls() { return controls; },
    async flush() { await new Promise(resolve => setImmediate(resolve)); render(); },
    advance(ms) {
      const end = now + ms;
      while (Math.min(...timers.values()) <= end) this.nextTimer();
      now = end;
    },
    nextTimer() {
      const [fn] = [...timers].sort((a, b) => a[1] - b[1])[0] ?? [];
      assert.ok(fn, "the player scheduled a timer");
      now = timers.get(fn);
      timers.delete(fn);
      fn();
    },
    async poll(data, ok = true, status = ok ? 200 : 503) {
      for (let i = 0; i < 10 && !requests.length; i++) this.nextTimer();
      assert.equal(requests.length, 1);
      const { url, options, resolve } = requests.shift();
      assert.equal(String(url), "/api/stream/attendance");
      assert.deepEqual(JSON.parse(options.body), { action: "check", pass: "room-pass" });
      assert.equal(options.credentials, "same-origin");
      assert.equal(options.cache, "no-store");
      resolve({ ok, status, json: async () => { if (data instanceof Error) throw data; return data; } });
      await this.flush();
      return state?.state;
    },
  };
}

function ranges(...pairs) {
  return { length: pairs.length, start: i => pairs[i][0], end: i => pairs[i][1] };
}

test("an admitted guest loads the join playlist before polling, then immediately honors denial", async t => {
  const g = guest(t, true, { live: true, playbackUrl });
  await g.flush();
  assert.equal(g.video.src, playbackUrl);
  assert.equal(g.requests.length, 0);
  g.advance(6999);
  assert.equal(g.requests.length, 0);
  g.advance(1);
  assert.equal(g.requests.length, 1);
  assert.equal(await g.poll(null, false), "live");
  assert.equal(await g.poll(new Error("non-JSON denial"), false, 403), "unavailable");
  assert.equal(g.video.src, undefined);
  g.advance(30000);
  assert.equal(g.requests.length, 0);
});

test("join and check reject foreign, unsigned or malformed playlist URLs", async t => {
  for (const url of [playbackUrl.replace(relay, "https://other.example"), playbackUrl.split("?")[0],
    relay + "/unrelated?pass=x", "http://["]) {
    const g = guest(t, true, { live: true, playbackUrl: url });
    await g.flush();
    assert.equal(g.video.src, undefined);
    assert.equal(await g.poll({ live: true, playbackUrl: url }), "unavailable");
    assert.equal(g.video.src, undefined);
  }
});

test("standard hls.js stays three segments behind and stops on removal", async t => {
  let config, source, attached, destroyed = false;
  class Hls {
    static isSupported() { return true; }
    static Events = { ERROR: "error" };
    constructor(options) { this.config = config = options; }
    on() {}
    loadSource(url) { source = url; }
    attachMedia(video) { attached = video; }
    destroy() { destroyed = true; }
  }
  const g = guest(t, true, { live: true, playbackUrl }, Hls);
  await g.flush();
  await g.flush();
  assert.equal(source, playbackUrl);
  assert.equal(attached, g.video);
  assert.equal(config.lowLatencyMode, false);
  assert.equal(config.liveSyncDurationCount, 3);
  assert.equal(config.liveMaxLatencyDurationCount, 7);
  await g.video.play();
  g.video.seekable = ranges([96, 120]);
  g.video.currentTime = 114;
  g.video.dispatchEvent(new Event("timeupdate"));
  g.video.currentTime = 100;
  g.video.dispatchEvent(new Event("seeking"));
  assert.equal(config.liveMaxLatencyDurationCount, Infinity);
  g.video.currentTime = 115;
  g.video.dispatchEvent(new Event("seeking"));
  assert.equal(config.liveMaxLatencyDurationCount, 7);
  g.video.paused = true;
  g.video.dispatchEvent(new Event("pause"));
  assert.equal(config.liveMaxLatencyDurationCount, Infinity);
  await g.poll({ denied: "remove" }, false, 403);
  assert.equal(destroyed, true);
});

test("native drift correction requires an available buffer and honors intentional rewind", async t => {
  const g = guest(t, true);
  await g.poll({ live: true, playbackUrl });
  await g.video.play();
  g.video.currentTime = 100;
  g.video.seekable = ranges([96, 120]);
  g.video.buffered = ranges([99, 104]);
  g.advance(1000);
  assert.equal(g.video.currentTime, 100);
  g.video.currentTime = 101;
  g.video.buffered = ranges([99, 120]);
  g.advance(1000);
  assert.equal(g.video.currentTime, 114);
  g.video.currentTime = 100;
  g.video.dispatchEvent(new Event("seeking"));
  for (let i = 0; i < 12; i++) {
    g.video.currentTime++;
    g.video.seekable = ranges([96 + i, 120 + i]);
    g.video.buffered = ranges([99 + i, 120 + i]);
    g.advance(1000);
    assert.equal(g.video.currentTime, 101 + i);
  }
  assert.equal(g.video.loads, 0);
});

test("a stalled viewer can cross a short buffered gap without a player restart", async t => {
  const g = guest(t, true);
  await g.poll({ live: true, playbackUrl });
  await g.video.play();
  g.video.buffered = ranges([0, 0.01], [0.4, 4]);
  g.advance(2000);
  assert.equal(g.video.currentTime, 0.5);
  g.advance(4000);
  assert.equal(g.video.currentTime, 0.5, "do not keep skipping ahead on a stuck decoder");
  assert.equal(g.video.loads, 0);
});

test("real progress or a deliberate pause cancels a pending freeze reload", async t => {
  for (const pause of [false, true]) {
    const g = guest(t, true);
    await g.poll({ live: true, playbackUrl });
    await g.video.play();
    g.advance(10000);
    g.video.paused = pause;
    g.video.currentTime = 1;
    g.video.dispatchEvent(new Event(pause ? "pause" : "timeupdate"));
    g.advance(1500);
    await g.flush();
    assert.equal(g.video.loads, 0);
    assert.deepEqual(g.playback.at(-1), [playbackUrl, !pause]);
  }
});

test("a guest can wait for a broadcast, tap to play when autoplay is denied and keep watching through a failed poll", async t => {
  const g = guest(t);
  assert.equal(await g.poll({ live: false }), "offline");
  assert.equal(g.controls.video, undefined);
  assert.equal(await g.poll({ live: true, playbackUrl }), "live");
  assert.equal(g.video.src, playbackUrl);
  assert.ok(g.controls.video.controls && g.controls.video.playsInline);
  g.video.dispatchEvent(new Event("canplay"));
  await g.flush();
  assert.ok(!g.playback.some(([, playing]) => playing));
  g.controls["Watch live"]();
  await g.flush();
  assert.deepEqual(g.playback.at(-1), [playbackUrl, true]);
  assert.equal(g.controls["Watch live"], undefined);
  assert.equal(await g.poll(null, false), "live");
  assert.equal(g.video.src, playbackUrl);
  assert.equal(await g.poll({ live: false }), "offline");
  assert.deepEqual(g.playback.at(-1), [playbackUrl, false]);
});

test("the embedded player offers a tap even if a mobile browser never fires canplay", async t => {
  const g = guest(t, true);
  await g.poll({ live: true, playbackUrl });
  assert.equal(g.video.src, playbackUrl);
  g.nextTimer();
  await g.flush();
  g.controls["Watch live"]();
  await g.flush();
  assert.equal(g.video.paused, false);
  assert.equal(g.controls["Watch live"], undefined);
});

test("a failed status request or foreign playlist cannot start video, and the next valid status recovers", async t => {
  const g = guest(t);
  assert.equal(await g.poll(null, false), "unavailable");
  assert.equal(await g.poll({ live: true, playbackUrl: "https://other.example/live/index.m3u8" }), "unavailable");
  assert.equal(g.video.src, undefined);
  assert.equal(await g.poll({ live: true, playbackUrl }), "live");
  assert.equal(g.video.src, playbackUrl);
});

test("an expired or removed admission tears down playback and stops polling", async t => {
  const g = guest(t);
  assert.equal(await g.poll({ live: true, playbackUrl }), "live");
  g.nextTimer(); // Mobile play prompt precedes the access poll.
  assert.equal(await g.poll({ denied: "remove" }, false, 403), "unavailable");
  assert.equal(g.video.src, undefined);
  assert.equal(g.controls.video, undefined);
});

test("silent freeze reopens the admitted playlist once, even without waiting events", async t => {
  const g = guest(t, true);
  await g.poll({ live: true, playbackUrl });
  await g.video.play();
  g.advance(7000);
  await g.poll({ live: true, playbackUrl });
  g.advance(2500);
  await g.flush();
  assert.equal(g.video.loads, 0);
  g.advance(2000);
  await g.flush();
  assert.equal(g.video.loads, 1);
  assert.equal(g.video.src, playbackUrl);
  await g.video.play();
  for (let i = 0; i < 16; i++) {
    g.video.currentTime += 2;
    g.video.dispatchEvent(new Event("timeupdate"));
    g.advance(2000);
  }
  await g.flush();
  assert.equal(g.video.loads, 1);
  assert.deepEqual(g.playback.at(-1), [playbackUrl, true]);
});

test("a viewer pause never triggers automatic playback", async t => {
  const g = guest(t, true);
  await g.poll({ live: true, playbackUrl });
  await g.video.play();
  g.video.paused = true;
  g.video.dispatchEvent(new Event("pause"));
  g.advance(30000);
  await g.flush();
  assert.equal(g.video.loads, 0);
  assert.deepEqual(g.playback.at(-1), [playbackUrl, false]);
});

test("repeated media errors back off, deduplicate and eventually offer manual retry", async t => {
  const g = guest(t, true);
  await g.poll({ live: true, playbackUrl });
  for (let i = 0; i < 4; i++) {
    g.video.dispatchEvent(new Event("error"));
    g.video.dispatchEvent(new Event("error"));
    g.advance(4000);
    await g.flush();
    assert.equal(g.video.loads, Math.min(3, i + 1));
  }
  g.controls["Retry playback"]();
  await g.flush();
  assert.equal(g.video.loads, 4);
  await g.flush(); // Render the reset from the new playback effect.
  assert.equal(g.controls["Retry playback"], undefined);
});
