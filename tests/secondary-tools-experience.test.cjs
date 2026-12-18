const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");
const assets = require("../src/data/signalAssets.ts");
const lifecycle = require("../src/lib/plays/lifecycle.ts");
const diagnostics = require("../src/lib/plays/diagnostics.ts");
const intent = require("../src/lib/plays/intent.ts");
const scan = require("../src/lib/pulse/scan.ts");
const comparison = require("../src/lib/pulse/comparison.ts");
const { atlasPlayChart } = require("../src/lib/atlas/chart.ts");
const { mergeSavedPlays, SIGNALS_UPDATED_EVENT } = require("../src/lib/atlas/signals.ts");

const NOW = Date.parse("2026-11-25T16:00:00Z");
const drain = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
const text = (tree) => Array.isArray(tree) ? tree.map(text).join("") : tree == null || typeof tree === "boolean" ? "" : typeof tree === "object" ? text(tree.props?.children) : String(tree);
const nodes = (tree, predicate) => Array.isArray(tree) ? tree.flatMap((child) => nodes(child, predicate)) : !tree || typeof tree !== "object" ? [] : [...(predicate(tree) ? [tree] : []), ...nodes(tree.props?.children, predicate)];
const store = () => { const values = new Map(); return { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: (key) => values.delete(key) }; };
const isType = (name) => (node) => node.type === name || typeof node.type === "function" && node.type.name === name;

function play(id = NOW - 5000, symbol = "XAU/USD") {
  return { id, symbol, td: symbol, name: "Gold", market: "metal", interval: "15min", style: "intraday", method: "best", orderType: "limit",
    price: 3600, marketClosed: false, as_of: new Date(id).toISOString(), asOf: new Date(NOW - 60_000).toISOString(), status: "open",
    candles: [0, 1, 2].map((i) => ({ t: new Date(NOW - (3 - i) * 900_000).toISOString(), o: 3600 + i, h: 3603 + i, l: 3599 + i, c: 3601 + i })),
    signal: { direction: "LONG", status: "setup", gate_decision: "TRADE", entry: 3600, stopLoss: 3595, takeProfits: [3610, 3615], confidence: "Moderate", riskReward: "2:1", timeframe: "Intraday", rationale: "Saved reasoning", invalidation: "A close below 3595.", checklist: [{ label: "Retest", ok: true }] } };
}

