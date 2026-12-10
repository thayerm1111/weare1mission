import assert from "node:assert/strict";
import test from "node:test";
import { analyzeAggressiveGold, analyzeGold, evaluateGoldNews, goldMarketOpen, goldSession } from "../src/lib/gold/engine";
import { openPaperPosition, paperSettings } from "../src/lib/gold/paper";
import { GOLD_FRAME_MS, GOLD_TIMEFRAMES } from "../src/lib/gold/config";
import type { GoldAnalyzeInput, GoldBar, GoldNewsInput, GoldTimeframe } from "../src/lib/gold/types";

const NOW = Date.parse("2026-12-09T09:05:00Z");
function news(now = NOW): GoldNewsInput {
  return { available: true, checkedAt: now, events: [], coverageStart: now - 3_600_000,
    coverageEnd: now + 3_600_000, source: "Synthetic test calendar" };
}
function bars(tf: GoldTimeframe, now = NOW, count = tf === "m5" ? 500 : 80): GoldBar[] {
  const ms = GOLD_FRAME_MS[tf], end = Math.floor(now / ms) * ms;
  return Array.from({ length: count }, (_, i) => {
    const c = 2600 + Math.sin(i * Math.PI / 4) * 0.3;
    return { t: end - (count - i) * ms, o: c - 0.1, h: c + 0.8, l: c - 0.8, c };
  });
}
function fixture(now = NOW): GoldAnalyzeInput {
  const frames = Object.fromEntries(GOLD_TIMEFRAMES.map(tf => [tf, bars(tf, now)])) as GoldAnalyzeInput["frames"];
  const set = (at: string, v: Omit<GoldBar, "t">) => { const t = Date.parse(at), i = frames.m5.findIndex(b => b.t === t); assert.ok(i >= 0); frames.m5[i] = { t, ...v }; };
  set("2026-12-08T12:00:00Z", { o: 2600, h: 2700, l: 2599, c: 2600 });
  set("2026-12-08T13:00:00Z", { o: 2600, h: 2601, l: 2500, c: 2600 });
  set("2026-12-09T01:00:00Z", { o: 2600, h: 2610, l: 2599, c: 2600 });
  set("2026-12-09T02:00:00Z", { o: 2600, h: 2601, l: 2590, c: 2600 });
  return { now, frames, news: news(now) };
}
function lastTwo(input: GoldAnalyzeInput, before: Omit<GoldBar, "t">, signal: Omit<GoldBar, "t">) {
  const a = input.frames.m5, n = a.length;
  a[n - 2] = { ...before, t: a[n - 2].t }; a[n - 1] = { ...signal, t: a[n - 1].t };
}

function hourlySweep(side: "buy" | "sell" = "buy", now = NOW): GoldAnalyzeInput {
  const input = fixture(now);
  input.frames.m5.at(-11)!.l = 2593;
  lastTwo(input, { o: 2599, h: 2600, l: 2597, c: 2598 }, { o: 2598, h: 2599, l: 2590.5, c: 2593.5 });
  if (side === "sell") for (const tf of GOLD_TIMEFRAMES) {
    input.frames[tf] = input.frames[tf].map(b => ({ t: b.t, o: 5200 - b.o, h: 5200 - b.l, l: 5200 - b.h, c: 5200 - b.c }));
  }
  return input;
}

