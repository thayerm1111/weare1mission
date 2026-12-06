import assert from "node:assert/strict";
import test from "node:test";
import { analyzeGold, normalizeGoldMacro } from "../src/lib/gold/engine";
import { GOLD_FRAME_MS, GOLD_TIMEFRAMES } from "../src/lib/gold/config";
import type { GoldAnalyzeInput, GoldBar, GoldMacro, GoldMacroFeed } from "../src/lib/gold/types";

const NOW = Date.parse("2026-12-09T09:05:00Z");
const DAY = 86_400_000;
const dollarFeed: GoldMacroFeed = { status: "observed", source: "ICE U.S. Dollar Index via Yahoo Finance",
  sourceUrl: "https://finance.yahoo.com/quote/DX-Y.NYB/", checkedAt: NOW - 1_000, error: null };
const yieldFeed: GoldMacroFeed = { status: "observed", source: "Federal Reserve/FRED DFII10",
  sourceUrl: "https://fred.stlouisfed.org/series/DFII10", checkedAt: NOW - 2_000, error: null };

function macro(overrides: Partial<GoldMacro> = {}): GoldMacro {
  return { available: true, observedAt: NOW - 500, source: "Verified reference observations",
    dollarIndex: 104.25, dollarIndexAt: NOW - 3_600_000, realYield10y: 1.8, realYieldAt: NOW - DAY,
    dollarIndexFeed: { ...dollarFeed }, realYieldFeed: { ...yieldFeed }, note: "Context only.", ...overrides };
}

test("both unavailable feeds retain their checked times, provenance and provider diagnostics", () => {
  const input = macro({ available: false, dollarIndex: null, dollarIndexAt: null, realYield10y: null, realYieldAt: null,
    dollarIndexFeed: { ...dollarFeed, status: "unavailable", error: "DXY provider returned HTTP 429." },
    realYieldFeed: { ...yieldFeed, status: "unavailable", error: "Real-yield provider timed out." } });
  const result = normalizeGoldMacro(input, NOW);
  assert.deepEqual(result, input);
  assert.notEqual(result, input);
  assert.notEqual(result.dollarIndexFeed, input.dollarIndexFeed);
  assert.notEqual(result.realYieldFeed, input.realYieldFeed);
});

test("each valid observation survives the other feed failing, and availability is recomputed", () => {
  const dollarOnly = normalizeGoldMacro(macro({ available: false, realYield10y: NaN,
    dollarIndexFeed: { ...dollarFeed, status: "cached", error: "Latest refresh timed out; retaining the original observation." } }), NOW);
  assert.equal(dollarOnly.available, true);
  assert.equal(dollarOnly.dollarIndex, 104.25);
  assert.equal(dollarOnly.dollarIndexAt, NOW - 3_600_000);
  assert.equal(dollarOnly.dollarIndexFeed?.status, "cached");
  assert.match(dollarOnly.dollarIndexFeed?.error ?? "", /original observation/);
  assert.equal(dollarOnly.realYield10y, null);
  assert.equal(dollarOnly.realYieldAt, null);
  assert.equal(dollarOnly.realYieldFeed?.status, "unavailable");

  const yieldOnly = normalizeGoldMacro(macro({ available: false, dollarIndex: 200, realYield10y: 0 }), NOW);
  assert.equal(yieldOnly.available, true);
  assert.equal(yieldOnly.dollarIndex, null);
  assert.equal(yieldOnly.dollarIndexAt, null);
  assert.equal(yieldOnly.dollarIndexFeed?.status, "unavailable");
  assert.equal(yieldOnly.realYield10y, 0, "a zero real yield is a valid observation");
  assert.equal(yieldOnly.realYieldAt, NOW - DAY);
});

test("macro ranges are strict and nonfinite, null or nonnumeric observations are rejected independently", () => {
  for (const value of [undefined, null, NaN, Infinity, -Infinity, 30, 200, 0, "104.25"] as unknown[]) {
    const result = normalizeGoldMacro(macro({ dollarIndex: value as number }), NOW);
    assert.equal(result.dollarIndex, null, `DXY ${String(value)} must be rejected`);
    assert.equal(result.realYield10y, 1.8);
    assert.equal(result.available, true);
  }
  for (const value of [undefined, null, NaN, Infinity, -Infinity, -20, 30, "1.8"] as unknown[]) {
    const result = normalizeGoldMacro(macro({ realYield10y: value as number }), NOW);
    assert.equal(result.realYield10y, null, `real yield ${String(value)} must be rejected`);
    assert.equal(result.dollarIndex, 104.25);
    assert.equal(result.available, true);
  }
  const neither = normalizeGoldMacro(macro({ dollarIndex: null, realYield10y: NaN }), NOW);
  assert.equal(neither.available, false);
  assert.equal(neither.dollarIndex, null);
  assert.equal(neither.realYield10y, null);
});

test("observation times must exist, be positive and nonfuture; aggregate check time cannot replace them", () => {
  for (const at of [undefined, null, NaN, Infinity, -1, 0, NOW + 1]) {
    const result = normalizeGoldMacro(macro({ dollarIndexAt: at, realYieldAt: at }), NOW);
    assert.equal(result.available, false, `observation timestamp ${String(at)} must be rejected`);
    assert.equal(result.dollarIndex, null);
    assert.equal(result.dollarIndexAt, null);
    assert.equal(result.realYield10y, null);
    assert.equal(result.realYieldAt, null);
    assert.equal(result.observedAt, NOW - 500, "the original valid adapter check time remains");
  }
  const current = normalizeGoldMacro(macro({ dollarIndexAt: NOW, realYieldAt: NOW }), NOW);
  assert.equal(current.available, true);
  assert.equal(current.dollarIndexAt, NOW);
  assert.equal(current.realYieldAt, NOW);
});

