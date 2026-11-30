import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import vm from "node:vm";
import ts from "typescript";

const require = createRequire(import.meta.url);
const source = readFileSync(new URL("../src/lib/flow/executor.ts", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;

/** Run the actual executor against a broker boundary that cannot reach any
 * network. Assertions inspect the exact submitted order and bracket repair. */
function harness(options: { quote?: number | null; rejectTarget?: boolean; minQuantity?: number } = {}) {
  const orders: Record<string, unknown>[] = [];
  const repairs: Record<string, unknown>[] = [];
  const events: Record<string, unknown>[] = [];
  let feedReads = 0;
  const pure: Record<string, unknown> = {
    "./executionQuote": require("../src/lib/flow/executionQuote.ts"),
    "@/lib/flow/instruments": require("../src/lib/flow/instruments.ts"),
    "@/lib/flow/sizing": require("../src/lib/flow/sizing.ts"),
    "@/lib/flow/nearTarget": require("../src/lib/flow/nearTarget.ts"),
    "@/lib/flow/goldRules": require("../src/lib/flow/goldRules.ts"),
  };
  const quote = options.quote === undefined ? 4000.2 : options.quote;
  const mocks: Record<string, unknown> = {
    ...pure,
    "./feedPrice": { feedPrice: async () => { feedReads++; return 4000; } },
    "./brokerEvidence": { brokerConfig: async () => ({}), columnMap: () => undefined, positionForOrder: () => "position-1" },
    "@/lib/supabase/admin": { createAdminClient: () => ({ from: (table: string) => {
      assert.equal(table, "flow_auto_events", "shared plays must not enroll automatic management");
      return { insert: async (event: Record<string, unknown>) => { events.push(event); return { error: null }; } };
    } }) },
    "@/lib/flow/tradeLog": { logTrade: async () => {} },
    "@/lib/flow/connection": {},
    "@/lib/genx2/reservation": {}, "@/lib/genx/hedge": {},
    "@/lib/flow/execTelemetry": { execContext: () => null },
    "@/lib/flow/flowBilling": {}, "@/lib/flow/workingOrders": {},
    "@/lib/flow/tradelocker": {
      listInstruments: async () => ({ ok: true, data: [{ brokerSymbol: "XAUUSD", tradableInstrumentId: "gold", routeId: "route", quantityStep: .01, minQuantity: options.minQuantity ?? .01 }] }),
      getQuote: async () => quote == null ? { ok: false, error: "quote down" } : { ok: true, data: { bid: quote - .1, ask: quote } },
      createOrder: async (_env: string, _token: string, body: Record<string, unknown>) => {
        orders.push(body);
        return options.rejectTarget ? { ok: false, error: "Take profit bracket rejected" } : { ok: true, data: { orderId: "order-1", positionId: "position-1" } };
      },
      listOrdersHistory: async () => ({ ok: true, data: [] }),
      modifyPosition: async (_env: string, _token: string, _number: string, _id: string, body: Record<string, unknown>) => { repairs.push(body); return { ok: true }; },
      withBrokerPriority: async (_priority: string, work: () => unknown) => work(),
    },
  };
  const module = { exports: {} as typeof import("../src/lib/flow/executor") };
  vm.runInNewContext(compiled, { module, exports: module.exports, require: (name: string) => {
    if (!(name in mocks)) throw new Error(`Unexpected executor dependency: ${name}`);
    return mocks[name];
  }, process, Date, Math, Map, Set, Number, String, Promise, setTimeout, clearTimeout }, { filename: "actual-stream-executor.cjs" });
  const submit = (changes: Partial<Parameters<typeof module.exports.placeStreamIdeaOrder>[0]> = {}) => module.exports.placeStreamIdeaOrder({
    userId: "test-member", ideaId: "test-idea", account: { connId: "owned-connection", env: "demo", token: "test-token-never-sent", accountId: "account-1", accNum: "1", equity: 10000, balance: 10000, currency: "USD", name: "Test" },
    symbol: "XAUUSD", side: "buy", orderType: "market", entry: 4000, stop: 3990,
    target: 4020, qty: .09, riskPct: 1, limitPrice: 4001, tag: "omlive_test_only", notAfterMs: Date.now() + 45_000,
    ...changes,
  });
  return { orders, repairs, events, submit, feedReads: () => feedReads };
}

test("actual market executor sends exact shared SL and full TP with reviewed cap and no resend", async () => {
  const fake = harness();
  const result = await fake.submit();
  assert.equal(result.ok, true);
  assert.equal(fake.orders.length, 1);
  assert.equal(fake.orders[0].stopLoss, 3990);
  assert.equal(fake.orders[0].takeProfit, 4020, "no near-target substitution");
  assert.equal(fake.orders[0].price, 4001);
  assert.equal(fake.orders[0].type, "limit");
  assert.equal(fake.orders[0].exactlyOnce, true);
  assert.equal(fake.orders[0].strategyId, "omlive_test_only");
  assert.ok(Number(fake.orders[0].qty) <= .09);
  assert.equal(fake.repairs[0].stopLoss, 3990);
  assert.equal(fake.repairs[0].takeProfit, 4020);
  assert.match(String(fake.events[0].reason), /^play:stream:/, "manual prefix prevents orphan recovery from adopting the viewer's order");
});

test("actual limit executor submits the host's entry rather than a marketable cap", async () => {
  const fake = harness({ quote: 4003 });
  const result = await fake.submit({ orderType: "limit", qty: .1, limitPrice: 4000 });
  assert.equal(result.ok, true);
  assert.equal(fake.orders[0].price, 4000);
  assert.equal(fake.orders[0].stopLoss, 3990);
  assert.equal(fake.orders[0].takeProfit, 4020);
  assert.equal(fake.orders[0].type, "limit");
});

test("a target rejection never retries without the reviewed take profit", async () => {
  const fake = harness({ rejectTarget: true });
  const result = await fake.submit();
  assert.equal(result.ok, false);
  assert.equal(fake.orders.length, 1, "do not retry with TP removed");
  assert.equal(fake.orders[0].takeProfit, 4020);
});

test("a missing broker quote never falls back to market-feed data for shared execution", async () => {
  const fake = harness({ quote: null });
  assert.equal((await fake.submit()).ok, false);
  assert.equal(fake.orders.length, 0);
  assert.equal(fake.feedReads(), 0);
});

test("a broker minimum greater than the reviewed quantity never opens a larger order", async () => {
  const fake = harness({ minQuantity: .1 });
  assert.equal((await fake.submit({ qty: .09 })).ok, false);
  assert.equal(fake.orders.length, 0);
});

test("fresh quote checks prevent market chase, an already reached limit, or a finished target", async () => {
  const chased = harness({ quote: 4002 });
  assert.equal((await chased.submit()).ok, false);
  assert.equal(chased.orders.length, 0);
  const crossed = harness({ quote: 3999 });
  assert.equal((await crossed.submit({ orderType: "limit" })).ok, false);
  assert.equal(crossed.orders.length, 0);
  const finished = harness({ quote: 4021 });
  assert.equal((await finished.submit({ orderType: "limit" })).ok, false);
  assert.equal(finished.orders.length, 0);
});

test("expired confirmations cannot reach the broker queue", async () => {
  const fake = harness();
  assert.equal((await fake.submit({ notAfterMs: Date.now() - 1 })).ok, false);
  assert.equal(fake.orders.length, 0);
});