test("Aggressive adds both rolling-hour sweep directions without altering Original or its targets", () => {
  for (const side of ["buy", "sell"] as const) {
    const input = hourlySweep(side), original = analyzeGold(input), extra = analyzeAggressiveGold(input);
    assert.equal(original.version, "om-gold-paper-v1");
    assert.equal(original.status, "waiting");
    assert.deepEqual(original.candidates.map(c => c.strategy), ["london_breakout", "liquidity_sweep", "trend_continuation"]);
    assert.deepEqual(analyzeGold(input), original);
    assert.deepEqual(extra.liquidity, original.liquidity);
    assert.equal(extra.status, "ready");
    const plan = extra.candidates[0].plan;
    assert.ok(plan);
    assert.equal(plan.mode, "paper");
    assert.equal(plan.strategy, "liquidity_sweep");
    assert.equal(plan.side, side);
    assert.equal(plan.referenceLevel, side === "buy" ? 2593 : 2607);
    assert.equal(plan.sl, side === "buy" ? 2589.96 : 2610.04);
    assert.equal(plan.rewardRisk, 2);
    assert.match(plan.targetBasis, /M5 equal/);
    assert.notEqual(extra.version, original.version);
    assert.ok(plan.id.startsWith(extra.version + ":"));
    assert.ok(openPaperPosition(plan, plan.entry, NOW, 10_000, 200, paperSettings()).position);
    assert.equal(analyzeAggressiveGold({ ...input, now: NOW + 60_000 }).candidates[0].plan?.id, plan.id);
    assert.equal(analyzeAggressiveGold({ ...input, now: plan.expiresAt }).candidates[0].plan, null);
  }
});

test("Aggressive requires contiguous history, a single sweep direction, and a clear calendar", () => {
  const afterPause = hourlySweep("buy", Date.parse("2026-12-09T23:35:00Z"));
  afterPause.frames.m5 = afterPause.frames.m5.filter(b => goldMarketOpen(b.t));
  const interrupted = analyzeAggressiveGold(afterPause);
  assert.ok(interrupted.health.fresh, "Scheduled maintenance passes feed validation");
  assert.ok(interrupted.candidates[0].rules.some(r => r.id === "liquidity" && !r.passed));
  assert.equal(interrupted.candidates[0].plan, null);

  const both = hourlySweep();
  both.frames.m5.at(-1)!.h = 2606;
  const rejected = analyzeAggressiveGold(both).candidates[0];
  assert.equal(rejected.plan, null);
  assert.ok(rejected.reasons.some(r => r.includes("ambiguous")));

  const blocked = hourlySweep();
  blocked.news.events.push({ id: "cpi", currency: "USD", title: "CPI", impact: "high", at: NOW });
  assert.equal(analyzeAggressiveGold(blocked).status, "blocked");
  assert.equal(analyzeAggressiveGold(blocked).candidates[0].plan, null);
});

test("Aggressive suppresses duplicate and opposite signals when Original qualifies", () => {
  const same = hourlySweep();
  same.frames.m5.find(b => b.t === Date.parse("2026-12-09T02:00:00Z"))!.l = 2593;
  const opposite = fixture();
  opposite.frames.m5.find(b => b.t === Date.parse("2026-12-09T01:00:00Z"))!.h = 2605;
  opposite.frames.m5.find(b => b.t === Date.parse("2026-12-09T02:00:00Z"))!.l = 2595;
  opposite.frames.m5.at(-11)!.h = 2608;
  lastTwo(opposite, { o: 2603, h: 2604.5, l: 2602, c: 2604 }, { o: 2604, h: 2609, l: 2603, c: 2607 });
  for (const input of [same, opposite]) {
    const original = analyzeGold(input).candidates.find(c => c.status === "ready");
    assert.equal(original?.plan?.side, "buy");
    const extra = analyzeAggressiveGold(input).candidates[0];
    assert.equal(extra.side, input === same ? "buy" : "sell");
    assert.deepEqual(extra.rules.filter(r => !r.passed).map(r => r.id), ["priority"]);
    assert.equal(extra.plan, null);
  }
});

