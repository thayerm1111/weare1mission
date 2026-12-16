const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");

const drain = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
const nodes = (tree, predicate) => Array.isArray(tree) ? tree.flatMap(item => nodes(item, predicate))
  : !tree || typeof tree !== "object" ? [] : [...(predicate(tree) ? [tree] : []), ...nodes(tree.props?.children, predicate)];
const content = tree => Array.isArray(tree) ? tree.map(content).join("") : tree == null || typeof tree === "boolean" ? ""
  : typeof tree === "object" ? content(tree.props?.children) : String(tree);
function compiledFile(relative) {
  const filename = path.resolve(__dirname, relative);
  return { filename, code: ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true }, fileName: filename,
  }).outputText };
}
const shared = { exports: {} };
const sharedFile = compiledFile("../src/lib/stream-ideas.ts");
new Function("module", "exports", sharedFile.code)(shared, shared.exports);

// Exercise the real form and validation with controlled network responses.
// These tests never publish a call or contact any brokerage service.
function harness(initial = {}) {
  let props = { live: true, ...initial };
  const slots = [], requests = [], timers = new Map();
  let cursor = 0, effects = [], dirty = false, tree, timerId = 0, uuid = 0, mounted = true, lateUpdates = 0;
  const changed = (before, after) => !before || !after || before.length !== after.length || after.some((value, index) => !Object.is(value, before[index]));
  const react = {
    useState(initialValue) { const index = cursor++; if (!slots[index]) slots[index] = { value: typeof initialValue === "function" ? initialValue() : initialValue };
      return [slots[index].value, next => { if (!mounted) { lateUpdates++; return; } const value = typeof next === "function" ? next(slots[index].value) : next;
        if (!Object.is(value, slots[index].value)) { slots[index].value = value; dirty = true; } }]; },
    useRef(value) { const index = cursor++; return slots[index] ??= { current: value }; },
    useEffect(effect, deps) { const index = cursor++, before = slots[index]; if (!before || changed(before.deps, deps)) effects.push(() => { before?.cleanup?.(); slots[index] = { deps, cleanup: effect() }; }); },
  };
  const jsx = (type, properties) => typeof type === "function" ? type(properties ?? {}) : { type, props: properties ?? {} };
  const context = vm.createContext({ Error, AbortController, Date,
    crypto: { randomUUID: () => `00000000-0000-4000-8000-${String(++uuid).padStart(12, "0")}` },
    setTimeout: (fn, ms) => { const id = ++timerId; timers.set(id, { fn, ms }); return id; }, clearTimeout: id => timers.delete(id),
    fetch: (url, init = {}) => new Promise((resolve, reject) => { requests.push({ url, init, resolve, reject }); }),
  });
  const { filename, code } = compiledFile("../src/components/stream/PersonalCallComposer.tsx");
  const mod = { exports: {} };
  vm.runInContext(`(function(require,module,exports){${code}\n})`, context, { filename })(name => {
    if (name === "react") return react;
    if (name === "react/jsx-runtime") return { jsx, jsxs: jsx };
    if (name === "lucide-react") return new Proxy({}, { get: (_, key) => `icon:${String(key)}` });
    if (name === "@/lib/stream-ideas") return shared.exports;
    if (name.endsWith(".css")) return {};
    throw new Error("Unexpected personal call dependency: " + name);
  }, mod, mod.exports);
  function render(next) {
    if (next) props = { ...props, ...next };
    let turns = 0;
    do { assert.ok(turns++ < 20, "personal call form settles"); cursor = 0; effects = []; dirty = false;
      tree = mod.exports.PersonalCallComposer(props); effects.forEach(effect => effect()); } while (dirty);
  }
  const button = label => nodes(tree, node => node.type === "button" && content(node) === label)[0];
  const input = name => nodes(tree, node => node.props?.name === name)[0];
  render();
  return { requests, render, input, button, text: () => content(tree),
    get lateUpdates() { return lateUpdates; },
    fieldset: () => nodes(tree, node => node.type === "fieldset")[0],
    click(label) { assert.ok(button(label), `button exists: ${label}`); button(label).props.onClick(); render(); },
    change(name, value) { assert.ok(input(name), `field exists: ${name}`); input(name).props.onChange({ target: { value } }); render(); },
    submit() { nodes(tree, node => node.type === "form")[0].props.onSubmit({ preventDefault() {} }); render(); },
    async reply(request, body, status = 200) { request.resolve({ ok: status >= 200 && status < 300, status, json: async () => body }); await drain(); if (mounted) render(); },
    async reject(request) { request.reject(new Error("Network unavailable")); await drain(); if (mounted) render(); },
    unmount() { mounted = false; slots.forEach(slot => slot?.cleanup?.()); },
  };
}
function fill(h, values = {}) {
  h.click("Create personal call");
  const fields = { symbol: "XAUUSD", entry: "2640.1234", stop: "2638.0001", tp1: "2644.4567", ...values };
  for (const [name, value] of Object.entries(fields)) h.change(name, value);
}