test("DXY expires at four days and real yield at ten days without changing their observation timestamps", () => {
  const input = macro({ dollarIndexAt: NOW - 4 * DAY + 1, realYieldAt: NOW - 10 * DAY + 1 });
  const lastValid = normalizeGoldMacro(input, NOW);
  assert.equal(lastValid.available, true);
  assert.equal(lastValid.dollarIndexAt, input.dollarIndexAt);
  assert.equal(lastValid.realYieldAt, input.realYieldAt);
  const expired = normalizeGoldMacro(input, NOW + 1);
  assert.equal(expired.available, false);
  assert.equal(expired.dollarIndex, null);
  assert.equal(expired.realYield10y, null);
  assert.equal(expired.observedAt, input.observedAt, "refreshing the analysis cannot renew provider data");
});

test("missing input and invalid aggregate check times retain the generic fallback", () => {
  const fallback = normalizeGoldMacro(undefined, NOW);
  assert.equal(fallback.available, false);
  assert.equal(fallback.observedAt, null);
  assert.match(fallback.note ?? "", /not inferred from gold candles/);
  for (const observedAt of [null, NaN, Infinity, -1, 0, NOW + 1]) {
    assert.deepEqual(normalizeGoldMacro(macro({ observedAt }), NOW), fallback);
  }
});

test("per-feed check times cannot be future or nonfinite and diagnostics remain bounded", () => {
  for (const checkedAt of [null, NaN, Infinity, -1, 0, NOW + 1]) {
    const input = macro({ dollarIndexFeed: { ...dollarFeed, checkedAt } });
    const result = normalizeGoldMacro(input, NOW);
    assert.equal(result.dollarIndexFeed?.checkedAt, null);
    assert.equal(result.dollarIndex, 104.25, "provider observation time validates the value independently");
    assert.equal(input.dollarIndexFeed?.checkedAt, checkedAt, "normalization must not mutate input");
  }
  const result = normalizeGoldMacro(macro({ note: "n".repeat(3_000), source: "s".repeat(1_000),
    dollarIndexFeed: { ...dollarFeed, source: "s".repeat(500), sourceUrl: "u".repeat(3_000), error: "e".repeat(2_000) } }), NOW);
  assert.equal(result.note?.length, 2_000);
  assert.equal(result.source?.length, 500);
  assert.equal(result.dollarIndexFeed?.source.length, 200);
  assert.equal(result.dollarIndexFeed?.sourceUrl.length, 2_048);
  assert.equal(result.dollarIndexFeed?.error?.length, 1_000);
});

function breakoutInput(): GoldAnalyzeInput {
  const frames = Object.fromEntries(GOLD_TIMEFRAMES.map(tf => {
    const count = tf === "m5" ? 500 : 80, ms = GOLD_FRAME_MS[tf], end = Math.floor(NOW / ms) * ms;
    return [tf, Array.from({ length: count }, (_, i): GoldBar => {
      const c = 2600 + Math.sin(i * Math.PI / 4) * 0.3;
      return { t: end - (count - i) * ms, o: c - 0.1, h: c + 0.8, l: c - 0.8, c };
    })];
  })) as GoldAnalyzeInput["frames"];
  const set = (at: string, values: Omit<GoldBar, "t">) => Object.assign(frames.m5.find(b => b.t === Date.parse(at))!, values);
  set("2026-12-08T12:00:00Z", { o: 2600, h: 2700, l: 2599, c: 2600 });
  set("2026-12-08T13:00:00Z", { o: 2600, h: 2601, l: 2500, c: 2600 });
  set("2026-12-09T01:00:00Z", { o: 2600, h: 2605, l: 2599, c: 2600 });
  set("2026-12-09T02:00:00Z", { o: 2600, h: 2601, l: 2595, c: 2600 });
  set("2026-12-09T08:55:00Z", { o: 2603, h: 2604.5, l: 2602, c: 2604 });
  set("2026-12-09T09:00:00Z", { o: 2604, h: 2608, l: 2603, c: 2607 });
  return { now: NOW, frames, news: { available: true, checkedAt: NOW, events: [],
    coverageStart: NOW - 3_600_000, coverageEnd: NOW + 3_600_000, source: "Synthetic test calendar" } };
}

test("valid, unavailable and rejected macro observations never change a ready strategy or its plan", () => {
  const input = breakoutInput(), baseline = analyzeGold(input);
  assert.equal(baseline.candidates[0].status, "ready", baseline.candidates[0].reasons.join("; "));
  assert.ok(baseline.candidates[0].plan, "comparison must include a real ready plan");
  for (const observation of [macro(), macro({ available: false, dollarIndex: null, realYield10y: null }),
    macro({ dollarIndexAt: NOW + 1, realYieldAt: NOW - 10 * DAY }), macro({ observedAt: NOW + 1 })]) {
    const result = analyzeGold({ ...input, macro: observation });
    assert.deepEqual(result.candidates, baseline.candidates);
    assert.equal(result.status, baseline.status);
    assert.equal(result.overallBias, baseline.overallBias);
    assert.equal(result.health.fresh, baseline.health.fresh);
    assert.deepEqual(result.health.blockers, baseline.health.blockers);
  }
});
