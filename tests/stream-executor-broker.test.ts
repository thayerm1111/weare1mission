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
function harness(options: { quote?: number | null; bid?: number | null; rejectTarget?: boolean; minQuantity?: number; symbol?: string; auto?: boolean } = {}) {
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
      if (options.auto && table === "flow_managed_positions") return { insert: async () => ({ error: null }) };
      assert.equal(table, "flow_auto_events", "shared plays must not enroll automatic management");
      return { insert: async (event: Record<string, unknown>) => { events.push(event); return { error: null }; } };
    } }) },
    "@/lib/flow/tradeLog": { logTrade: async () => {} },
    "@/lib/flow/connection": {},
    "@/lib/genx2/reservation": {
      reserveGold: async () => ({ reserved: true }), releaseGold: async () => {}, markReservation: async () => {},
    }, "@/lib/genx/hedge": { goldResvKey: () => "gold" },
    "@/lib/flow/execTelemetry": { execContext: () => null },
    "@/lib/flow/flowBilling": {
      isManualSource: (s: string) => /^(play|test)/i.test(s),
      fireEligibleAccountIds: async () => ({ eligible: new Set(["account-1"]), billable: new Set() }),
    },
    "@/lib/flow/workingOrders": { workingEntrySides: async () => [], workingBlocks: () => false },
    "@/lib/flow/tradelocker": {
      listInstruments: async () => ({ ok: true, data: [{ brokerSymbol: options.symbol ?? "XAUUSD", tradableInstrumentId: "gold", routeId: "route", quantityStep: .01, minQuantity: options.minQuantity ?? .01 }] }),
      getQuote: async () => quote == null ? { ok: false, error: "quote down" } : { ok: true, data: { bid: options.bid === undefined ? quote - .1 : options.bid, ask: quote } },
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
  const follower = (changes: Partial<Parameters<typeof module.exports.placeFixedLotFollower>[0]> = {}) => module.exports.placeFixedLotFollower({
    userId: "test-member", connId: "owned-connection", env: "demo", token: "unused", accountId: "account-1", accNum: "1",
    symbol: options.symbol ?? "XAUUSD", side: "buy", qty: .10, stop: 3990, tp: 4020,
    source: "genx_follow", risk: { equity: 10000, riskPct: 1 }, ...changes,
  });
  const copy = (equity = 10000, currency = "USD") => module.exports.placeOnActiveAccounts({
    userId: "test-member", symbol: "XAUUSD", side: "buy", entry: 4000, stop: 3990, tp: 4020,
    riskPct: 1, source: "genx", structuralStop: true,
    accounts: [{ connId: "owned-connection", env: "demo", token: "unused", accountId: "account-1", accNum: "1", equity, balance: equity, currency, name: "Test" }],
  });
  return { orders, repairs, events, submit, follower, copy, feedReads: () => feedReads };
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

test("automated orders require a two-sided broker quote and never fall back to a feed", async () => {
  for (const options of [{ quote: null }, { bid: null }, { bid: 0 }, { bid: 4001 }, { bid: NaN }, { quote: Infinity }]) {
    const fake = harness({ auto: true, ...options });
    assert.equal((await fake.follower()).ok, false);
    assert.equal((await fake.copy()).placed, 0);
    assert.equal(fake.orders.length, 0);
    assert.equal(fake.feedReads(), 0);
  }
});

test("a wide spread, missing bracket, expired queue or chased signal sends nothing", async () => {
  const wide = harness({ auto: true, bid: 3998 });
  assert.equal((await wide.copy()).placed, 0);
  assert.match(String(wide.events[0].reason), /entry_spread_high/);
  assert.equal(wide.orders.length, 0);
  const fake = harness({ auto: true });
  for (const change of [{ tp: null }, { stop: null }, { tp: Infinity }, { stop: 4001 }, { maxEntry: 4000 }, { notAfterMs: Date.now() - 1 }]) {
    assert.equal((await fake.follower(change)).ok, false);
  }
  assert.equal(fake.orders.length, 0);
});

test("automated gold enforces 1.5R on the published plan and preserves managed exits at 1R or better", async () => {
  const fake = harness({ auto: true, quote: 4000 });
  assert.equal((await fake.follower({ tp: 4014.99 })).ok, false);
  assert.equal((await fake.follower({ tp: 4015 })).ok, true);
  assert.equal(fake.orders[0].price, 4000);
  assert.ok(Number(fake.orders[0].takeProfit) >= 4010);
  const sell = harness({ auto: true, quote: 4000.1, bid: 4000 });
  assert.equal((await sell.follower({ side: "sell", stop: 4010, tp: 3985.01 })).ok, false);
  assert.equal((await sell.follower({ side: "sell", stop: 4010, tp: 3980 })).ok, true);
  const order = sell.orders[0];
  assert.ok(Number(order.price) >= 3999.5 && Number(order.price) <= 4000);
  assert.ok(Number(order.price) - Number(order.takeProfit) >= 4010 - Number(order.price) - 1e-8);
});

test("a gold copy sizes at the limit, does not exceed the account budget, and disallows ambiguous resends", async () => {
  const fake = harness({ auto: true, quote: 4000 });
  const result = await fake.copy();
  assert.equal(result.placed, 1);
  const order = fake.orders[0];
  assert.equal(order.price, 4000.5);
  assert.equal(order.qty, .09);
  assert.equal(order.exactlyOnce, true);
  assert.equal(result.accounts[0].estLossAtStop, 94.50);
  assert.ok(Number(order.notAfterMs) <= Date.now() + 10_000);
  assert.ok(Number(order.qty) * 100 * (Number(order.price) - Number(order.stopLoss)) <= 100);
  assert.ok(Number(order.takeProfit) >= 4011);
});

test("a missing gold risk budget or an unaffordable minimum cannot create exposure", async () => {
  const fake = harness({ auto: true });
  assert.equal((await fake.copy(100)).placed, 0);
  assert.equal((await fake.copy(10000, "EUR")).placed, 0);
  assert.equal((await fake.follower({ risk: undefined })).ok, false);
  for (const equity of [NaN, Infinity, 0, -1, 100]) {
    assert.equal((await fake.follower({ risk: { equity, riskPct: 1 } })).ok, false);
  }
  assert.equal(fake.orders.length, 0);
  const brokerMinimum = harness({ auto: true, minQuantity: .1, quote: 4000 });
  assert.equal((await brokerMinimum.copy()).placed, 0);
  assert.equal(brokerMinimum.orders.length, 0);
});

test("a broker refusing an automated bracket never gets an unprotected retry", async () => {
  const fake = harness({ auto: true, rejectTarget: true });
  assert.equal((await fake.copy()).placed, 0);
  assert.equal(fake.orders.length, 1);
  assert.ok(fake.orders[0].takeProfit && fake.orders[0].stopLoss);
  assert.equal((await fake.follower()).ok, false);
  assert.equal(fake.orders.length, 2);
});

test("GEN FX checks the final 1.5R using each pair's precision and retains tighter caps", async () => {
  const buy = harness({ symbol: "EURUSD", quote: 1.10, bid: 1.0999 });
  const fx = { source: "genfx", risk: undefined, tag: "genfx_test", stop: 1.098, tp: 1.104, maxEntry: 1.10006 };
  assert.equal((await buy.follower({ ...fx, stop: 1.097 })).ok, false);
  assert.equal((await buy.follower(fx)).ok, true);
  assert.equal(buy.orders[0].takeProfit, fx.tp);
  assert.ok(Number(buy.orders[0].price) <= fx.maxEntry && Number(buy.orders[0].price) >= 1.10);
  const sell = harness({ symbol: "GBPJPY", quote: 198.02, bid: 198 });
  const jpy = { source: "genfx", risk: undefined, side: "sell" as const, stop: 198.2, tp: 197.6 };
  assert.equal((await sell.follower({ ...jpy, tp: 197.701 })).ok, false);
  assert.equal((await sell.follower(jpy)).ok, true);
  assert.ok(Number(sell.orders[0].price) >= 197.99 && Number(sell.orders[0].price) <= 198);
});
