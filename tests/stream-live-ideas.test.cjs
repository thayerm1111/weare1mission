const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");

const ROOT = path.resolve(__dirname, "..");
const NOW = Date.parse("2026-11-30T04:00:00Z");
const SESSION = "18c9cf1f-11e7-4de5-936e-426870509d28";
const NEXT_SESSION = "ef1bed45-3fc3-4ec3-a6ab-417a0aff18fd";
const FIRST_ID = "8cf11613-8cc6-43bc-b31d-a826a093a519";
const SECOND_ID = "21594a80-1e94-4d13-853b-90503eb861a1";
const idea = (overrides = {}) => ({
  id: FIRST_ID, sessionId: SESSION, source: "plays", sourceId: "1796010012345", symbol: "XAU/USD", side: "buy",
  entry: 3500.1234, stop: 3495.4321, targets: [{ label: "TP1", price: 3510.2468 }, { label: "TP2", price: 3520.1234 }],
  orderType: "market", entryMode: "market", entryCondition: null, headline: "Gold first setup",
  generatedAt: new Date(NOW - 60000).toISOString(), publishedAt: new Date(NOW).toISOString(),
  expiresAt: new Date(NOW + 900000).toISOString(), revokedAt: null, executionAllowed: true, ...overrides,
});
const account = (overrides = {}) => ({ key: "owned-demo", name: "My account", masked: "••3349", environment: "demo", currency: "USD", riskPct: 0.5, ownRisk: false, ...overrides });
const preview = (overrides = {}) => ({ token: "signed-preview-token", expiresAt: new Date(NOW + 30000).toISOString(), account: account(), symbol: "XAU/USD", side: "buy", orderType: "market", entry: 3500.1234, livePrice: 3500.2, stop: 3495.4321, target: 3510.2468, targetIndex: 0, lots: 0.02, riskPct: 0.5, actualRiskPct: 0.47, estimatedLoss: 4.7, equity: 1000, limitPrice: 3500.1234, feeCredits: 0, note: "One reviewed order.", ...overrides });
const nodes = (tree, predicate) => Array.isArray(tree) ? tree.flatMap((item) => nodes(item, predicate))
  : !tree || typeof tree !== "object" ? [] : [...(predicate(tree) ? [tree] : []), ...nodes(tree.props?.children, predicate)];
const text = (tree) => Array.isArray(tree) ? tree.map(text).join("") : tree == null || typeof tree === "boolean" ? ""
  : typeof tree === "object" ? text(tree.props?.children) : String(tree);

