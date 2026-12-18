import { test } from "node:test";
import assert from "node:assert/strict";
import { checkPrices, checkWindow, instantPlay, trackable, type CheckPlan } from "../src/lib/plays/entryTracking";

const epoch = Date.parse("2026-12-16T14:00:00Z");
const m = 60_000;
const plan: CheckPlan = {
  status: "open", orderType: "Limit", marketClosed: false, as_of: new Date(epoch).toISOString(), interval: "15min",
  signal: { status: "setup", gate_decision: "TRADE", direction: "LONG", entry: 100, stopLoss: 95, takeProfits: [105, 110] },
};
const market = { ...plan, orderType: "Market" };
const bar = (n: number, low: number, high: number) => ({ at: epoch + n * m, low, high });

test("a limit needs an observed entry before any target, in both directions", () => {
  const first = [bar(0, 101, 110), bar(1, 99, 103)];
  assert.equal(checkPrices(plan, first, epoch + 2*m).status, "open");
  assert.deepEqual(checkPrices(plan, [...first, bar(2, 98, 106), bar(3, 100, 111)], epoch + 4*m),
    { status: "win", hitTp: 1, at: new Date(epoch + 2*m).toISOString() });
  const short = { ...plan, signal: { ...plan.signal, direction: "SHORT", stopLoss: 105, takeProfits: [95, 90] } };
  assert.equal(checkPrices(short, [bar(0, 93, 98), bar(1, 97, 101), bar(2, 97, 106)], epoch + 3*m).status, "loss");
  assert.equal(checkPrices(short, [bar(0, 97, 101), bar(1, 90, 101)], epoch + 2*m).status, "win");
});

test("same-candle ambiguity, gapped entries, missing or reversed bars cannot produce wins", () => {
  for (const rows of [[bar(0, 99, 105)], [bar(0, 88, 93)], [bar(0, 102, 101)], [bar(1, 99, 102)],
    [bar(0, 99, 101), bar(1, 93, 106)], [bar(0, 99, 102), bar(2, 99, 106)], [bar(0, NaN, 101)]]) {
    assert.equal(checkPrices(plan, rows, epoch + 3*m).status, "open");
  }
  assert.equal(checkPrices(market, [bar(0, 95, 110)], epoch + m).status, "open");
  assert.equal(checkPrices(plan, [bar(0, 95, 101)], epoch + m).status, "loss");
});

test("generation time and completed candle boundaries apply even to confirmed market setups", () => {
  const rows = [bar(0, 99, 110)];
  assert.equal(checkPrices(market, rows, epoch + m - 1).status, "open");
  assert.equal(checkPrices(market, rows, epoch + m).status, "win");
  const partial = { ...market, as_of: new Date(epoch + 1).toISOString() };
  assert.equal(checkPrices(partial, rows, epoch + m).status, "open");
  assert.equal(checkPrices({ ...partial, as_of: undefined }, rows, epoch + m).status, "open");
  assert.equal(checkWindow({ ...plan, interval: "1day" }, epoch + 20*86400000)?.end, epoch + 14*86400000);
});

test("expired, missing, resolved, unconfirmed and non-market plans cannot use instant execution", () => {
  assert.equal(instantPlay(market, epoch), true);
  assert.equal(instantPlay(market, epoch - 1), false);
  assert.equal(instantPlay(market, epoch + 15*m), false);
  assert.equal(instantPlay(plan, epoch), false);
  assert.equal(instantPlay({ ...market, status: "loss" }, epoch), false);
  for (const r of [{ ...market, marketClosed: true }, { ...market, orderType: "" }, { ...market, as_of: "invalid" },
    ...[{ status: "no_trade" }, { chased: true }, { gate_decision: "NO_TRADE" }, { direction: "NEUTRAL" },
        { takeProfits: [105, 103] }, { stopLoss: 110 }, { takeProfits: [] }, { entry: null as unknown as number }]
      .map(s => ({ ...market, signal: { ...market.signal, ...s } }))]) {
    assert.equal(trackable(r), false);
    assert.equal(instantPlay(r, epoch), false);
    assert.equal(checkPrices(r, [bar(0, 99, 112)], epoch + m).status, "open");
  }
});