test("opening and editing a personal call never publishes, and offline drafting remains available", () => {
  const h = harness({ live: false });
  assert.equal(h.requests.length, 0);
  fill(h);
  assert.match(h.text(), /BUY XAUUSD/);
  assert.match(h.text(), /send it when the stream goes live/);
  assert.equal(h.button("Send personal call to live").props.disabled, true);
  h.submit();
  assert.equal(h.requests.length, 0);
  assert.equal(h.input("entry").props.value, "2640.1234");
  h.click("Close form"); h.click("Create personal call");
  assert.equal(h.input("entry").props.value, "2640.1234", "collapsing the form keeps the draft");
  h.unmount();
});

test("a valid buy publishes exact forex digits once and offers a clean next call after success", async () => {
  const h = harness();
  fill(h, { symbol: "EUR/USD", entry: "1.123456", stop: "1.120001", tp1: "1.127777", tp2: "1.130009", tp3: "1.135678", note: "My support retest" });
  h.submit(); h.submit();
  assert.equal(h.requests.length, 1);
  const body = JSON.parse(h.requests[0].init.body);
  assert.equal(h.requests[0].url, "/api/stream/ideas");
  assert.equal(body.source, "manual");
  assert.match(body.sourceId, /^[a-f0-9-]{36}$/);
  assert.equal(body.draft.side, "buy");
  assert.equal(body.draft.symbol, "EUR/USD");
  assert.equal(body.draft.entry, 1.123456);
  assert.equal(body.draft.stop, 1.120001);
  assert.deepEqual(body.draft.targets, [{ label: "TP1", price: 1.127777 }, { label: "TP2", price: 1.130009 }, { label: "TP3", price: 1.135678 }]);
  assert.equal(body.draft.headline, "My support retest");
  assert.ok(Number.isFinite(Date.parse(body.draft.generatedAt)));
  assert.equal(h.fieldset().props.disabled, true);
  h.change("entry", "2");
  assert.equal(h.input("entry").props.value, "1.123456", "in-flight fields cannot change");
  await h.reply(h.requests[0], { sent: true, idea: { id: "published-call" } });
  assert.match(h.text(), /Personal call sent to live/);
  assert.equal(h.fieldset().props.disabled, true);
  h.submit(); assert.equal(h.requests.length, 1);
  h.click("Create another call");
  assert.equal(h.input("symbol").props.value, "EUR/USD");
  assert.equal(h.input("entry").props.value, "");
  assert.equal(h.input("tp1").props.value, "");
  assert.equal(h.fieldset().props.disabled, false);
  h.unmount();
});

test("bad levels and missing target sequence show specific errors without making a request", () => {
  const cases = [
    [{ stop: "2642" }, /stop loss must be below entry/],
    [{ tp1: "2639" }, /each take profit must be higher/],
    [{ tp2: "2643" }, /each take profit must be higher/],
    [{ tp3: "2650" }, /Add take profit 2 before take profit 3/],
    [{ entry: "NaN" }, /positive price/],
    [{ entry: "0" }, /positive price/],
    [{ symbol: "<script>" }, /valid symbol/],
  ];
  for (const [values, error] of cases) {
    const h = harness(); fill(h, values); h.submit();
    assert.equal(h.requests.length, 0); assert.match(h.text(), error);
    h.unmount();
  }
});

