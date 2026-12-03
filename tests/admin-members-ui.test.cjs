const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const ts = require("typescript");

const NOW = Date.parse("2026-11-29T20:00:00Z");
const DAY = 86400000;
const member = (over = {}) => ({ id: "11111111-1111-4111-8111-111111111111", full_name: "Test member", email: "member@example.org", role: "member", tier: "starter", status: "pending", is_creator: false, created_at: "2026-11-29T12:00:00Z", conectiv_username: "testmember", conectiv_id: "12345", access_expires_at: null, ...over });
const nodes = (tree, predicate) => Array.isArray(tree) ? tree.flatMap(node => nodes(node, predicate)) : !tree || typeof tree !== "object" ? [] : [...(predicate(tree) ? [tree] : []), ...nodes(tree.props?.children, predicate)];
const text = tree => Array.isArray(tree) ? tree.map(text).join("") : tree == null || typeof tree === "boolean" ? "" : typeof tree === "object" ? text(tree.props?.children) : String(tree);
const drain = async () => { for (let i = 0; i < 16; i++) await Promise.resolve(); };
const filename = path.resolve(__dirname, "../src/components/portal/AdminMembers.tsx");
const compiled = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
  fileName: filename,
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
}).outputText;

// Real admin callbacks and row rendering. Network and time are isolated; no member is changed.
function harness(initialMembers = [member()]) {
  const slots = [], requests = [], timers = new Map();
  let cursor = 0, effects = [], dirty = false, tree, members = initialMembers, refreshes = 0, timerId = 0;
  const changed = (a, b) => !a || !b || a.length !== b.length || b.some((value, i) => !Object.is(value, a[i]));
  const react = {
    useState(initial) {
      const index = cursor++;
      if (!slots[index]) slots[index] = { value: typeof initial === "function" ? initial() : initial };
      return [slots[index].value, next => {
        const value = typeof next === "function" ? next(slots[index].value) : next;
        if (!Object.is(value, slots[index].value)) { slots[index].value = value; dirty = true; }
      }];
    },
    useRef(initial) { const index = cursor++; return slots[index] ||= { current: initial }; },
    useMemo(factory, deps) { const index = cursor++; if (!slots[index] || changed(slots[index].deps, deps)) slots[index] = { deps, value: factory() }; return slots[index].value; },
    useEffect(effect, deps) {
      const index = cursor++, before = slots[index];
      if (!before || changed(before.deps, deps)) effects.push(() => { before?.cleanup?.(); slots[index] = { deps, cleanup: effect() }; });
    },
  };
  class Clock extends Date { constructor(...args) { super(...(args.length ? args : [NOW])); } static now() { return NOW; } }
  const jsx = (type, props, key) => ({ type, props: props || {}, key });
  const context = vm.createContext({
    Date: Clock, Error, TypeError, AbortController, console,
    setTimeout: (callback, ms) => { const id = ++timerId; timers.set(id, { callback, ms }); return id; },
    clearTimeout: id => timers.delete(id),
    window: { confirm: () => true, alert: () => {} },
    fetch: (url, init) => new Promise((resolve, reject) => {
      requests.push({ url, init, resolve, reject });
      init.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })), { once: true });
    }),
  });
  const mod = { exports: {} };
  vm.runInContext(`(function(require,module,exports){${compiled}\n})`, context, { filename })(name => {
    if (name === "react") return react;
    if (name === "react/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "Fragment" };
    if (name === "next/navigation") return { useRouter: () => ({ refresh: () => { refreshes++; } }) };
    if (name === "lucide-react") return new Proxy({}, { get: (_, key) => "icon:" + String(key) });
    if (name === "@/lib/access") return { TIERS: ["starter", "core", "elite"], TIER_LABELS: { starter: "Starter", core: "Core", elite: "Elite" } };
    if (name === "@/lib/adminBilling.shared") return { PACK_LABELS: {} };
    throw new Error("Unexpected admin UI dependency: " + name);
  }, mod, mod.exports);
  function expand(node) {
    if (Array.isArray(node)) return node.map(expand);
    if (!node || typeof node !== "object") return node;
    if (typeof node.type === "function" && ["Section", "PurchasesLine"].includes(node.type.name)) return expand(node.type(node.props));
    return { ...node, props: { ...node.props, children: expand(node.props.children) } };
  }
  function render(nextMembers) {
    if (nextMembers) members = nextMembers;
    let turns = 0;
    do {
      assert.ok(turns++ < 20, "Admin view settles"); cursor = 0; effects = []; dirty = false;
      tree = expand(mod.exports.AdminMembers({ members, billing: {}, nitrousAccess: {} }));
      effects.forEach(effect => effect());
    } while (dirty);
  }
  function button(id, label) {
    const card = nodes(tree, node => node.key === id)[0];
    assert.ok(card, "Member card exists");
    const matches = nodes(card, node => node.type === "button" && text(node).trim() === label);
    assert.equal(matches.length, 1, label);
    return matches[0];
  }
  render();
  return {
    render, requests, button,
    get refreshes() { return refreshes; },
    text: () => text(tree),
    alerts: () => nodes(tree, node => node.props.role === "alert").map(text),
    click(id, label) { button(id, label).props.onClick(); render(); },
    async reply(index, body, status = 200) { requests[index].resolve({ ok: status >= 200 && status < 300, status, json: async () => body }); await drain(); render(); },
    async fail(index) { requests[index].reject(new TypeError("Failed to fetch")); await drain(); render(); },
    async timeout() { const timer = [...timers.values()].find(timer => timer.ms === 20000); assert.ok(timer); timer.callback(); await drain(); render(); },
  };
}