function trendFixture(side: "buy" | "sell" = "buy"): GoldAnalyzeInput {
  const frames = Object.fromEntries(GOLD_TIMEFRAMES.map(tf => {
    const ms = GOLD_FRAME_MS[tf], count = tf === "m5" ? 500 : 80, end = Math.floor(NOW / ms) * ms;
    return [tf, Array.from({ length: count }, (_, i) => {
      const c = tf === "h1" || tf === "h4" ? 2600 + Math.floor(i / 8) * 6 + [0, 2, 4, 6, 4, 2, 0, 2][i % 8]
        : 2656 + Math.sin(i * Math.PI / 4) * 0.1;
      return { t: end - (count - i) * ms, o: c - 0.1, h: c + 0.8, l: c - 0.8, c };
    })];
  })) as GoldAnalyzeInput["frames"];
  const set = (at: string, value: Omit<GoldBar, "t">) => Object.assign(frames.m5.find(b => b.t === Date.parse(at))!, value);
  set("2026-12-08T12:00:00Z", { o: 2656, h: 2700, l: 2655, c: 2656 });
  set("2026-12-08T13:00:00Z", { o: 2656, h: 2657, l: 2500, c: 2656 });
  set("2026-12-09T01:00:00Z", { o: 2656, h: 2690, l: 2655, c: 2656 });
  set("2026-12-09T00:30:00Z", { o: 2656, h: 2657, l: 2620, c: 2656 });
  set("2026-12-09T08:35:00Z", { o: 2656, h: 2658, l: 2652, c: 2656 });
  set("2026-12-09T09:00:00Z", { o: 2656, h: 2661, l: 2655, c: 2660 });
  if (side === "sell") {
    for (const tf of GOLD_TIMEFRAMES) frames[tf] = frames[tf].map(b => ({ t: b.t, o: 5300 - b.o, h: 5300 - b.l, l: 5300 - b.h, c: 5300 - b.c }));
  }
  return { now: NOW, frames, news: news() };
}

test("London breakout creates symmetric, protected reference plans from complete Asia ranges", () => {
  for (const side of ["buy", "sell"] as const) {
    const input = fixture();
    input.frames.m5.find(b => b.t === Date.parse("2026-12-09T01:00:00Z"))!.h = 2605;
    input.frames.m5.find(b => b.t === Date.parse("2026-12-09T02:00:00Z"))!.l = 2595;
    lastTwo(input, side === "buy" ? { o: 2603, h: 2604.5, l: 2602, c: 2604 } : { o: 2597, h: 2598, l: 2595.5, c: 2596 },
      side === "buy" ? { o: 2604, h: 2608, l: 2603, c: 2607 } : { o: 2596, h: 2597, l: 2592, c: 2593 });
    const snap = analyzeGold(input), c = snap.candidates.find(c => c.strategy === "london_breakout")!;
    assert.equal(snap.health.blockers.length, 0, snap.health.blockers.join("; "));
    assert.equal(c.status, "ready", c.reasons.join("; "));
    assert.equal(c.side, side); assert.ok(c.plan);
    const p = c.plan!, d = side === "buy" ? 1 : -1;
    assert.ok(d * (p.entry - p.sl) > 0); assert.ok(d * (p.tp1 - p.entry) > 0);
    assert.ok(d * (p.tp2 - p.tp1) > 0); assert.ok(d * (p.tp3 - p.tp2) >= 0);
    assert.ok(p.rewardRisk >= 2); assert.equal(p.mode, "paper");
    assert.ok(side === "buy" ? p.sl < 2595 : p.sl > 2605, "London stop must protect the opposite Asian range boundary");
    assert.ok(Math.abs(Math.abs(p.tp2 - p.entry) / p.riskPerUnit - 2) < 1e-8);
    assert.equal(p.signalAt, NOW); assert.equal(p.expiresAt, NOW + GOLD_FRAME_MS.m5);
    assert.equal(analyzeGold({ ...input, now: NOW + 60_000 }).candidates[0].plan?.id, p.id);
  }
});

test("the existing gold stop ceiling permits 15 USD and rejects 15.01 without moving the structural stop", () => {
  const input = fixture();
  input.config = { stopAtrBuffer: 0.0001, minBufferUsd: 0.15 };
  input.frames.m5.find(b => b.t === Date.parse("2026-12-09T01:00:00Z"))!.h = 2605;
  const asiaLow = input.frames.m5.find(b => b.t === Date.parse("2026-12-09T02:00:00Z"))!;
  asiaLow.l = 2592.15;
  lastTwo(input, { o: 2603, h: 2604.5, l: 2602, c: 2604 }, { o: 2604, h: 2608, l: 2603, c: 2607 });
  const allowed = analyzeGold(input).candidates[0];
  assert.equal(allowed.status, "ready", allowed.reasons.join("; "));
  assert.equal(allowed.plan!.riskPerUnit, 15); assert.equal(allowed.plan!.sl, 2592);
  asiaLow.l = 2592.14;
  const blocked = analyzeGold(input).candidates[0];
  assert.equal(blocked.status, "waiting"); assert.equal(blocked.plan, null);
  assert.ok(blocked.rules.some(r => r.id === "stop" && !r.passed && r.detail.includes("15.01")));
});