// Render real component functions with isolated hook state per component/key.
// Only HTTP, Realtime notifications, clock, clipboard and native dialog methods
// are controlled. No database publication, account access or real order occurs.
function harness(initial = {}, stored = new Map()) {
  let props = { playbackUrl: `https://relay.example/live/${SESSION}/index.m3u8`, live: true, host: false, ...initial };
  let clock = NOW, timerId = 0, active = null, dirty = false, effects = [], tree, rendering = false, lateUpdates = 0;
  const fibers = new Map(), dialogs = new Map(), timers = new Map(), requests = [], channels = [], copies = [], listeners = new Map();
  let used = new Set(), seenDialogs = new Set();
  class Clock extends Date { constructor(...args) { super(...(args.length ? args : [clock])); } static now() { return clock; } }
  const changed = (a, b) => !a || !b || a.length !== b.length || b.some((item, index) => !Object.is(item, a[index]));
  const react = {
    useState(initialValue) { const fiber = active, index = fiber.cursor++; if (!fiber.slots[index]) fiber.slots[index] = { value: typeof initialValue === "function" ? initialValue() : initialValue };
      return [fiber.slots[index].value, (next) => { if (!fiber.mounted) { lateUpdates++; return; } const value = typeof next === "function" ? next(fiber.slots[index].value) : next;
        if (!Object.is(value, fiber.slots[index].value)) { fiber.slots[index].value = value; dirty = true; } }]; },
    useRef(value) { const index = active.cursor++; return active.slots[index] ??= { current: value }; },
    useMemo(factory, deps) { const index = active.cursor++; if (!active.slots[index] || changed(active.slots[index].deps, deps)) active.slots[index] = { value: factory(), deps }; return active.slots[index].value; },
    useEffect(effect, deps) { const fiber = active, index = fiber.cursor++, old = fiber.slots[index];
      if (!old || changed(old.deps, deps)) effects.push(() => { if (!fiber.mounted) return; old?.cleanup?.(); fiber.slots[index] = { deps, cleanup: effect() }; }); },
  };
  react.useCallback = (fn, deps) => react.useMemo(() => fn, deps);
  const schedule = (fn, ms, repeat = false) => { const id = ++timerId; timers.set(id, { fn, ms, due: clock + ms, repeat }); return id; };
  const client = {
    channel(name) { const channel = { name, removed: false, on(_type, _filter, callback) { this.notify = callback; return this; }, subscribe(callback) { this.status = callback; return this; } }; channels.push(channel); return channel; },
    async removeChannel(channel) { channel.removed = true; },
  };
  const context = vm.createContext({ Date: Clock, Intl, Math, Error, AbortController,
    AbortSignal: { timeout: () => new AbortController().signal },
    crypto: { randomUUID: () => "11111111-1111-4111-8111-111111111111" },
    document: { hidden: false, addEventListener: (type, callback) => listeners.set(type, callback), removeEventListener: (type) => listeners.delete(type) },
    window: { setTimeout: (fn, ms) => schedule(fn, ms), clearTimeout: (id) => timers.delete(id), setInterval: (fn, ms) => schedule(fn, ms, true), clearInterval: (id) => timers.delete(id) },
    sessionStorage: { getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value) },
    navigator: { clipboard: { writeText: async (value) => { copies.push(value); } } }, URL,
    fetch: (url, init = {}) => new Promise((resolve, reject) => { const request = { url, init, resolve, reject, replied: false }; requests.push(request); }),
  });
  const cache = new Map();
  function load(relative) {
    if (cache.has(relative)) return cache.get(relative);
    const filename = path.join(ROOT, relative), mod = { exports: {} };
    const code = ts.transpileModule(fs.readFileSync(filename, "utf8"), { compilerOptions: {
      target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true,
    }, fileName: filename }).outputText;
    vm.runInContext(`(function(require,module,exports){${code}\n})`, context, { filename })((name) => {
      if (name === "react") return react;
      if (name === "react/jsx-runtime") return { jsx: (type, props, key) => ({ type, props, key }), jsxs: (type, props, key) => ({ type, props, key }), Fragment: "Fragment" };
      if (name === "lucide-react") return new Proxy({}, { get: (_, key) => `icon:${String(key)}` });
      if (name === "@/lib/supabase/client") return { createClient: () => client };
      if (name === "@/lib/stream-viewers") return load("src/lib/stream-viewers.ts");
      if (name === "@/lib/stream-ideas") return load("src/lib/stream-ideas.ts");
      if (name === "@/lib/flow/display") return { pairName: String, priceFor: (_symbol, value) => String(value) };
      if (name.endsWith(".css")) return {};
      throw new Error("Unexpected popup dependency: " + name);
    }, mod, mod.exports);
    cache.set(relative, mod.exports); return mod.exports;
  }
  const component = load("src/components/stream/StreamLiveIdeas.tsx").StreamLiveIdeas;
  function walk(node, key) {
    if (Array.isArray(node)) return node.map((child, i) => walk(child, `${key}/${child?.key ?? i}`));
    if (!node || typeof node !== "object") return node;
    if (typeof node.type === "function") {
      const identity = `${key}:${node.type.name}:${node.key ?? ""}`;
      let fiber = fibers.get(identity); if (!fiber) { fiber = { slots: [], mounted: true, cursor: 0 }; fibers.set(identity, fiber); }
      used.add(identity); fiber.cursor = 0; const previous = active; active = fiber;
      const output = node.type(node.props ?? {}); active = previous; return walk(output, identity);
    }
    const result = { ...node, props: { ...node.props, children: walk(node.props?.children, `${key}/${String(node.type)}`) } };
    if (node.type === "dialog") {
      seenDialogs.add(key); let dialog = dialogs.get(key);
      if (!dialog) { dialog = { open: false, shows: 0, closes: 0, showModal() { this.open = true; this.shows++; }, close() { this.open = false; this.closes++; } }; dialogs.set(key, dialog); }
      if (node.props?.ref) node.props.ref.current = dialog;
    }
    return result;
  }
  function render(next) {
    if (next) props = { ...props, ...next }; if (rendering) return; rendering = true;
    let turns = 0;
    do { assert.ok(turns++ < 30, "popup settles"); dirty = false; effects = []; used = new Set(); seenDialogs = new Set();
      tree = walk({ type: component, props }, "root");
      for (const [key, fiber] of fibers) if (!used.has(key)) { fiber.mounted = false; fiber.slots.forEach((slot) => slot?.cleanup?.()); fibers.delete(key); }
      for (const key of dialogs.keys()) if (!seenDialogs.has(key)) dialogs.delete(key);
      const pending = effects; effects = []; pending.forEach((effect) => effect());
    } while (dirty);
    rendering = false;
  }
  async function flush() { for (let i = 0; i < 25; i++) { await Promise.resolve(); if (dirty) render(); } }
  render();
  return { requests, copies, stored, channels, render, flush,
    get lateUpdates() { return lateUpdates; },
    find: (predicate) => nodes(tree, predicate), text: () => text(tree), dialog: () => [...dialogs.values()][0],
    button(label) { return nodes(tree, (node) => node.type === "button" && (node.props["aria-label"] === label || text(node) === label))[0]; },
    click(label) { const button = this.button(label); assert.ok(button, `button exists: ${label}`); if (!button.props.disabled) button.props.onClick(); render(); },
    cancel() { const node = nodes(tree, (item) => item.type === "dialog")[0]; let prevented = false; node.props.onCancel({ preventDefault() { prevented = true; } }); render(); return prevented; },
    async reply(request, body, status = 200) { assert.ok(request && !request.replied, "one pending HTTP request"); request.replied = true; request.resolve({ ok: status >= 200 && status < 300, status, json: async () => body }); await flush(); },
    async show(value = idea(), { serverLive = true, serverSession = SESSION } = {}) { const request = requests.find((r) => r.url === "/api/stream/ideas" && !r.init.method && !r.replied); await this.reply(request, { live: serverLive, sessionId: serverSession, idea: value }); },
    notify() { channels.filter((channel) => !channel.removed).forEach((channel) => channel.notify?.()); render(); },
    async advance(ms) { const end = clock + ms; let steps = 0;
      while (true) { const next = [...timers].filter(([, timer]) => timer.due <= end).sort((a, b) => a[1].due - b[1].due)[0]; if (!next) break;
        assert.ok(steps++ < 1000, "clock settles"); const [id, timer] = next; clock = timer.due; if (timer.repeat) timer.due += timer.ms; else timers.delete(id); timer.fn(); await flush(); }
      clock = end; await flush(); },
    unmount() { for (const fiber of fibers.values()) { fiber.mounted = false; fiber.slots.forEach((slot) => slot?.cleanup?.()); } fibers.clear(); dialogs.clear(); },
  };
}