// Real component handlers with controlled requests and clock. Nested charts/tickets
// remain inert nodes: a render or mode switch must never trigger their paid actions.
function harness(component, options = {}) {
  const file = component === "SignalGenerator" || component === "LivePrice" || component === "ExecuteSignal" ? "src/components/portal/SignalGenerator.tsx"
    : component === "FlowPositionChart" ? "src/components/om/flow/FlowPositionChart.tsx"
    : component === "PlayDetail" ? "src/components/om/plays/PlayDetail.tsx"
    : component === "PulseMovement" ? "src/components/om/pulse/PulseMovement.tsx" : "src/components/om/pulse/PulseHome.tsx";
  const filename = path.resolve(__dirname, "..", file);
  const compiled = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true }, fileName: filename,
  }).outputText;
  const slots = [], requests = [], timers = new Map(), listeners = new Map(), calls = [];
  const local = store(), session = options.session ?? store();
  if (options.recent) local.setItem("om_signals", JSON.stringify(options.recent));
  let experience = options.mode ?? "simple", props = options.props ?? {}, clock = NOW;
  let cursor = 0, effects = [], dirty = false, tree, timerId = 0, mounted = true;
  const changed = (a, b) => !a || !b || a.length !== b.length || b.some((value, i) => !Object.is(value, a[i]));
  const react = {
    useState(initial) { const i = cursor++; if (!slots[i]) slots[i] = { value: typeof initial === "function" ? initial() : initial }; return [slots[i].value, (next) => { if (!mounted) return; const value = typeof next === "function" ? next(slots[i].value) : next; if (!Object.is(value, slots[i].value)) { slots[i].value = value; dirty = true; } }]; },
    useRef(initial) { const i = cursor++; return slots[i] ??= { current: initial }; },
    useMemo(factory, deps) { const i = cursor++; if (!slots[i] || changed(slots[i].deps, deps)) slots[i] = { deps, value: factory() }; return slots[i].value; },
    useEffect(effect, deps) { const i = cursor++, before = slots[i]; if (!before || changed(before.deps, deps)) effects.push(() => { before?.cleanup?.(); slots[i] = { deps, cleanup: effect() }; }); },
  };
  react.useCallback = (fn, deps) => react.useMemo(() => fn, deps);
  const jsx = (type, value) => ({ type, props: value ?? {} });
  const timer = (fn, ms, repeat) => { const id = ++timerId; timers.set(id, { fn, ms, repeat }); return id; };
  class Clock extends Date { constructor(...args) { if (args.length) super(...args); else super(clock); } static now() { return clock; } }
  const context = vm.createContext({ Date: Clock, Math, Error, console, AbortController, URLSearchParams, Headers, Event,
    localStorage: local,
    window: { location: { search: options.search ?? "", pathname: "/portal/signals" }, sessionStorage: session,
      history: { replaceState() {} }, matchMedia: () => ({ matches: false }),
      addEventListener: (name, fn) => listeners.set(name, fn), removeEventListener: (name) => listeners.delete(name),
      dispatchEvent: (event) => listeners.get(event.type)?.(event) },
    document: { querySelector: () => null }, navigator: { clipboard: { writeText: (value) => calls.push(["copy", value]) } },
    requestAnimationFrame: (fn) => { fn(); return 1; },
    setTimeout: (fn, ms) => timer(fn, ms, false), clearTimeout: (id) => timers.delete(id),
    setInterval: (fn, ms) => timer(fn, ms, true), clearInterval: (id) => timers.delete(id),
    fetch: (url, init) => new Promise((resolve, reject) => { requests.push({ url, init, resolve, reject }); if (!options.allowLateResponses) init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true }); }),
  });
  const mod = { exports: {} };
  const requireHere = (name) => {
    if (name === "react") return react;
    if (name === "@/lib/stream-tool-drafts") return require("../src/lib/stream-tool-drafts.ts");
    if (name === "@/components/om/ToolWalkthrough") return { ToolWalkthrough: "ToolWalkthrough" };
    if (name === "@/components/stream/SendToLiveButton") return { SendToLiveButton: "SendToLiveButton" };
    if (name === "react/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "Fragment" };
    if (name === "../simple/MarketStory") return { ...require("../src/components/om/simple/MarketStory.tsx"), MarketStory: "MarketStory" };
    if (name === "lucide-react") return new Proxy({}, { get: (_, key) => `icon:${String(key)}` });
    if (name === "next/link") return { __esModule: true, default: "Link" };
    if (name.endsWith(".css")) return {};
    if (name === "@/components/om/experience") return { useExperienceMode: () => ({ mode: experience, isSimple: experience === "simple" }) };
    if (name === "@/components/om/shell") return { useNextShell: () => true };
    if (name === "@/data/signalAssets") return assets;
    if (name === "@/lib/plays/entryTracking") return require("../src/lib/plays/entryTracking.ts");
    if (name === "@/lib/plays/lifecycle") return lifecycle;
    if (name === "@/lib/plays/diagnostics") return diagnostics;
    if (name === "@/lib/plays/intent") return { ...intent, takeGenerateIntent: (storage, nonce, td) => intent.takeGenerateIntent(storage, nonce, td, clock) };
    if (name === "@/lib/pulse/scan") return scan;
    if (name === "@/lib/pulse/comparison") return comparison;
    if (name === "./PulseMovement") return { PulseMovement: "PulseMovement" };
    if (name === "@/lib/atlas/chart") return { atlasPlayChart };
    if (name === "@/lib/atlas/signals") return { mergeSavedPlays, SIGNALS_UPDATED_EVENT };
    if (name === "@/lib/atlas/open") return { openAtlas: (value) => calls.push(["atlas", value]) };
    if (name === "@/lib/creditConfig") return { CREDIT_COST: { signal: 3, scan: 2, deepdive: 1 } };
    if (name === "@/lib/statsClock") return { statsSince: () => "2026-01-01T00:00:00Z" };
    if (name === "@/lib/earnMission") return { earnMission: async () => {} };
    if (name === "@/components/om/chart/OmChart") return { OmChart: "OmChart" };
    if (name === "@/lib/flow/positionChart") return require("../src/lib/flow/positionChart.ts");
    if (component === "FlowPositionChart" && name === "@/lib/floor/overview") return require("../src/lib/floor/overview.ts");
    if (component === "FlowPositionChart" && name === "@/lib/flow/display") return require("../src/lib/flow/display.ts");
    if (name === "@/lib/floor/overview") return { accountName: () => "Account", maskAccount: String, money: String, ageText: (stamp, at) => `${Math.round((at - Date.parse(stamp)) / 1000)}s ago` };
    if (name === "@/lib/flow/display") return { pairName: String, lotsText: String, priceFor: (_symbol, value) => value == null ? "—" : String(value) };
    if (name === "./copykit") return { CopyAllBtn: "CopyAllBtn", buildTradeText: () => "saved levels" };
    if (name === "./quantUi") return { Levels: "Levels" };
    if (name === "./floor/DeepDive") return { DeepDiveModal: "DeepDiveModal" };
    if (name === "./TradeChat" || name === "@/components/portal/TradeChat") return { TradeChat: "TradeChat" };
    if (name === "@/components/om/plays/PlayDetail") return { PlayDetail: "PlayDetail" };
    if (name === "@/components/om/vision/VisionDirection") return { VisionDirection: "VisionDirection", VisionLevels: "VisionLevels" };
    if (name === "@/components/om/vision/VisionChart") return { VisionChart: "VisionChart" };
    if (name === "./PlayBreakdown") return { PlayBreakdown: "PlayBreakdown" };
    if (name === "@/components/om/ProductIcon") return { ProductIcon: "ProductIcon" };
    if (name === "@/components/om/MobileSection") return { MobileSection: "MobileSection" };
    throw new Error("Unexpected dependency: " + name);
  };
  const extra = component === "LivePrice" ? "exports.LivePrice=LivePrice;" : component === "Detail" ? "exports.Detail=Detail;" : "";
  vm.runInContext(`(function(require,module,exports){${compiled}\n${extra}\n})`, context, { filename })(requireHere, mod, mod.exports);
  function render(nextProps) { if (nextProps) props = { ...props, ...nextProps }; let turns = 0; do { assert.ok(turns++ < 25); cursor = 0; effects = []; dirty = false; tree = mod.exports[component](props); effects.forEach((effect) => effect()); } while (dirty); }
  render();
  return { requests, calls, render, find: (predicate) => nodes(tree, predicate), text: () => text(tree),
    mode(value) { experience = value; render(); },
    event(name, detail) { listeners.get(name)?.({ detail }); render(); },
    async reply(req, body, status = 200) { req.resolve({ ok: status >= 200 && status < 300, status, json: async () => body }); await drain(); render(); },
    async fail(req) { req.reject(new Error("Offline")); await drain(); render(); },
    advance(ms) { clock += ms; for (const value of timers.values()) if (value.repeat) value.fn(); render(); },
    fire(ms) { for (const [id, value] of [...timers]) if (!value.repeat && value.ms === ms) { timers.delete(id); value.fn(); } },
    unmount() { mounted = false; slots.forEach((slot) => slot?.cleanup?.()); },
  };
}

