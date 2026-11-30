import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import vm from "node:vm";
import ts from "typescript";

const require = createRequire(import.meta.url);
const routeSource = readFileSync(new URL("../src/app/api/stream/ideas/[id]/execute/route.ts", import.meta.url), "utf8");
const compiled = ts.transpileModule(routeSource, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
const ideaId = "11111111-1111-4111-8111-111111111111";
const sessionId = "22222222-2222-4222-8222-222222222222";
const callerId = "44444444-4444-4444-8444-444444444444";
const accountKey = "owned-connection:demo:account-1";

type HarnessOptions = { anonymous?: boolean; inactive?: boolean; superseded?: boolean; ended?: boolean; expired?: boolean; revoked?: boolean };
function harness(options: HarnessOptions = {}) {
  let quotes = 0, orders = 0, brokerReads = 0;
  let receipt: Record<string, unknown> | null = null;
  const now = Date.now();
  const idea = {
    id: ideaId, session_id: sessionId, source: "plays", source_id: "33333333-3333-4333-8333-333333333333",
    symbol: "XAUUSD", side: "buy", entry: 4000, stop: 3990,
    targets: [{ label: "TP1", price: 4020 }], order_type: "market", entry_mode: "market",
    entry_condition: null, headline: "Gold", generated_at: new Date(now - 1000).toISOString(),
    published_at: new Date(now).toISOString(), expires_at: new Date(options.expired ? now - 1 : now + 600_000).toISOString(),
    revoked_at: null, execution_allowed: true,
  };
  const db = { from(table: string) {
    let latest = false;
    let inserted: Record<string, unknown> | null = null;
    let updated: Record<string, unknown> | null = null;
    const filters: Record<string, unknown> = {};
    const chain = {
      select(columns: string) { latest = columns === "id"; return chain; },
      eq(key: string, value: unknown) { filters[key] = value; return chain; },
      order() { return chain; }, limit() { return chain; },
      insert(value: Record<string, unknown>) { inserted = value; return chain; },
      update(value: Record<string, unknown>) { updated = value; return chain; },
      async single() {
        assert.equal(table, "stream_trade_executions");
        assert.equal(inserted?.user_id, callerId);
        assert.equal(inserted?.idea_id, ideaId);
        assert.match(String(inserted?.account_key), /^account:[a-f0-9]{64}$/);
        if (receipt) return { data: null, error: { code: "23505" } };
        receipt = { ...inserted, id: "55555555-5555-4555-8555-555555555555", result: null };
        return { data: { id: receipt.id }, error: null };
      },
      then(resolve: (value: { data: null; error: null }) => unknown) {
        assert.equal(table, "stream_trade_executions");
        assert.equal(filters.user_id, callerId);
        assert.equal(filters.id, receipt?.id);
        receipt = { ...receipt, ...updated };
        return Promise.resolve({ data: null, error: null }).then(resolve);
      },
      async maybeSingle() {
        if (table === "stream_trade_ideas") return { data: latest && options.superseded ? { id: "newer-idea" } : { ...idea, revoked_at: options.revoked ? new Date(now).toISOString() : null }, error: null };
        if (table === "flow_trade_prefs") { assert.equal(filters.user_id, callerId); return { data: { risk_pct: 1 }, error: null }; }
        if (table === "stream_trade_executions") {
          assert.equal(filters.user_id, callerId);
          assert.equal(filters.idea_id, ideaId);
          assert.match(String(filters.account_key), /^account:[a-f0-9]{64}$/);
          return { data: receipt, error: null };
        }
        if (table === "flow_broker_connections") {
          assert.equal(filters.user_id, callerId, "connection query scoped to signed-in member");
          assert.equal(filters.id, "owned-connection");
          return { data: { broker: "tradelocker", server: "Test Server", environment: "demo" }, error: null };
        }
        throw new Error(`Unexpected table read: ${table}`);
      },
    };
    return chain;
  } };
  const mocks: Record<string, unknown> = {
    "@/lib/supabase/server": { createClient: () => ({ auth: { getUser: async () => ({ data: { user: options.anonymous ? null : { id: callerId } }, error: null }) } }) },
    "@/lib/supabase/admin": { createAdminClient: () => db },
    "@/lib/memberAccess": { memberAccessDenied: async (_client: unknown, id: string) => { assert.equal(id, callerId); return options.inactive ? new Response("inactive", { status: 403 }) : null; } },
    "@/lib/flow/connection": { activeAccounts: async (id: string) => {
      assert.equal(id, callerId, "broker account lookup scoped to signed-in member"); brokerReads++;
      return [{ connId: "owned-connection", env: "demo", accountId: "account-1", accNum: "1", token: "fake-private-broker-token", equity: 10000, currency: "USD", name: "My account", riskPct: 1 }];
    } },
    "@/lib/flow/executor": {
      entryQuoteFor: async () => { quotes++; return 4000.2; },
      placeStreamIdeaOrder: async (ticket: Record<string, unknown>) => {
        orders++;
        assert.equal(ticket.userId, callerId);
        assert.equal(ticket.stop, 3990);
        assert.equal(ticket.target, 4020);
        assert.ok(Number(ticket.qty) <= .09);
        return { ok: true, orderId: "fake-order-only", positionId: "fake-position-only", qty: .09, note: "" };
      },
    },
    "@/lib/stream-session": { getLiveStreamSession: async () => ({ live: !options.ended, sessionId: options.ended ? null : sessionId }) },
    "@/lib/stream-ideas": require("../src/lib/stream-ideas.ts"),
    "@/app/api/stream/http": { respond: (body: unknown, status = 200) => Response.json(body, { status }), smallJson: (request: Request) => request.json() },
    "@/lib/stream-execution": require("../src/lib/stream-execution.ts"),
    "@/lib/stream-execution-submit": require("../src/lib/stream-execution-submit.ts"),
  };
  const module = { exports: {} as typeof import("../src/app/api/stream/ideas/[id]/execute/route") };
  vm.runInNewContext(compiled, { module, exports: module.exports, require: (name: string) => {
    if (!(name in mocks)) throw new Error(`Unexpected route dependency: ${name}`);
    return mocks[name];
  }, process: { env: { SUPABASE_SERVICE_ROLE_KEY: "test-secret-not-a-real-key" } }, Date, Math, Number, String, Promise, URL, Object, Response, Error }, { filename: "actual-stream-execution-route.cjs" });
  const request = (body: unknown, origin = "https://weare1mission.com") => new Request(`https://weare1mission.com/api/stream/ideas/${ideaId}/execute`, {
    method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify(body),
  }) as Parameters<typeof module.exports.POST>[0];
  return {
    preview: (patch: Record<string, unknown> = {}, origin?: string) => module.exports.POST(request({ action: "preview", accountKey, targetIndex: 0, riskPct: 1, ...patch }, origin), { params: { id: ideaId } }),
    post: (body: Record<string, unknown>) => module.exports.POST(request(body), { params: { id: ideaId } }),
    get: () => module.exports.GET(new Request(`https://weare1mission.com/api/stream/ideas/${ideaId}/execute`) as Parameters<typeof module.exports.GET>[0], { params: { id: ideaId } }),
    checks: () => ({ quotes, orders, brokerReads }),
  };
}

test("anonymous and inactive viewers cannot access execution accounts or previews", async () => {
  for (const [options, status] of [[{ anonymous: true }, 401], [{ inactive: true }, 403]] as const) {
    const fake = harness(options);
    assert.equal((await fake.get()).status, status);
    assert.equal((await fake.preview()).status, status);
    assert.deepEqual(fake.checks(), { quotes: 0, orders: 0, brokerReads: 0 });
  }
});

test("missing explicit confirmation cannot submit an otherwise valid preview", async () => {
  const fake = harness();
  const preview = await (await fake.preview()).json();
  assert.equal((await fake.post({ action: "execute", previewToken: preview.preview.token })).status, 400);
  assert.equal((await fake.post({ action: "execute", previewToken: preview.preview.token, confirm: false })).status, 400);
  assert.equal(fake.checks().orders, 0);
});

test("a preview signed for another member cannot be used by the current caller", async () => {
  const fake = harness();
  const preview = await (await fake.preview()).json();
  const intent = JSON.parse(Buffer.from(preview.preview.token.split(".")[0], "base64url").toString("utf8"));
  intent.userId = "another-member";
  const { signStreamPreview } = require("../src/lib/stream-execution.ts");
  const foreign = signStreamPreview(intent, "test-secret-not-a-real-key");
  assert.equal((await fake.post({ action: "execute", previewToken: foreign, confirm: true })).status, 409);
  assert.equal(fake.checks().orders, 0);
});

test("session end, replacement and withdrawal after preview all prevent submission", async () => {
  for (const key of ["ended", "superseded", "revoked"] as const) {
    const state: HarnessOptions = {};
    const fake = harness(state);
    const preview = await (await fake.preview()).json();
    state[key] = true;
    assert.equal((await fake.post({ action: "execute", previewToken: preview.preview.token, confirm: true })).status, 409);
    assert.equal(fake.checks().orders, 0);
  }
});

test("actual route confirmation reserves once, sends reviewed levels, and reuses its receipt", async () => {
  const fake = harness();
  const preview = await (await fake.preview()).json();
  const body = { action: "execute", previewToken: preview.preview.token, confirm: true };
  const first = await fake.post(body);
  assert.equal(first.status, 200);
  const sent = await first.json();
  assert.equal(sent.status, "placed");
  assert.equal(sent.orderId, "fake-order-only");
  const repeated = await (await fake.post(body)).json();
  assert.deepEqual(repeated, sent);
  assert.equal(fake.checks().orders, 1);
});

test("cross-site execution requests are refused before account access", async () => {
  const fake = harness();
  assert.equal((await fake.preview({}, "https://untrusted.example")).status, 403);
  assert.deepEqual(fake.checks(), { quotes: 0, orders: 0, brokerReads: 0 });
});

test("client-injected trade levels cannot replace the persisted host idea", async () => {
  const fake = harness();
  for (const field of ["symbol", "side", "entry", "stop", "tp", "lots", "userId"]) {
    assert.equal((await fake.preview({ [field]: "tampered" })).status, 400);
  }
  assert.deepEqual(fake.checks(), { quotes: 0, orders: 0, brokerReads: 0 });
});

test("a caller cannot select another member's connection or another environment", async () => {
  const fake = harness();
  for (const key of ["foreign-connection:demo:account-2", "owned-connection:live:account-1"]) {
    assert.equal((await fake.preview({ accountKey: key })).status, 409);
  }
  assert.equal(fake.checks().quotes, 0);
  assert.equal(fake.checks().orders, 0);
});

test("ended, expired and superseded ideas stop before broker account retrieval", async () => {
  for (const options of [{ ended: true }, { expired: true }, { superseded: true }]) {
    const fake = harness(options);
    assert.equal((await fake.preview()).status, 409);
    assert.deepEqual(fake.checks(), { quotes: 0, orders: 0, brokerReads: 0 });
  }
});

test("review returns only safe account details and signed consent; it never places a trade", async () => {
  const fake = harness();
  const accounts = await (await fake.get()).json();
  assert.equal(accounts.accounts[0].key, accountKey);
  assert.equal(accounts.accounts[0].masked, "••••nt-1");
  assert.doesNotMatch(JSON.stringify(accounts), /fake-private-broker-token/);
  const response = await fake.preview();
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.preview.stop, 3990);
  assert.equal(body.preview.target, 4020);
  assert.equal(body.preview.feeCredits, 0);
  assert.ok(body.preview.token);
  assert.doesNotMatch(JSON.stringify(body), /fake-private-broker-token|test-secret-not-a-real-key/);
  assert.equal(fake.checks().orders, 0);
});