test("sell calls preserve the downward target order and limit entry condition", async () => {
  const h = harness();
  fill(h, { symbol: "GBPJPY", entry: "190.123", stop: "190.523", tp1: "189.923", tp2: "189.723", orderType: "limit" });
  h.click("Sell"); h.submit();
  assert.equal(h.requests.length, 1);
  const { draft } = JSON.parse(h.requests[0].init.body);
  assert.equal(draft.side, "sell"); assert.equal(draft.orderType, "limit");
  assert.equal(draft.entryCondition, "Wait for price to reach the shared entry level.");
  assert.deepEqual(draft.targets, [{ label: "TP1", price: 189.923 }, { label: "TP2", price: 189.723 }]);
  await h.reply(h.requests[0], { sent: true, idea: { id: "sell-call" } });
  h.unmount();
});

test("an uncertain response keeps the exact submission identity and prices on retry", async () => {
  const h = harness(); fill(h); h.submit();
  const first = h.requests[0].init.body;
  await h.reject(h.requests[0]);
  assert.match(h.text(), /Could not confirm whether this call was sent/);
  assert.equal(h.input("entry").props.value, "2640.1234");
  h.submit();
  assert.equal(h.requests.length, 2);
  assert.equal(h.requests[1].init.body, first, "an uncertain retry reuses the id and generation time");
  await h.reply(h.requests[1], { sent: true, idea: { id: "recovered-call" } });
  assert.match(h.text(), /Personal call sent to live/);
  h.unmount();
});

test("server rejection keeps the draft editable and displays its actionable error", async () => {
  const h = harness(); fill(h); h.submit();
  await h.reply(h.requests[0], { error: "Start a live session before sending an idea." }, 409);
  assert.match(h.text(), /Start a live session/);
  assert.equal(h.fieldset().props.disabled, false);
  assert.equal(h.input("tp1").props.value, "2644.4567");
  h.change("tp1", "2645.25"); h.submit();
  const first = JSON.parse(h.requests[0].init.body), next = JSON.parse(h.requests[1].init.body);
  assert.notEqual(next.sourceId, first.sourceId, "edited content is a new call");
  assert.equal(next.draft.targets[0].price, 2645.25);
  h.unmount();
});

test("starting a new call after an expired submission explicitly renews identity and keeps current levels", async () => {
  const h = harness(); fill(h, { note: "My gold retest" }); h.submit();
  const first = JSON.parse(h.requests[0].init.body);
  await h.reply(h.requests[0], { error: "Generate a fresh idea or create a current personal call before sending it live." }, 400);
  assert.match(h.text(), /Check the live stream before starting a new call/);
  h.click("Start a new call");
  assert.equal(h.requests.length, 1, "starting fresh only prepares a draft");
  assert.equal(h.input("entry").props.value, "2640.1234");
  assert.equal(h.input("note").props.value, "My gold retest");
  assert.match(h.text(), /New call prepared with your current levels/);
  h.submit();
  const next = JSON.parse(h.requests[1].init.body);
  assert.notEqual(next.sourceId, first.sourceId);
  assert.equal(next.draft.entry, first.draft.entry);
  assert.equal(next.draft.stop, first.draft.stop);
  assert.deepEqual(next.draft.targets, first.draft.targets);
  assert.ok(Date.parse(next.draft.generatedAt) >= Date.parse(first.draft.generatedAt));
  h.unmount();
});

test("leaving the stream aborts publication and ignores late responses", async () => {
  const h = harness(); fill(h); h.submit();
  const request = h.requests[0];
  h.unmount(); assert.equal(request.init.signal.aborted, true);
  await h.reply(request, { sent: true, idea: { id: "late-call" } });
  assert.equal(h.lateUpdates, 0);
});