test("a late result check updates only its play and preserves a newer selection and newly received saved plays", async () => {
  const a = play(), b = play(NOW - 4000, "EUR/USD"), c = play(NOW - 1000, "GBP/USD");
  const h = harness("SignalGenerator", { recent: [a, b] });
  h.find(isType("PlayRow")).find((n) => n.props.r.id === a.id).props.onOpen(); h.render();
  const check = h.find(isType("PlayDetail"))[0].props.onCheck;
  check(); check(); h.render();
  const request = h.requests.find((r) => r.url === "/api/om-signal-check");
  assert.equal(JSON.parse(request.init.body).orderType, "limit");
  assert.equal(JSON.parse(request.init.body).as_of, a.as_of);
  assert.equal(h.requests.filter((r) => r.url === request.url).length, 1, "Rapid clicks share one result check");
  h.find(isType("PlayRow")).find((n) => n.props.r.id === b.id).props.onOpen(); h.render();
  h.event(SIGNALS_UPDATED_EVENT, { play: c });
  await h.reply(request, { status: "win", hitTp: 1, at: new Date(NOW).toISOString() });
  assert.equal(h.find(isType("PlayDetail"))[0].props.r.id, b.id);
  const saved = h.find(isType("PlayRow")).map((n) => n.props.r);
  assert.ok(saved.some((r) => r.id === c.id), "A later check cannot discard a play received while it was pending");
  assert.equal(saved.find((r) => r.id === a.id).status, "win");
  assert.equal(saved.find((r) => r.id === b.id).status, "open");
  const count = h.requests.length;
  h.mode("advanced"); h.mode("simple");
  assert.equal(h.find(isType("PlayDetail"))[0].props.r.id, b.id);
  assert.equal(h.requests.length, count, "Changing presentation cannot generate or execute a play");
  h.unmount();
});

