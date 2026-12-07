const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");

const drain = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
const nodes = (tree, predicate) => Array.isArray(tree) ? tree.flatMap((item) => nodes(item, predicate))
  : !tree || typeof tree !== "object" ? [] : [...(predicate(tree) ? [tree] : []), ...nodes(tree.props?.children, predicate)];
const content = (tree) => Array.isArray(tree) ? tree.map(content).join("") : tree == null || typeof tree === "boolean" ? ""
  : typeof tree === "object" ? content(tree.props?.children) : String(tree);

// Execute the actual component. Network responses and the clock are controlled;
// no real audience, account, brokerage endpoint, or generation service is called.
function harness(initial = {}) {
  let props = { source: "plays", sourceId: "1796010012345", saved: true, eligible: true, ...initial };
  const slots = [], requests = [], timers = new Map(), listeners = new Map();
  let cursor = 0, effects = [], dirty = false, tree, timerId = 0, mounted = true, lateUpdates = 0;
  const changed = (before, after) => !before || !after || before.length !== after.length || after.some((value, index) => !Object.is(value, before[index]));
  const react = {
    useState(initialValue) { const index = cursor++; if (!slots[index]) slots[index] = { value: typeof initialValue === "function" ? initialValue() : initialValue };
      return [slots[index].value, (next) => { if (!mounted) { lateUpdates++; return; } const value = typeof next === "function" ? next(slots[index].value) : next;
        if (!Object.is(value, slots[index].value)) { slots[index].value = value; dirty = true; } }]; },
    useRef(value) { const index = cursor++; return slots[index] ??= { current: value }; },
    useMemo(factory, deps) { const index = cursor++; if (!slots[index] || changed(slots[index].deps, deps)) slots[index] = { value: factory(), deps }; return slots[index].value; },
    useEffect(effect, deps) { const index = cursor++, before = slots[index]; if (!before || changed(before.deps, deps)) effects.push(() => { before?.cleanup?.(); slots[index] = { deps, cleanup: effect() }; }); },
  };
  react.useCallback = (fn, deps) => react.useMemo(() => fn, deps);
  const jsx = (type, props) => typeof type === "function" ? type(props ?? {}) : { type, props: props ?? {} };
  const context = vm.createContext({ Error, AbortController, document: { visibilityState: "visible" },
    window: { addEventListener: (name, fn) => listeners.set(name, fn), removeEventListener: (name) => listeners.delete(name) },
    setTimeout: (fn, ms) => { const id = ++timerId; timers.set(id, { fn, ms }); return id; }, clearTimeout: (id) => timers.delete(id),
    setInterval: (fn, ms) => { const id = ++timerId; timers.set(id, { fn, ms }); return id; }, clearInterval: (id) => timers.delete(id),
    fetch: (url, init = {}) => new Promise((resolve, reject) => { requests.push({ url, init, resolve, reject }); }),
  });
  const filename = path.resolve(__dirname, "../src/components/stream/SendToLiveButton.tsx");
  const compiled = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true }, fileName: filename,
  }).outputText;
  const mod = { exports: {} };
  vm.runInContext(`(function(require,module,exports){${compiled}\n})`, context, { filename })((name) => {
    if (name === "react") return react;
    if (name === "react/jsx-runtime") return { jsx, jsxs: jsx };
    if (name === "lucide-react") return new Proxy({}, { get: (_, key) => `icon:${String(key)}` });
    if (name === "@/lib/stream-ideas") return require("../src/lib/stream-ideas.ts");
    if (name.endsWith(".css")) return {};
    throw new Error("Unexpected share control dependency: " + name);
  }, mod, mod.exports);
  function render(next) { if (next) props = { ...props, ...next }; let turns = 0;
    do { assert.ok(turns++ < 20, "share control settles"); cursor = 0; effects = []; dirty = false;
      tree = mod.exports.SendToLiveButton(props); effects.forEach((effect) => effect()); } while (dirty); }
  render();
  return { requests, render, get lateUpdates() { return lateUpdates; },
    button: () => nodes(tree, (node) => node.type === "button")[0], text: () => content(tree),
    click() { nodes(tree, (node) => node.type === "button")[0]?.props.onClick(); render(); },
    async reply(request, body, status = 200) { request.resolve({ ok: status >= 200 && status < 300, status, json: async () => body }); await drain(); if (mounted) render(); },
    unmount() { mounted = false; slots.forEach((slot) => slot?.cleanup?.()); },
  };
}
const live = { canShare: true, live: true, sessionId: "active-session" };

test("an unsaved identity or non-actionable read never starts a share request", () => {
  for (const props of [{ sourceId: null }, { eligible: false }]) {
    const h = harness(props); assert.equal(h.requests.length, 0); assert.equal(h.button(), undefined); h.unmount();
  }
});