async function openTicket(h, chosen = account()) {
  h.click("Review & execute");
  await h.reply(h.requests.find((r) => r.url.endsWith("/execute") && !r.replied), { accounts: [chosen] });
}
async function reviewTicket(h, order = preview()) {
  await openTicket(h, order.account); h.click("Preview order");
  await h.reply(h.requests.find((r) => r.url.endsWith("/execute") && !r.replied), { preview: order });
}

test("a live publication opens for a guest and the host without requesting accounts or an order", async () => {
  for (const host of [false, true]) {
    const h = harness({ host }); await h.show();
    assert.equal(h.dialog().open, true); assert.match(h.text(), /Gold first setup/);
    assert.equal(h.requests.length, 1); assert.equal(Boolean(h.button("Withdraw from live")), host); h.unmount();
  }
});

test("each raw price and the complete trade can be copied without an account", async () => {
  const h = harness(); await h.show();
  h.click("Copy Reference entry: 3500.1234"); await h.flush();
  h.click("Copy Stop loss: 3495.4321"); await h.flush(); h.click("Copy all levels"); await h.flush();
  assert.equal(h.copies[0], "3500.1234"); assert.equal(h.copies[1], "3495.4321");
  assert.match(h.copies[2], /TP2: 3520\.1234/); assert.equal(h.requests.length, 1); h.unmount();
});