test("deleting a play invalidates its in-flight result check so a late response cannot recreate it", async () => {
  const a = play(), h = harness("SignalGenerator", { recent: [a] });
  const row = h.find(isType("PlayRow"))[0];
  row.props.onCheck(); h.render();
  row.props.onDelete(); h.render();
  await h.reply(h.requests.find((r) => r.url === "/api/om-signal-check"), { status: "loss" });
  assert.equal(h.find(isType("PlayRow")).length, 0);
  assert.equal(h.requests.filter((r) => r.url === "/api/signals" && r.init?.method === "POST").length, 0);
  h.unmount();
});

test("authorized scalp and swing links pass their exact holding style to the paid request; ordinary links never generate", () => {
  for (const style of ["scalp", "swing"]) {
    const session = store(), nonce = intent.leaveGenerateIntent(session, "XAU/USD", style, NOW);
    const search = `?td=XAU%2FUSD&style=${style}&generate=${nonce}`;
    const h = harness("SignalGenerator", { session, search });
    const requests = h.requests.filter((r) => r.url === "/api/om-signal");
    assert.equal(requests.length, 1);
    assert.equal(JSON.parse(requests[0].init.body).style, style);
    assert.equal(JSON.parse(requests[0].init.body).td, "XAU/USD");
    h.mode("advanced"); h.mode("simple");
    assert.equal(h.requests.filter((r) => r.url === "/api/om-signal").length, 1);
    h.unmount();
    const repeated = harness("SignalGenerator", { session, search });
    assert.equal(repeated.requests.filter((r) => r.url === "/api/om-signal").length, 0);
    repeated.unmount();
  }
  const plain = harness("SignalGenerator", { search: "?td=XAU%2FUSD&style=swing&open=1" });
  assert.equal(plain.requests.filter((r) => r.url === "/api/om-signal").length, 0);
  plain.unmount();
});

test("manual quote refresh retains a dated fallback on failure and never labels a receipt as a live stream", async () => {
  const h = harness("LivePrice", { props: { td: "XAU/USD", entry: 3600, direction: "LONG", closed: true } });
  await h.reply(h.requests[0], { price: 3602 });
  assert.match(h.text(), /Price snapshot.*Fetched 0s ago.*may be delayed.*not streaming/);
  assert.doesNotMatch(h.text(), /Current price/);
  assert.ok(!h.find((n) => String(n.props.className).includes("animate-ping")).length);
  h.advance(60_000);
  assert.match(h.text(), /Fetched 60s ago/);
  assert.equal(h.requests.length, 1, "The age clock makes no provider request");
  const refresh = h.find((n) => n.props["aria-label"] === "Refresh price snapshot")[0];
  assert.equal(refresh.props.disabled, false, "A saved closed-session flag cannot prevent a new manual price read");
  refresh.props.onClick(); h.render();
  await h.fail(h.requests[1]);
  assert.match(h.text(), /Price refresh failed.*previous quote/);
  assert.match(h.text(), /3,602|3602/);
  assert.match(h.text(), /Fetched 60s ago/);
  h.unmount();
});