test("members cannot see an admin share control and viewing a signal never publishes", async () => {
  const h = harness();
  assert.equal(h.requests.length, 1); assert.equal(h.requests[0].url, "/api/stream/ideas?capabilities=1");
  await h.reply(h.requests[0], { canShare: false, live: true, sessionId: "active-session" });
  assert.equal(h.button(), undefined);
  assert.equal(h.requests.filter((request) => request.init.method === "POST").length, 0); h.unmount();
});

test("only an explicit click publishes the saved identity, and duplicate clicks coalesce", async () => {
  const h = harness(); await h.reply(h.requests[0], live);
  assert.equal(h.button().props.disabled, false); assert.equal(h.requests.length, 1);
  h.click(); h.click();
  const mutations = h.requests.filter((request) => request.init.method === "POST");
  assert.equal(mutations.length, 1);
  assert.equal(mutations[0].url, "/api/stream/ideas");
  assert.deepEqual(JSON.parse(mutations[0].init.body), { source: "plays", sourceId: "1796010012345" });
  await h.reply(mutations[0], { sent: true, idea: { id: "published-idea" } });
  assert.match(h.text(), /Sent to live/); assert.equal(h.button().props.disabled, true);
  h.click(); assert.equal(h.requests.filter((request) => request.init.method === "POST").length, 1); h.unmount();
});

test("offline admins and ideas awaiting persistence cannot publish", async () => {
  const offline = harness(); await offline.reply(offline.requests[0], { ...live, live: false, sessionId: null });
  assert.equal(offline.button().props.disabled, true); offline.click(); assert.equal(offline.requests.length, 1); offline.unmount();
  const saving = harness({ saved: false }); await saving.reply(saving.requests[0], live);
  assert.equal(saving.button().props.disabled, true); saving.click(); assert.equal(saving.requests.length, 1);
  saving.render({ saved: true }); assert.equal(saving.button().props.disabled, false); saving.click();
  assert.equal(saving.requests.filter((request) => request.init.method === "POST").length, 1); saving.unmount();
});

test("a rejected publication stays unsent and shows the server's useful error", async () => {
  const h = harness(); await h.reply(h.requests[0], live); h.click();
  await h.reply(h.requests[1], { error: "This signal expired. Generate a current setup." }, 409);
  assert.match(h.text(), /This signal expired/); assert.doesNotMatch(h.text(), /Sent to live/); h.unmount();
});

test("leaving a signal aborts its requests and ignores a late publication reply", async () => {
  const h = harness(); await h.reply(h.requests[0], live); h.click(); const publication = h.requests[1];
  h.unmount(); assert.equal(publication.init.signal.aborted, true);
  await h.reply(publication, { sent: true, idea: { id: "published-idea" } }); assert.equal(h.lateUpdates, 0);
});

const reference = {
  symbol: "EURUSD", side: "buy", entry: 1.123456, stop: 1.120001,
  targets: [{ label: "TP1", price: 1.127777 }, { label: "TP2", price: 1.130009 }],
  headline: "Wait for the retest", entryCondition: "Confirm the next close above support.",
  generatedAt: "2026-12-06T23:00:00.000Z",
};

test("tools without persisted IDs can deliberately share their exact displayed snapshot", async () => {
  for (const source of ["strata", "pulse", "scanner", "ghost", "xghost", "market-command", "nitrous", "gold", "genfx"]) {
    const h = harness({ source, sourceId: null, saved: false, draft: reference });
    await h.reply(h.requests[0], live);
    assert.equal(h.button().props.disabled, false, source);
    assert.equal(h.requests.length, 1, "viewing the call does not publish");
    h.click(); h.click();
    const publications = h.requests.filter(request => request.init.method === "POST");
    assert.equal(publications.length, 1, source);
    const body = JSON.parse(publications[0].init.body);
    assert.equal(body.source, source);
    assert.match(body.sourceId, /^snapshot:[a-f0-9]{16}$/);
    assert.deepEqual(body.draft, reference, "all prices and conditions stay intact");
    h.unmount();
  }
});

test("snapshot retry identity is repeatable and separate from a saved main call or another scalp", async () => {
  const sent = async draft => {
    const h = harness({ source: "genx", sourceId: "shared-main-id", draft });
    await h.reply(h.requests[0], live); h.click();
    const body = JSON.parse(h.requests[1].init.body); h.unmount(); return body.sourceId;
  };
  const first = await sent(reference);
  assert.equal(await sent({ ...reference }), first);
  assert.notEqual(first, "shared-main-id");
  assert.notEqual(await sent({ ...reference, stop: 1.1199 }), first);
});

test("incomplete snapshot levels never expose a publish action", () => {
  for (const draft of [{ ...reference, stop: 2 }, { ...reference, targets: [] }, { ...reference, entry: NaN }]) {
    const h = harness({ source: "strata", sourceId: "scenario", draft });
    assert.equal(h.requests.length, 0); assert.equal(h.button(), undefined); h.unmount();
  }
});
