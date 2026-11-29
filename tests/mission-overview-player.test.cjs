const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");

const find = (tree, predicate) => Array.isArray(tree) ? tree.flatMap(node => find(node, predicate)) : !tree || typeof tree !== "object" ? [] : [...(predicate(tree) ? [tree] : []), ...find(tree.props?.children, predicate)];
const text = tree => Array.isArray(tree) ? tree.map(text).join("") : tree == null || typeof tree === "boolean" ? "" : typeof tree === "object" ? text(tree.props?.children) : String(tree);
const drain = async () => { for (let i = 0; i < 16; i++) await Promise.resolve(); };

// Execute the real component callbacks against a media lifecycle, without a browser/network.
// A native media element with preload=none does not produce canplay by itself.
function player({ mse = true, mseWorks = true, native = true, nativeWorks = true, requiresGesture = false } = {}) {
  const filename = process.env.MISSION_PLAYER_TEST_SOURCE || path.resolve(__dirname, "../src/components/mission/MissionOverview.tsx");
  const compiled = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    fileName: filename,
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText;
  const slots = [], loads = [], sessions = [], timers = new Map(), timerHistory = [];
  let cursor = 0, effects = [], tree, dirty = false, mounted = true, gesture = false, videoProps, afterUnmount = 0, timerId = 0;
  const changed = (before, after) => !before || !after || before.length !== after.length || after.some((value, index) => !Object.is(value, before[index]));
  const react = {
    useId: () => "overview",
    useState(initial) {
      const index = cursor++;
      if (!slots[index]) slots[index] = { value: initial };
      return [slots[index].value, next => {
        if (!mounted) { afterUnmount++; return; }
        const value = typeof next === "function" ? next(slots[index].value) : next;
        if (!Object.is(value, slots[index].value)) { slots[index].value = value; dirty = true; }
      }];
    },
    useRef(initial) { const index = cursor++; return slots[index] ||= { current: initial }; },
    useEffect(effect, deps) {
      const index = cursor++, before = slots[index];
      if (!before || changed(before.deps, deps)) effects.push(() => { before?.cleanup?.(); slots[index] = { deps, cleanup: effect() }; });
    },
  };
  class Video extends EventTarget {
    preload = "none"; paused = true; readyState = 0; duration = NaN; currentTime = 0;
    source = ""; loading = false; waiting = []; transport = "native";
    get src() { return this.source; }
    set src(value) { this.source = value; if (this.preload !== "none") this.startNative(); }
    canPlayType() { return native ? "maybe" : ""; }
    startNative() {
      if (!this.source || this.transport !== "native" || this.loading || !nativeWorks) return;
      this.loading = true; loads.push(this.source);
      queueMicrotask(() => { if (this.source) this.ready(); });
    }
    ready() {
      this.readyState = 4; this.duration = 904.64;
      this.dispatchEvent(new Event("canplay"));
      for (const resolve of this.waiting.splice(0)) { this.begin(); resolve(); }
    }
    begin() { const wasPaused = this.paused; this.paused = false; if (wasPaused) { videoProps?.onPlay?.(); this.dispatchEvent(new Event("playing")); } }
    play() {
      if (requiresGesture && !gesture) return Promise.reject(Object.assign(new Error("A user gesture is required"), { name: "NotAllowedError" }));
      if (this.readyState >= 3) { this.begin(); return Promise.resolve(); }
      if (this.transport === "native") this.startNative();
      return new Promise(resolve => this.waiting.push(resolve));
    }
    pause() { this.paused = true; }
    load() { if (!this.source) { this.readyState = 0; this.paused = true; this.loading = false; } else if (this.preload !== "none") this.startNative(); }
    removeAttribute(name) { if (name === "src") this.source = ""; }
  }
  const video = new Video();
  class Hls {
    static Events = { ERROR: "error", MANIFEST_PARSED: "manifest", MEDIA_ATTACHED: "attached" };
    static isSupported = () => mse;
    listeners = new Map(); destroyed = false;
    constructor() { sessions.push(this); }
    on(event, callback) { this.listeners.set(event, callback); }
    loadSource(url) { this.source = url; this.schedule(); }
    attachMedia(media) { this.media = media; media.transport = "mse"; media.src = `blob:overview-${sessions.length}`; this.schedule(); }
    schedule() {
      if (!this.media || !this.source || this.loading) return;
      this.loading = true; loads.push(this.source);
      queueMicrotask(() => {
        if (this.destroyed || !mseWorks) return;
        this.listeners.get(Hls.Events.MEDIA_ATTACHED)?.();
        this.listeners.get(Hls.Events.MANIFEST_PARSED)?.();
        this.media.ready();
      });
    }
    destroy() { this.destroyed = true; }
  }
  const jsx = (type, props) => ({ type, props: props || {} });
  const mod = { exports: {} };
  const context = vm.createContext({
    Promise, URLSearchParams, console,
    setTimeout: (callback, ms) => { const id = ++timerId; timers.set(id, { callback, ms }); timerHistory.push(callback); return id; },
    clearTimeout: id => timers.delete(id),
    window: { location: { search: "", origin: "https://example.org" } }, document: { querySelector: () => null },
  });
  vm.runInContext(`(function(require,module,exports){${compiled}\n})`, context, { filename })(name => {
    if (name === "react") return react;
    if (name === "react/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "Fragment" };
    if (name === "next/link") return { __esModule: true, default: "Link" };
    if (name === "lucide-react") return new Proxy({}, { get: (_, key) => "icon:" + String(key) });
    if (name === "hls.js") return { __esModule: true, default: Hls };
    if (name === "@/lib/mission-overview") return { MISSION_OVERVIEW: { source: "/videos/one-mission/overview.m3u8", poster: "/images/one-mission/overview-poster.jpg", duration: "15:05", publicPath: "/one-mission" } };
    if (name.endsWith(".css")) return {};
    throw new Error("Unexpected player dependency: " + name);
  }, mod, mod.exports);
  function render() {
    let turns = 0;
    do {
      assert.ok(turns++ < 20, "Player settles"); cursor = 0; effects = []; dirty = false;
      tree = mod.exports.MissionOverview({});
      const node = find(tree, node => node.type === "video")[0];
      node.props.ref.current = video; videoProps = node.props; video.preload = node.props.preload;
      effects.forEach(effect => effect());
    } while (dirty);
  }
  function clickNow(label) {
    const matches = find(tree, node => node.type === "button" && (node.props["aria-label"] === label || text(node) === label));
    assert.equal(matches.length, 1, label);
    gesture = true; matches[0].props.onClick(); gesture = false;
    render();
  }
  async function settle() { await drain(); render(); await drain(); render(); }
  render();
  return {
    video, loads, sessions, timers, timerHistory, clickNow, settle,
    allowMse: () => { mseWorks = true; },
    buttons: () => find(tree, node => node.type === "button"),
    alerts: () => find(tree, node => node.props.role === "alert"),
    async click(label) {
      clickNow(label); await settle();
    },
    async timeout() {
      const [id, timer] = [...timers.entries()].find(([, timer]) => timer.ms === 25_000) ?? [];
      assert.ok(timer, "A stalled startup has a bounded watchdog");
      timers.delete(id); timer.callback(); await settle();
    },
    async unmount() { mounted = false; slots.forEach(slot => slot?.cleanup?.()); await drain(); assert.equal(afterUnmount, 0); },
  };
}

test("one overview click starts playback when a browser advertises native HLS but only its MSE path delivers media", async () => {
  const p = player({ mse: true, native: true, nativeWorks: false });
  assert.equal(p.loads.length, 0, "Visiting the page does not download the overview");
  await p.click("Play the One Mission overview, 15 minutes 5 seconds");
  assert.equal(p.video.paused, false, "The clicked overview must reach playing state");
  assert.equal(p.video.duration, 904.64);
  assert.equal(p.alerts().length, 0);
  assert.equal(p.timers.size, 0, "Successful playback cancels the startup watchdog");
  p.video.pause();
  assert.equal(p.timers.size, 0, "A deliberate pause must not schedule a player reset");
  assert.equal(p.sessions[0].destroyed, false);
  await p.unmount();
});

test("a native-only browser starts loading after the overview click without waiting for a canplay event that cannot arrive", async () => {
  const p = player({ mse: false, native: true });
  assert.equal(p.loads.length, 0);
  await p.click("Play the One Mission overview, 15 minutes 5 seconds");
  assert.ok(p.loads.length > 0, "The user click initiates native media loading");
  assert.equal(p.video.paused, false);
  assert.equal(p.video.duration, 904.64);
  await p.unmount();
});

test("browser gesture restrictions expose a working direct Play action instead of an error or a stuck player", async () => {
  const p = player({ requiresGesture: true });
  await p.click("Play the One Mission overview, 15 minutes 5 seconds");
  assert.equal(p.video.paused, true);
  assert.equal(p.alerts().length, 0, "An autoplay restriction is recoverable");
  assert.equal(p.timers.size, 0, "Waiting for the user's direct Play click must not expire");
  await p.click("Play overview");
  assert.equal(p.video.paused, false);
  assert.equal(p.alerts().length, 0);
  assert.equal(p.timers.size, 0);
  await p.unmount();
});

test("stalled native and MSE startup stop loading and offer Retry video after 25 seconds", async () => {
  for (const options of [{ mse: true, mseWorks: false }, { mse: false, nativeWorks: false }]) {
    const p = player(options);
    assert.equal(p.timers.size, 0, "An unwatched video has no loading timer");
    await p.click("Play the One Mission overview, 15 minutes 5 seconds");
    assert.equal(p.video.readyState, 0);
    assert.notEqual(p.video.src, "");
    await p.timeout();
    assert.match(text(p.alerts()), /The video couldn’t load\. Please try again\./);
    assert.ok(p.buttons().some(button => text(button) === "Retry video"));
    assert.equal(p.video.src, "", "A failed session releases its media source");
    assert.equal(p.video.paused, true);
    assert.equal(p.timers.size, 0);
    assert.ok(p.sessions.every(session => session.destroyed), "Failed HLS sessions stop requests and release resources");
    await p.unmount();
  }
});

test("Retry video creates a fresh session that old cleanup and late callbacks cannot remove", async () => {
  const p = player({ mseWorks: false });
  await p.click("Play the One Mission overview, 15 minutes 5 seconds");
  const oldTimeout = p.timerHistory[0];
  await p.timeout();
  p.allowMse();
  await p.click("Retry video");
  assert.equal(p.sessions.length, 2);
  assert.equal(p.sessions[0].destroyed, true);
  assert.equal(p.sessions[1].destroyed, false);
  assert.equal(p.video.paused, false);
  assert.equal(p.video.src, "blob:overview-2");
  oldTimeout();
  p.sessions[0].listeners.get("error")?.("error", { fatal: true });
  await p.settle();
  assert.equal(p.alerts().length, 0);
  assert.equal(p.video.paused, false);
  assert.equal(p.video.src, "blob:overview-2");
  assert.equal(p.timers.size, 0);
  await p.unmount();
});

test("a player import resolving after startup failed cannot attach a new media session", async () => {
  const p = player();
  p.clickNow("Play the One Mission overview, 15 minutes 5 seconds");
  await p.timeout();
  assert.equal(p.sessions.length, 0, "The late lazy import observes the cancelled session");
  assert.equal(p.video.src, "");
  assert.equal(p.alerts().length, 1);
  await p.click("Retry video");
  assert.equal(p.sessions.length, 1);
  assert.equal(p.video.paused, false);
  assert.equal(p.alerts().length, 0);
  await p.unmount();
});

test("native media errors clean up immediately and show the same retry state", async () => {
  const p = player({ mse: false, nativeWorks: false });
  await p.click("Play the One Mission overview, 15 minutes 5 seconds");
  p.video.dispatchEvent(new Event("error"));
  await p.settle();
  assert.equal(p.alerts().length, 1);
  assert.equal(p.video.src, "");
  assert.equal(p.timers.size, 0);
  await p.unmount();
});