test("a late quote response cannot replace another symbol's snapshot", async () => {
  const h = harness("LivePrice", { props: { td: "XAU/USD", entry: 3600, direction: "LONG" } });
  const gold = h.requests[0];
  h.render({ td: "EUR/USD", entry: 1.1 });
  assert.equal(gold.init.signal.aborted, true);
  await h.reply(h.requests[1], { price: 1.12 });
  await h.reply(gold, { price: 3602 });
  assert.match(h.text(), /1\.12/); assert.doesNotMatch(h.text(), /3,602|3602/);
  h.unmount();
});

test("Simple saved plays retain original candles, every target, invalidation and hide unconfirmed tickets while Advanced restores the evidence grid", () => {
  const r = play(); r.signal.status = "no_trade"; r.signal.no_trade_reason = "Wait for a closed retest.";
  const h = harness("PlayDetail", { props: { r, madeMs: NOW, checking: false, updating: false,
    onCheck() {}, onUpdate() {}, onDive() {}, onAsk() {}, onClose() {}, update: null, live: "Quote receipt", ticket: "Execution review control", copy: "Copy saved levels", chat: null } });
  assert.equal(h.find(isType("VisionDirection")).length, 0);
  const chart = h.find(isType("VisionChart"))[0];
  assert.equal(chart.props.snapshot, true);
  assert.equal(chart.props.priceLive, false);
  assert.equal(chart.props.reference, true);
  const story = h.find(isType("MarketStory"))[0].props;
  assert.equal(story.feed, "recorded");
  assert.equal(story.stage, "forming");
  assert.match(story.next, /Wait for confirmation/);
  assert.ok(h.find(n => n.type === "details" && !n.props.open && text(n).includes("Plan prices and rules")).length);
  assert.match(h.text(), /Reference prices · confirmation required/);
  assert.match(h.text(), /Entry3600Stop loss3595Target 13610Target 23615/);
  assert.match(h.text(), /Cancel this idea if:.*A close below 3595/);
  assert.doesNotMatch(h.text(), /manual override|Execution review control|Check result/);
  h.mode("advanced");
  assert.equal(h.find(isType("VisionDirection")).length, 1);
  assert.deepEqual(h.find(isType("VisionChart"))[0].props.levels, chart.props.levels);
  assert.equal(h.requests.length, 0);
  h.unmount();
});

test("Simple Pulse retains scan age and price levels without inventing a chart or confirming a stale scan", () => {
  const setup = { symbol: "XAU/USD", td: "XAU/USD", name: "Gold", dir: "LONG", price: 3600,
    confirmed: 4, total: 6, checklist: [{ label: "RSI factor", ok: true }], zone: "discount", rsi: 51,
    entry: 3600, stopLoss: 3595, takeProfits: [3610, 3615], riskReward: "2:1" };
  const home = harness("PulseHome", { props: { setups: [setup], loading: false, asOf: new Date(NOW - 20 * 60_000).toISOString(), msg: "Latest scan failed", hydrated: true, scan() {}, onDeepDive() {} } });
  assert.match(home.text(), /An earlier scan.*Scan again for current conditions/);
  assert.match(home.text(), /Leans up/);
  assert.match(home.text(), /history unavailable for this scan/i);
  assert.equal(home.find(isType("PulseMovement")).length, 0, "A legacy scan cannot draw a price history");
  const meter = home.find(n => n.type === "meter")[0];
  assert.equal(meter.props.max, setup.total);
  assert.equal(meter.props.value, setup.confirmed);
  const detail = home.find(isType("Detail"))[0];
  assert.equal(detail.props.stale, true);
  const h = harness("Detail", { props: detail.props });
  const story = h.find(isType("MarketStory"))[0].props;
  assert.equal(story.feed, "delayed");
  assert.match(story.pausedNext, /new scan before making a plan/);
  assert.ok(h.find(n => n.type === "details" && !n.props.open && text(n).includes("Reference prices")).length);
  assert.match(h.text(), /Entry3600Stop3595Target 13610/);
  assert.match(h.text(), /not a confirmed trade|Not a confirmed setup/);
  assert.ok(h.find(n => n.type === "Link" && text(n) === "Open in OM AI Plays" && n.props.href.includes("td=XAU%2FUSD")).length);
  assert.match(h.text(), /Generating a play costs 3 credits/);
  assert.equal(h.find(isType("VisionChart")).length, 0);
  assert.equal(h.requests.length + home.requests.length, 0);
  h.render({ isSimple: false });
  assert.match(h.text(), /RSI51.*RSI factor/);
  assert.equal(h.requests.length, 0);
  h.unmount(); home.unmount();
});