test("liquidity sweeps require a reclaim and verified opposing liquidity of at least 2R", () => {
  for (const side of ["buy", "sell"] as const) {
    const input = fixture();
    lastTwo(input, side === "buy" ? { o: 2594, h: 2595, l: 2591, c: 2592 } : { o: 2606, h: 2609, l: 2605, c: 2608 },
      side === "buy" ? { o: 2592, h: 2594, l: 2588, c: 2592 } : { o: 2608, h: 2612, l: 2606, c: 2608 });
    const c = analyzeGold(input).candidates.find(c => c.strategy === "liquidity_sweep")!;
    assert.equal(c.status, "ready", c.reasons.join("; ")); assert.equal(c.side, side);
    assert.ok(c.plan!.rewardRisk >= 2); assert.match(c.plan!.targetBasis, /Asia|equal/);
    // Touching the level without going through it is insufficient.
    input.frames.m5.at(-1)![side === "buy" ? "l" : "h"] = side === "buy" ? 2590 : 2610;
    const noSweep = analyzeGold(input).candidates.find(c => c.strategy === "liquidity_sweep")!;
    assert.equal(noSweep.status, "waiting"); assert.equal(noSweep.plan, null);
  }
});

test("unknown, stale, unverified empty, malformed, and nearby high-impact calendars fail closed", () => {
  assert.equal(evaluateGoldNews({ available: false, checkedAt: null, events: [] }, NOW).status, "unavailable");
  assert.equal(evaluateGoldNews({ available: true, checkedAt: NOW, events: [] }, NOW).status, "unavailable");
  assert.equal(evaluateGoldNews({ ...news(), checkedAt: NOW - 1_800_001 }, NOW).status, "stale");
  assert.equal(evaluateGoldNews({ ...news(), checkedAt: NOW + 1 }, NOW).status, "unavailable");
  for (const at of [NOW - 900_000, NOW, NOW + 900_000]) {
    assert.equal(evaluateGoldNews({ ...news(), events: [{ id: "cpi", title: "CPI", currency: "USD", impact: "high", at }] }, NOW).status, "blocked");
  }
  assert.equal(evaluateGoldNews({ ...news(), events: [{ id: "bad", title: "Missing time", currency: "USD", impact: "high", at: NaN }] }, NOW).status, "unavailable");
  assert.equal(evaluateGoldNews(news(), NOW).status, "clear");
  const input = fixture();
  lastTwo(input, { o: 2606, h: 2609, l: 2605, c: 2608 }, { o: 2608, h: 2613, l: 2607, c: 2612 });
  input.news = { available: false, checkedAt: null, events: [] };
  const s = analyzeGold(input);
  assert.equal(s.status, "blocked"); assert.ok(s.candidates.every(c => c.status === "blocked" && c.plan === null));
});

test("closed-candle replay is invariant when future and forming bars are supplied", () => {
  const input = fixture();
  lastTwo(input, { o: 2606, h: 2609, l: 2605, c: 2608 }, { o: 2608, h: 2613, l: 2607, c: 2612 });
  const before = analyzeGold(input);
  const future = structuredClone(input);
  for (const tf of GOLD_TIMEFRAMES) {
    const next = future.frames[tf].at(-1)!.t + GOLD_FRAME_MS[tf];
    future.frames[tf].push({ t: next, o: 2600, h: 9000, l: 1000, c: 5000 },
      { t: next + GOLD_FRAME_MS[tf], o: 5000, h: 9000, l: 100, c: 200 });
  }
  assert.deepEqual(analyzeGold(future), before);
});