test("dismissal survives repeated events and page reopen, while a new idea opens once", async () => {
  const h = harness(); await h.show(); h.click("Dismiss live trade idea"); assert.equal(h.dialog().open, false);
  h.notify(); await h.show(); assert.equal(h.dialog().open, false);
  const reopen = h.find((node) => node.type === "button" && node.props.className === "stream-idea-reopen")[0]; reopen.props.onClick(); h.render();
  assert.equal(h.dialog().open, true); h.cancel(); assert.equal(h.dialog().open, false);
  h.notify(); await h.show(idea({ id: SECOND_ID, headline: "Gold second setup" })); assert.equal(h.dialog().open, true);
  h.unmount(); const restored = harness({}, h.stored); await restored.show(); assert.equal(restored.dialog().open, false); restored.unmount();
});

test("the server must confirm the live session before any new popup can open", async () => {
  const h = harness(); await h.show(idea(), { serverLive: false }); assert.equal(h.dialog().open, false);
  assert.equal(h.button("Review & execute").props.disabled, true);
  h.notify(); await h.show(); assert.equal(h.dialog().open, true); h.unmount();
});

test("old session responses are ignored and a new broadcast gets only its own card", async () => {
  const h = harness(); const old = h.requests[0];
  h.render({ playbackUrl: `https://relay.example/live/${NEXT_SESSION}/index.m3u8` });
  await h.reply(old, { live: true, sessionId: SESSION, idea: idea() }); assert.equal(h.dialog(), undefined);
  await h.show(idea({ id: SECOND_ID, sessionId: NEXT_SESSION }), { serverSession: NEXT_SESSION });
  assert.equal(h.dialog().open, true); assert.equal(h.channels[0].removed, true); h.unmount();
});

test("expired or withdrawn ideas stay copyable but cannot open or execute automatically", async () => {
  for (const changed of [{ expiresAt: new Date(NOW - 1).toISOString() }, { revokedAt: new Date(NOW).toISOString() }]) {
    const h = harness(); await h.show(idea(changed)); assert.equal(h.dialog().open, false);
    assert.equal(h.button("Review & execute").props.disabled, true); h.click("Review & execute"); assert.equal(h.requests.length, 1); h.unmount();
  }
  const h = harness(); await h.show(idea({ expiresAt: new Date(NOW + 500).toISOString() })); await h.advance(1000);
  assert.match(h.text(), /Idea expired/); assert.equal(h.button("Review & execute").props.disabled, true); h.unmount();
});

test("withdrawal is a host click and does not hide or change a viewer's existing broker order", async () => {
  const h = harness({ host: true }); await h.show(); h.click("Withdraw from live");
  const request = h.requests.find((r) => r.init.method === "POST");
  assert.deepEqual(JSON.parse(request.init.body), { action: "withdraw", id: FIRST_ID });
  await h.reply(request, { ok: true }); assert.match(h.text(), /Withdrawn by host/);
  assert.equal(h.button("Review & execute").props.disabled, true); assert.equal(h.requests.some((r) => r.url.includes("/execute")), false); h.unmount();
});

test("guests and members without connected accounts keep copyable prices and an appropriate continuation", async () => {
  const guest = harness(); await guest.show(); guest.click("Review & execute");
  await guest.reply(guest.requests.find((r) => r.url.endsWith("/execute")), { error: "Sign in to review your account." }, 401);
  assert.match(guest.text(), /shared levels are free to copy/); assert.equal(guest.button("Confirm live buy"), undefined); guest.unmount();
  const member = harness(); await member.show(); member.click("Review & execute");
  await member.reply(member.requests.find((r) => r.url.endsWith("/execute")), { accounts: [] });
  assert.match(member.text(), /Connect FLOW/); member.unmount();
});

test("a temporary account lookup failure offers a retry without placing anything", async () => {
  const h = harness(); await h.show(); h.click("Review & execute");
  await h.reply(h.requests.find((r) => r.url.endsWith("/execute")), { error: "Accounts temporarily unavailable." }, 503);
  h.click("Retry loading accounts"); await h.reply(h.requests.find((r) => r.url.endsWith("/execute") && !r.replied), { accounts: [account()] });
  assert.ok(h.button("Preview order")); assert.equal(h.requests.filter((r) => r.init.method === "POST").length, 0); h.unmount();
});