test("Pulse compares the same six completed hours on one scale and leaves incomplete histories blank", () => {
  const hour = 3_600_000;
  const hourly = (closes) => closes.map((close, i) => ({
    datetime: new Date(NOW - (7 - i) * hour).toISOString(), close: String(close),
  }));
  // Include the forming hour to catch an accidental look-ahead in the last point.
  const gold = comparison.pulseComparison(hourly([100, 101, 102, 102, 104, 103, 102, 250]).reverse(), NOW);
  const euro = comparison.pulseComparison(hourly([200, 198, 197, 196, 194, 192, 190]), NOW);
  assert.deepEqual(gold, { end: NOW, changes: [0, 1, 2, 2, 4, 3, 2] });
  assert.deepEqual(euro.changes, [0, -1, -1.5, -2, -3, -4, -5]);
  assert.equal(comparison.pulseComparison(hourly([100, 101, 102, 103, 104, 105, 106]).filter((_, i) => i !== 3), NOW), null);
  const setup = (td, history) => ({ td, symbol: td, name: td, comparison: history,
    dir: "SHORT", confirmed: 3, total: 5, price: 100, checklist: [], takeProfits: [] });
  const home = harness("PulseHome", { props: { setups: [
    setup("XAU/USD", gold), setup("EUR/USD", euro), setup("BTC/USD", { ...gold, end: NOW - hour }),
  ], loading: false, asOf: new Date(NOW).toISOString(), msg: "", hydrated: true, scan() {}, onDeepDive() {} } });
  const mobile = () => nodes(home.find(n => n.type === "ul" && n.props["aria-label"] === "Markets ranked by confirmations")[0], isType("PulseMovement"));
  const charts = mobile().map(n => n.props);
  assert.deepEqual(charts.map(c => c.series), [gold, euro, null]);
  assert.ok(charts.every(c => c.scale === 5), "Positive and negative series share their largest absolute percent");
  const movement = harness("PulseMovement", { props: charts[0] });
  assert.match(movement.text(), /\+2\.00%/);
  const points = movement.find(n => n.type === "polyline")[0].props.points.split(" ").map(p => p.split(",").map(Number));
  assert.equal(points.length, 7);
  assert.equal(points[0][1], 14);
  assert.ok(points[4][1] < points[6][1] && points[6][1] < points[0][1], "A retreat from the peak remains visible above the common baseline");
  movement.render(charts[1]);
  assert.match(movement.text(), /-5\.00%/);
  assert.ok(Number(movement.find(n => n.type === "circle")[0].props.cy) > points[0][1]);
  movement.render(charts[2]);
  assert.equal(movement.find(n => n.type === "polyline").length, 0);
  home.find(n => n.type === "button" && text(n) === "Commodities")[0].props.onClick(); home.render();
  assert.equal(mobile().length, 1);
  assert.equal(mobile()[0].props.scale, 5, "Filtering a row must not silently magnify its price movement");
  home.advance(20 * 60_000);
  assert.equal(home.find(isType("Detail"))[0].props.stale, true);
  assert.equal(home.requests.length, 0, "Filtering, viewing, and aging the scan make no new request");
  home.unmount(); movement.unmount();
});

const ownedPosition = (id) => ({ id, symbol: "XAUUSD", side: "buy", at: new Date(NOW - 3_600_000).toISOString(),
  source: "genx", qty: 0.1, entry: 3600, stop: 3590, target: 3615 });
const flowProps = (accountId, positionId) => ({ accountId, environment: "demo", position: ownedPosition(positionId),
  currency: "USD", hide: false, simple: true, now: NOW });