test("duplicates, impossible candles, incomplete ranges and stale feeds cannot produce an entry", () => {
  const base = fixture();
  lastTwo(base, { o: 2606, h: 2609, l: 2605, c: 2608 }, { o: 2608, h: 2613, l: 2607, c: 2612 });
  for (const mutate of [
    (i: GoldAnalyzeInput) => { i.frames.m5.push({ ...i.frames.m5.at(-1)! }); },
    (i: GoldAnalyzeInput) => { i.frames.h1.at(-1)!.h = 1; },
    (i: GoldAnalyzeInput) => { i.frames.h4 = i.frames.h4.slice(0, -2); },
  ]) {
    const input = structuredClone(base); mutate(input);
    const s = analyzeGold(input); assert.equal(s.status, "blocked"); assert.ok(s.candidates.every(c => c.plan === null));
  }
  const partial = structuredClone(base);
  partial.frames.m5 = partial.frames.m5.filter(b => b.t !== Date.parse("2026-12-09T03:00:00Z"));
  const range = analyzeGold(partial);
  assert.equal(range.session.asiaRangeComplete, false);
  assert.equal(range.candidates[0].status, "waiting"); assert.equal(range.candidates[0].plan, null);
  assert.ok(range.candidates[0].reasons.some(s => /84/.test(s)));
});

test("London's local entry window follows daylight saving; market closure blocks weekends", () => {
  assert.equal(goldSession(Date.parse("2026-07-08T07:30:00Z")).londonEntryWindow, true);
  assert.equal(goldSession(Date.parse("2026-12-09T07:30:00Z")).londonEntryWindow, false);
  assert.equal(goldSession(Date.parse("2026-12-09T08:30:00Z")).londonEntryWindow, true);
  assert.equal(goldSession(Date.parse("2026-07-08T09:00:00Z")).londonEntryWindow, false);
  assert.equal(goldSession(Date.parse("2026-12-12T12:00:00Z")).marketOpen, false);
  assert.equal(goldSession(Date.parse("2026-12-09T22:30:00Z")).marketOpen, false);
});

test("scheduled maintenance and weekend gaps preserve volatility readiness; missing open bars do not", () => {
  const input = fixture();
  input.frames.h1 = input.frames.h1.filter(b => goldMarketOpen(b.t));
  const morning = analyzeGold(input);
  assert.equal(morning.health.blockers.some(s => /H1.*missing an expected/.test(s)), false);
  assert.equal(morning.health.blockers.length, 0, morning.health.blockers.join("; "));
  const missing = structuredClone(input);
  const newest = missing.frames.h1.at(-1)!.t;
  missing.frames.h1 = missing.frames.h1.filter(b => b.t !== newest - 2 * GOLD_FRAME_MS.h1);
  assert.ok(analyzeGold(missing).health.blockers.some(s => /H1.*missing an expected/.test(s)));

  const monday = Date.parse("2026-12-07T09:05:00Z");
  const weekend: GoldAnalyzeInput = { now: monday, news: news(monday), frames: Object.fromEntries(GOLD_TIMEFRAMES.map(tf => [tf, bars(tf, monday, 800)
    .filter(b => tf === "h4" ? [0, 1, 2, 3].some(h => goldMarketOpen(b.t + h * 3_600_000)) : goldMarketOpen(b.t))])) as GoldAnalyzeInput["frames"] };
  assert.equal(analyzeGold(weekend).health.blockers.some(s => /missing an expected/.test(s)), false);
});

test("swings are reported only after both right-side candles close; FVG creation does not look ahead", () => {
  const input = fixture(), tf = "m5", a = input.frames[tf], n = a.length;
  a[n - 3] = { t: a[n - 3].t, o: 2600, h: 2620, l: 2599, c: 2601 };
  a[n - 2] = { t: a[n - 2].t, o: 2601, h: 2605, l: 2600, c: 2604 };
  a[n - 1] = { t: a[n - 1].t, o: 2604, h: 2606, l: 2603, c: 2605 };
  const pivotTime = a[n - 3].t;
  assert.equal(analyzeGold({ ...input, now: NOW - 1, news: news(NOW - 1) }).structures.m5.swings.some(s => s.at === pivotTime && s.kind === "high"), false);
  const confirmed = analyzeGold(input).structures.m5.swings.find(s => s.at === pivotTime && s.kind === "high");
  assert.ok(confirmed); assert.equal(confirmed.knownAt, NOW);
  const gapInput = fixture(), g = gapInput.frames.m5, end = g.length;
  g[end - 3] = { t: g[end - 3].t, o: 2600, h: 2601, l: 2599, c: 2600 };
  g[end - 2] = { t: g[end - 2].t, o: 2600, h: 2605, l: 2599.5, c: 2604 };
  g[end - 1] = { t: g[end - 1].t, o: 2604, h: 2606, l: 2603, c: 2605 };
  const gap = analyzeGold(gapInput).zones.find(z => z.kind === "fvg" && z.timeframe === "m5" && z.createdAt === NOW);
  assert.ok(gap); assert.equal(gap.side, "buy"); assert.equal(gap.low, 2601); assert.equal(gap.high, 2603);
  assert.equal(analyzeGold({ ...gapInput, now: NOW - 1, news: news(NOW - 1) }).zones.some(z => z.id === gap.id), false);
});