test("account review and preview never execute; only explicit final consent sends the signed token once", async () => {
  const h = harness(); await h.show(); await reviewTicket(h);
  const review = h.requests.find((r) => r.init.method === "POST");
  assert.deepEqual(JSON.parse(review.init.body), { action: "preview", accountKey: "owned-demo", targetIndex: 0, riskPct: 0.5 });
  assert.match(h.text(), /0\.47%/); assert.equal(h.requests.filter((r) => r.init.body?.includes('"execute"')).length, 0);
  h.click("Confirm demo buy"); h.click("Confirming order…");
  const executions = h.requests.filter((r) => r.init.body?.includes('"execute"'));
  assert.equal(executions.length, 1); assert.deepEqual(JSON.parse(executions[0].init.body), { action: "execute", previewToken: "signed-preview-token", confirm: true });
  await h.reply(executions[0], { ok: true, status: "placed", message: "Your demo order was placed." });
  assert.match(h.text(), /Order placed/); h.unmount();
});

test("an account's own 0.1 percent risk is preserved read-only and remains eligible for preview", async () => {
  const h = harness(); await h.show(); await openTicket(h, account({ riskPct: 0.1, ownRisk: true }));
  const risk = h.find((node) => node.type === "input" && node.props.type === "number")[0];
  assert.equal(risk.props.disabled, true); assert.equal(risk.props.value, "0.1"); assert.equal(h.button("Preview order").props.disabled, false);
  assert.match(h.text(), /Uses your FLOW account risk setting/); h.unmount();
});

test("preview expiry or host revocation disables final consent without sending an order", async () => {
  const expiry = harness(); await expiry.show(); await reviewTicket(expiry, preview({ expiresAt: new Date(NOW + 500).toISOString() }));
  await expiry.advance(1000); assert.equal(expiry.button("Preview expired").props.disabled, true);
  assert.equal(expiry.requests.some((r) => r.init.body?.includes('"execute"')), false); expiry.unmount();
  const revoked = harness(); await revoked.show(); await reviewTicket(revoked); revoked.notify(); await revoked.show(idea({ revokedAt: new Date(NOW).toISOString() }));
  assert.equal(revoked.button("Confirm demo buy").props.disabled, true); revoked.click("Confirm demo buy");
  assert.equal(revoked.requests.some((r) => r.init.body?.includes('"execute"')), false); revoked.unmount();
});

test("a new alert cannot replace an in-flight order or its unread result", async () => {
  const h = harness(); await h.show(); await reviewTicket(h); h.click("Confirm demo buy");
  const execution = h.requests.find((r) => r.init.body?.includes('"execute"'));
  h.notify(); await h.show(idea({ id: SECOND_ID, headline: "Gold second setup" }));
  assert.match(h.text(), /Gold first setup/); assert.doesNotMatch(h.text(), /Gold second setup/);
  assert.equal(h.button("Dismiss live trade idea").props.disabled, true); assert.equal(h.cancel(), true); assert.equal(h.dialog().open, true);
  await h.reply(execution, { ok: true, status: "placed", message: "Your first idea order was placed." });
  assert.match(h.text(), /Your first idea order was placed/); assert.match(h.text(), /new idea is waiting/);
  h.click("Dismiss live trade idea"); await h.show(idea({ id: SECOND_ID, headline: "Gold second setup" }));
  assert.match(h.text(), /Gold second setup/); assert.equal(h.dialog().open, true); assert.equal(h.lateUpdates, 0); h.unmount();
});

test("ending the broadcast during confirmation preserves the order result until acknowledged", async () => {
  const h = harness(); await h.show(); await reviewTicket(h); h.click("Confirm demo buy");
  const execution = h.requests.find((r) => r.init.body?.includes('"execute"'));
  h.render({ live: false, playbackUrl: undefined }); assert.equal(h.dialog().open, true);
  await h.reply(execution, { ok: true, status: "pending", message: "Check FLOW for the order status." });
  assert.match(h.text(), /Order confirmation pending/); assert.equal(h.lateUpdates, 0);
  h.click("Dismiss live trade idea"); assert.equal(h.dialog(), undefined); h.unmount();
});

test("a late account response after a replacement idea cannot modify the new ticket", async () => {
  const h = harness(); await h.show(); h.click("Review & execute"); const old = h.requests.find((r) => r.url.endsWith("/execute"));
  h.notify(); await h.show(idea({ id: SECOND_ID, headline: "Gold second setup" }));
  await h.reply(old, { error: "Old account session" }, 401);
  assert.equal(h.lateUpdates, 0); assert.ok(h.button("Review & execute")); assert.doesNotMatch(h.text(), /Old account session/); h.unmount();
});
