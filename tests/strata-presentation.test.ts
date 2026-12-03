import test from "node:test";
import assert from "node:assert/strict";
import { strataPresentation } from "../src/lib/strata/presentation";
import { generatePossibleEntry } from "../src/lib/strata/generate";
import type { StrataState } from "../src/lib/strata/feed";
import type { Analysis, Bar, Scenario } from "../src/lib/strata/engine";

const start = Date.parse("2026-11-24T00:00:00Z");
const candles: Bar[] = Array.from({ length: 100 }, (_, index) => {
  const close = 3600 + Math.sin(index * .35) * 6 + index * .035;
  return { t: start + index * 900_000, o: close - .18, h: close + 1.1, l: close - 1.1, c: close };
});
const asOf = candles.at(-1)!.t;
const now = asOf + 900_000 + 10_000;
const setup: Scenario = {
  id: "confirmed-ready", type: "break_retest", side: "buy", stage: "ready", title: "Confirmed retest",
  level: 3600, entry: 3602, stop: 3598, targets: [3609.2, 3616], riskReward: 1.8, score: 80,
  zone: { low: 3599.5, high: 3600.5, kind: "retest", label: "Retest" }, reference: false,
  trigger: "Confirmed", invalidation: "Below 3598", startedAt: asOf,
  checks: [{ label: "Retest", done: true, detail: "Confirmed" }],
};
const analysis: Analysis = {
  regime: "uptrend", regimeLabel: "Trending up", structure: "Higher highs and lows", asOf, atr: 3.2,
  momentum: "Rising", efficiency: .5, swings: { highs: [], lows: [], hh: true, hl: true, lh: false, ll: false },
  range: { high: 3610, low: 3590, topTouches: 2, bottomTouches: 2 }, quality: 80, status: "READY",
  primary: setup, secondary: null, reasons: ["Completed retest."], warnings: [],
};
function state(overrides: Partial<StrataState> = {}): StrataState {
  return {
    analysis, candles, bars: { m5: candles, m15: candles, h1: candles, h4: candles },
    lastCandleAt: new Date(asOf).toISOString(), asOf: new Date(now).toISOString(),
    price: 3602, quoteSource: "stream", quoteReceivedAt: new Date(now - 500).toISOString(),
    quoteProviderAt: new Date(now - 500).toISOString(), marketClosed: false, dataStale: false, timeframe: "15m", ...overrides,
  };
}
function generate(snapshot: StrataState, generatedAt = now, quoteFresh = snapshot.quoteSource === "stream") {
  return generatePossibleEntry({
    analysis: snapshot.analysis, bars: snapshot.candles, price: snapshot.price, generatedAt,
    marketOpen: !snapshot.marketClosed, quoteFresh, dataStale: snapshot.dataStale,
  });
}

test("server watch output exactly preserves the existing generator without mutating its snapshot", () => {
  for (const snapshot of [state(), state({ price: 3610 }), state({ quoteSource: "delayed" }), state({ marketClosed: true })]) {
    const original = structuredClone(snapshot);
    assert.deepEqual(strataPresentation(snapshot, now).liveIdea, generate(snapshot));
    assert.deepEqual(snapshot, original);
  }
});

test("server quote bounds preserve the existing ready gate for later fresh ticks", () => {
  const snapshot = state({ quoteSource: "delayed" });
  const output = strataPresentation(snapshot, now);
  assert.notEqual(output.liveIdea.tier, "ready", "A delayed quote is never advertised as ready");
  assert.ok(output.readyQuoteWindow, "The confirmed setup can qualify when a fresh quote arrives");
  assert.equal(output.readyQuoteWindow.setupId, setup.id);
  for (const price of [3599, 3600.70, 3600.75, 3602, 3603.25, 3603.30, 3610]) {
    const inWindow: boolean = price >= output.readyQuoteWindow.min && price <= output.readyQuoteWindow.max;
    assert.equal(inWindow, generate(state({ price }), now, true).tier === "ready", String(price));
  }
});

test("closed, stale, insufficient, mismatched, or unqualified snapshots never receive ready bounds", () => {
  const unqualified = { ...analysis, status: "NO_SETUP" as const, primary: null };
  for (const snapshot of [
    state({ marketClosed: true }), state({ dataStale: true }), state({ candles: candles.slice(-20) }),
    state({ candles: candles.slice(0, -1) }), state({ analysis: unqualified }),
  ]) assert.equal(strataPresentation(snapshot, now).readyQuoteWindow, null);
  const expiredAt = asOf + 900_000 + 35 * 60_000;
  assert.equal(strataPresentation(state(), now).presentationExpiresAt, expiredAt);
  assert.equal(strataPresentation(state(), expiredAt + 1).readyQuoteWindow, null);
  assert.equal(strataPresentation(state(), expiredAt + 1).liveIdea.tier, "none");
});