test("ambiguous double-sided sweeps and insufficient target room are not entries", () => {
  const input = fixture();
  lastTwo(input, { o: 2600, h: 2601, l: 2599, c: 2600 }, { o: 2600, h: 2615, l: 2585, c: 2600 });
  const ambiguous = analyzeGold(input).candidates[1];
  assert.equal(ambiguous.status, "waiting"); assert.equal(ambiguous.plan, null);
  assert.ok(ambiguous.reasons.some(s => /ambiguous/.test(s)));
  lastTwo(input, { o: 2594, h: 2595, l: 2591, c: 2592 }, { o: 2592, h: 2605, l: 2580, c: 2604 });
  const noRoom = analyzeGold(input).candidates[1];
  assert.equal(noRoom.status, "waiting"); assert.equal(noRoom.plan, null);
  assert.ok(noRoom.rules.some(r => r.id === "target_room" && !r.passed));
});

test("trend continuation explains its missing alignment and never borrows a breakout plan", () => {
  const input = fixture();
  lastTwo(input, { o: 2606, h: 2609, l: 2605, c: 2608 }, { o: 2608, h: 2613, l: 2607, c: 2612 });
  const c = analyzeGold(input).candidates[2];
  assert.equal(c.strategy, "trend_continuation"); assert.equal(c.plan, null);
  assert.ok(c.rules.some(r => r.id === "alignment" && !r.passed));
});

test("trend continuation requires aligned structure, a correctly located H1 zone and a later M5 break on both sides", () => {
  for (const side of ["buy", "sell"] as const) {
    const input = trendFixture(side), snapshot = analyzeGold(input), c = snapshot.candidates[2];
    assert.equal(c.status, "ready", c.reasons.join("; ")); assert.equal(c.side, side);
    assert.equal(c.plan!.strategy, "trend_continuation"); assert.ok(c.plan!.riskPerUnit > 0);
    assert.equal(snapshot.structures.h1.bias, side === "buy" ? "bullish" : "bearish");
    assert.equal(snapshot.structures.h4.bias, snapshot.structures.h1.bias);
    assert.ok(c.rules.find(r => r.id === "location")!.passed);
    assert.ok(c.rules.find(r => r.id === "structure_break")!.passed);
    const mirrored = structuredClone(input), last = mirrored.frames.m5.at(-1)!;
    last.c = last.o; // A zone touch by itself cannot trigger an entry.
    const waiting = analyzeGold(mirrored).candidates[2];
    assert.equal(waiting.status, "waiting"); assert.equal(waiting.plan, null);
  }
});

test("completed M5 penetration invalidates an H1 zone without waiting for that H1 feed to change", () => {
  for (const side of ["buy", "sell"] as const) {
    const input = trendFixture(side);
    assert.equal(analyzeGold(input).candidates[2].status, "ready");
    const crossed = input.frames.m5.find(b => b.t === Date.parse("2026-12-09T08:20:00Z"))!;
    if (side === "buy") crossed.l = 2600; else crossed.h = 2700;
    const c = analyzeGold(input).candidates[2];
    assert.equal(c.status, "waiting"); assert.equal(c.plan, null);
    assert.equal(c.rules.find(r => r.id === "location")!.passed, false);
  }
});