const chartSnapshot = (props) => ({ ok: true, accountId: props.accountId, environment: props.environment, positionId: props.position.id,
  symbol: props.position.symbol, brokerSymbol: null, side: props.position.side, observedAt: new Date(NOW).toISOString(),
  entry: 3600, stop: 3591.25, target: 3611.5, unrealizedPnl: 73.61,
  bars: Array.from({ length: 6 }, (_, i) => ({ t: NOW - (6 - i) * 300_000, o: 3598 + i, h: 3602 + i, l: 3596 + i, c: 3601 + i })) });
function assertRead(request, props) {
  assert.equal(request.url, "/api/flow/position-chart");
  assert.equal(request.init?.method ?? "GET", "GET");
  assert.equal(request.init?.body, undefined);
  const headers = new Headers(request.init?.headers);
  assert.equal(headers.get("x-floor-account"), props.accountId);
  assert.equal(headers.get("x-floor-env"), props.environment);
  assert.equal(headers.get("x-flow-position"), props.position.id);
}

test("Flow shows only the currently selected account and position and a presentation change cannot submit an order", async () => {
  const first = flowProps("account-a", "position-a");
  const second = flowProps("account-b", "position-a");
  const last = { ...flowProps("account-b", "position-b"), environment: "live" };
  const h = harness("FlowPositionChart", { props: first, allowLateResponses: true });
  assertRead(h.requests[0], first);
  h.render(second); assertRead(h.requests[1], second);
  h.render(last); assertRead(h.requests[2], last);
  const evidence = chartSnapshot(last);
  await h.reply(h.requests[2], evidence);
  const chart = () => h.find(isType("OmChart"))[0]?.props;
  assert.ok(chart());
  assert.equal(chart().framing, "setup");
  assert.deepEqual(Array.from(chart().levels, l => l.price), [evidence.entry, evidence.stop, evidence.target]);
  assert.equal(chart().bars.length, evidence.bars.length);
  assert.match(h.text(), /73\.61/);
  await h.reply(h.requests[0], { ...chartSnapshot(first), unrealizedPnl: 1001.21 });
  await h.reply(h.requests[1], { ...chartSnapshot(second), unrealizedPnl: 2002.43 });
  assert.match(h.text(), /73\.61/);
  assert.doesNotMatch(h.text(), /1001\.21|2002\.43/);
  h.render({ simple: false, hide: true });
  assert.equal(chart().framing, "context");
  assert.doesNotMatch(h.text(), /73\.61/);
  assert.equal(h.find(n => n.props["data-tone"] === "up" || n.props["data-tone"] === "down").length, 0, "Masked profit cannot leak its direction");
  assert.equal(h.requests.length, 3);
  h.unmount();
});

test("Flow withholds the chart on an identity mismatch or failed broker read", async () => {
  const props = flowProps("account-c", "position-c");
  for (const mismatch of [{ accountId: "account-a" }, { environment: "live" }, { positionId: "position-a" }, { symbol: "EURUSD" }, { side: "sell" }]) {
    const h = harness("FlowPositionChart", { props });
    await h.reply(h.requests[0], { ...chartSnapshot(props), ...mismatch });
    assert.equal(h.find(isType("OmChart")).length, 0);
    assert.doesNotMatch(h.text(), /73\.61/);
    assert.equal(h.requests.length, 1);
    assertRead(h.requests[0], props);
    h.unmount();
  }
  const h = harness("FlowPositionChart", { props });
  await h.fail(h.requests[0]);
  assert.equal(h.find(isType("OmChart")).length, 0);
  assert.doesNotMatch(h.text(), /73\.61/);
  assert.match(h.text(), /unavailable|could not|retry|try again/i);
  h.unmount();
});

