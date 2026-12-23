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
function guest(t, embedded = false) {
  const slots = [], effects = [], timers = new Map(), requests = [], playback = [];
  let now = 100000;
  let index, state, controls, attempts = 0;
  const video = Object.assign(new EventTarget(), {
    currentTime: 0, paused: true, canPlayType: () => "probably", loads: 0, load() { this.loads++; }, removeAttribute(key) { delete this[key]; },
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
    state = player.useBroadcast(relay, "room-pass");
    visit(player.BroadcastStage({ state, muted: false, onPlaybackChange }));
    slots.splice(index).forEach(slot => slot?.cleanup?.());
    effects.splice(0).forEach(effect => effect());
  }
  t.after(() => { slots.forEach(slot => slot?.cleanup?.()); assert.equal(timers.size, 0); });
  render();
  return {
    video, playback, get controls() { return controls; },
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
      resolve({ ok, status, json: async () => data });
      await this.flush();
      return state?.state;
    },
  };
}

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