test("approval is submitted once and only a confirmed save moves the member out of pending, even during stale refreshes", async () => {
  const first = member(), second = member({ id: "22222222-2222-4222-8222-222222222222", full_name: "Second member" });
  const h = harness([first, second]);
  const click = h.button(first.id, "Approve").props.onClick;
  click(); click(); h.button(second.id, "Approve").props.onClick(); h.render();
  assert.equal(h.requests.length, 1, "Repeated clicks cannot send duplicate or overlapping writes");
  assert.equal(h.requests[0].url, "/api/admin/update-member");
  assert.equal(h.requests[0].init.method, "POST");
  assert.deepEqual(JSON.parse(h.requests[0].init.body), { id: first.id, patch: { status: "active", access_expires_at: null } });
  assert.match(h.text(), /Pending approval \(2\)/, "No optimistic approval before the server confirms it");
  assert.equal(h.button(second.id, "Approve").props.disabled, true);
  const approved = { ...first, status: "active" };
  await h.reply(0, { ok: true, member: approved });
  assert.match(h.text(), /Pending approval \(1\)/);
  assert.equal(h.button(first.id, "Suspend").props.disabled, false);
  assert.match(h.text(), /Changes saved for Test member/);
  assert.equal(h.refreshes, 1);
  h.render([{ ...first }, { ...second }]);
  assert.equal(h.button(first.id, "Suspend").props.disabled, false, "A stale refresh cannot undo a confirmed approval");
  h.render([{ ...approved }, { ...second }]);
  h.render([{ ...approved, status: "suspended" }, { ...second }]);
  assert.equal(h.button(first.id, "Reactivate").props.disabled, false, "Later server changes remain visible after confirmation is acknowledged");
});

test("API errors, transport failures, and unchanged or missing rows keep approval pending and allow an explicit retry", async () => {
  for (const failure of ["api", "network", "missing", "unchanged"]) {
    const target = member(), h = harness([target]);
    h.click(target.id, "Approve");
    if (failure === "network") await h.fail(0);
    else if (failure === "api") await h.reply(0, { ok: false, detail: "Approval could not be saved." }, 503);
    else await h.reply(0, { ok: true, ...(failure === "unchanged" ? { member: target } : {}) });
    assert.match(h.text(), /Pending approval \(1\)/, failure);
    assert.equal(h.alerts().length, 1, failure);
    assert.equal(h.refreshes, 0, "A failed write must not masquerade as a refresh-success");
    assert.equal(h.button(target.id, "Approve").props.disabled, false, failure);
    h.click(target.id, "Approve");
    assert.equal(h.requests.length, 2);
    await h.reply(1, { ok: true, member: { ...target, status: "active" } });
    assert.equal(h.alerts().length, 0);
    assert.equal(h.button(target.id, "Suspend").props.disabled, false);
  }
});

test("a hanging approval times out without a fake success or automatic retry and releases the controls", async () => {
  const target = member(), h = harness([target]);
  h.click(target.id, "Approve");
  await h.timeout();
  assert.equal(h.requests[0].init.signal.aborted, true);
  assert.equal(h.requests.length, 1, "Mutations are never automatically retried");
  assert.match(h.alerts()[0], /couldn't confirm.*Refresh the page/);
  assert.equal(h.button(target.id, "Approve").props.disabled, false);
  assert.match(h.text(), /Pending approval \(1\)/);
  assert.equal(h.refreshes, 0);
  h.click(target.id, "Approve");
  await h.reply(1, { ok: true, member: { ...target, status: "active" } });
  assert.equal(h.button(target.id, "Suspend").props.disabled, false);
});

test("promo approval keeps its seven-day grant and subsequent extensions use the confirmed expiry", async () => {
  const target = member({ conectiv_id: " RICH " }), h = harness([target]);
  h.click(target.id, "Approve · 7d");
  const patch = JSON.parse(h.requests[0].init.body).patch;
  assert.equal(Date.parse(patch.access_expires_at), NOW + 7 * DAY);
  const approved = { ...target, status: "active", access_expires_at: patch.access_expires_at.replace("Z", "+00:00") };
  await h.reply(0, { ok: true, member: approved });
  h.click(target.id, "+14d");
  const extended = JSON.parse(h.requests[1].init.body).patch;
  assert.equal(Date.parse(extended.access_expires_at), NOW + 21 * DAY, "An in-flight refresh cannot discard already confirmed grant days");
  await h.reply(1, { ok: true, member: { ...approved, ...extended } });
  assert.equal(h.alerts().length, 0);
});