test("Flow keeps absent protection and missing P&L unknown, and only draws completed broker candles", async () => {
  const props = flowProps("account-c", "position-c");
  const h = harness("FlowPositionChart", { props });
  const evidence = chartSnapshot(props);
  const forming = { ...evidence.bars.at(-1), t: NOW, c: 3598 };
  const response = { ...evidence, stop: null, target: null, unrealizedPnl: null, bars: [...evidence.bars, forming] };
  await h.reply(h.requests[0], response);
  const chart = h.find(isType("OmChart"))[0].props;
  assert.deepEqual(Array.from(chart.levels, l => l.kind), ["entry"], "The account overview's stop and target cannot replace absent broker observations");
  assert.equal(chart.bars.length, evidence.bars.length);
  assert.equal(chart.price, evidence.bars.at(-1).c);
  assert.equal(chart.priceLive, false);
  assert.doesNotMatch(h.text(), /\$0\.00/);
  h.event("offline");
  assert.equal(h.find(isType("OmChart")).length, 0, "An offline observation clears the broker chart");
  h.find(n => n.type === "button" && text(n).includes("Retry"))[0].props.onClick(); h.render();
  assertRead(h.requests[1], props);
  await h.reply(h.requests[1], { ...response, brokerSymbol: "XAUUSD.pro", entry: 3602.75, stop: 3591.25, bars: [] });
  assert.match(h.text(), /candles unavailable/i);
  assert.match(h.text(), /XAUUSD\.pro/i);
  assert.match(h.text(), /3,?602\.75/, "The broker fill remains visible without candles");
  assert.match(h.text(), /3,?591\.25/, "The broker stop remains visible without candles");
  assert.doesNotMatch(h.text(), /3,?615/, "Missing broker targets are never populated from the overview");
  assert.equal(h.find(isType("OmChart")).length, 0);
  h.unmount();
});

test("OM Plays only offers instant tickets on fresh confirmed market reads", () => {
  const market = { ...play(), orderType: "Market" };
  for (const [r, allowed] of [[market, true], [play(), false], [{ ...market, status: "loss" }, false],
    [{ ...market, as_of: new Date(NOW - 900_000).toISOString() }, false],
    [{ ...market, signal: { ...market.signal, status: "no_trade" } }, false]]) {
    const h = harness("SignalGenerator", { recent: [r] });
    h.find(isType("PlayRow"))[0].props.onOpen(); h.render();
    const view = h.find(isType("PlayDetail"))[0].props;
    assert.equal(!!view.ticket, allowed);
    if (r.signal.status === "no_trade") {
      view.onCheck();
      assert.ok(!h.requests.some(x => x.url === "/api/om-signal-check"));
    }
    h.unmount();
  }
});

test("only confirmed, entry-checked outcomes contribute to the displayed hit rate", () => {
  const market = { ...play(), orderType: "Market", checkVersion: "entry-v1", status: "loss" };
  const idea = { ...market, id: NOW - 1000, status: "win", signal: { ...market.signal, status: "no_trade" } };
  const old = { ...market, id: NOW - 2000, status: "win", checkVersion: undefined };
  const h = harness("SignalGenerator", { recent: [market, idea, old], mode: "advanced" });
  assert.match(h.text(), /0% of scored setups reached a target first · 0 of 1 · 1 unscored/);
  assert.equal(h.find(isType("PlayRow")).length, 3);
  h.unmount();
});

test("the ticket rechecks age on confirmation even when its review was already open", async () => {
  const h = harness("ExecuteSignal", { props: { symbol: "EUR/USD", direction: "LONG", entry: 1.1, stop: 1.098, tp: 1.103,
    issuedAt: new Date(NOW).toISOString(), orderType: "Market" } });
  await h.reply(h.requests[0], { connected: true, riskPct: 1 });
  const preview = h.requests.find(r => r.url === "/api/flow/execute");
  assert.equal(JSON.parse(preview.init.body).preview, true);
  await h.reply(preview, { preview: true, lots: 0.01, accountCount: 1, accounts: [] });
  h.find(n => n.props.className === "om-btn om-ticket-go")[0].props.onClick(); h.render();
  const confirm = h.find(n => n.type === "button" && text(n).includes("Yes, place"))[0];
  h.advance(900_000);
  confirm.props.onClick(); h.render();
  assert.equal(h.requests.filter(r => r.url === "/api/flow/execute").length, 1);
  assert.match(h.text(), /fresh market read/);
  h.unmount();
});
