import { GOLD_FRAME_MS, GOLD_TIMEFRAMES, goldConfig } from "./config";
import type {
  GoldAnalyzeInput, GoldBar, GoldBias, GoldCandidate, GoldConfig, GoldLiquidityLevel, GoldMacro, GoldMacroFeed,
  GoldNewsInput, GoldNewsState, GoldPlan, GoldRule, GoldSession, GoldSide, GoldSnapshot,
  GoldStrategy, GoldStructure, GoldStructureEvent, GoldSwing, GoldTimeframe, GoldZone,
} from "./types";

const londonClock = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const nyClock = new Intl.DateTimeFormat("en-GB", { timeZone: "America/New_York", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const DAY = 86_400_000;
const sessionHourCache = new Map<number, boolean>();
const round = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const outward = (n: number, side: GoldSide) => side === "buy" ? Math.floor(n * 100 + 1e-8) / 100 : Math.ceil(n * 100 - 1e-8) / 100;
const direction = (side: GoldSide) => side === "buy" ? 1 : -1;
const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
const rule = (id: string, label: string, passed: boolean, detail: string): GoldRule => ({ id, label, passed, detail });
const dateStart = (now: number) => Math.floor(now / DAY) * DAY;

/** Macro observations are display context only. Their validity never becomes an entry rule. */
export function normalizeGoldMacro(input: GoldMacro | undefined, now: number): GoldMacro {
  const validTime = (at: unknown): at is number => finite(at) && at > 0 && at <= now;
  const fallback: GoldMacro = { available: false, observedAt: null,
    note: "Verified macro observations have not been provided. They are not inferred from gold candles." };
  // observedAt is the legacy aggregate fetch/check time, not a substitute for either observation's time.
  if (!finite(now) || !input || !validTime(input.observedAt)) return fallback;
  const dollarValid = finite(input.dollarIndex) && input.dollarIndex > 30 && input.dollarIndex < 200
    && validTime(input.dollarIndexAt) && now - input.dollarIndexAt < 4 * DAY;
  const yieldValid = finite(input.realYield10y) && input.realYield10y > -20 && input.realYield10y < 30
    && validTime(input.realYieldAt) && now - input.realYieldAt < 10 * DAY;
  const text = (value: unknown, max: number): string | undefined => typeof value === "string" ? value.slice(0, max) : undefined;
  const feed = (value: GoldMacroFeed | undefined, observationValid: boolean): GoldMacroFeed | undefined => {
    if (!value || !["observed", "cached", "unavailable"].includes(value.status)) return undefined;
    return { status: observationValid ? value.status : "unavailable",
      source: text(value.source, 200) ?? "", sourceUrl: text(value.sourceUrl, 2_048) ?? "",
      checkedAt: validTime(value.checkedAt) ? value.checkedAt : null,
      ...(value.error !== undefined ? { error: value.error === null ? null : text(value.error, 1_000) ?? null } : {}) };
  };
  const dollarIndexFeed = feed(input.dollarIndexFeed, dollarValid), realYieldFeed = feed(input.realYieldFeed, yieldValid);
  return { available: dollarValid || yieldValid, observedAt: input.observedAt,
    dollarIndex: dollarValid ? input.dollarIndex : null, dollarIndexAt: dollarValid ? input.dollarIndexAt : null,
    realYield10y: yieldValid ? input.realYield10y : null, realYieldAt: yieldValid ? input.realYieldAt : null,
    ...(typeof input.source === "string" ? { source: text(input.source, 500) } : {}),
    ...(typeof input.note === "string" ? { note: text(input.note, 2_000) } : {}),
    ...(dollarIndexFeed ? { dollarIndexFeed } : {}), ...(realYieldFeed ? { realYieldFeed } : {}) };
}

function clockParts(format: Intl.DateTimeFormat, now: number): Record<string, string> {
  return Object.fromEntries(format.formatToParts(now).filter(p => p.type !== "literal").map(p => [p.type, p.value]));
}

/** Indicative spot-gold hours; final broker trading availability is deliberately outside this paper engine. */
export function goldMarketOpen(now: number): boolean {
  const hourKey = Math.floor(now / 3_600_000);
  const cached = sessionHourCache.get(hourKey);
  if (cached !== undefined) return cached;
  const p = clockParts(nyClock, now), hour = Number(p.hour);
  const open = p.weekday === "Sat" ? false : p.weekday === "Sun" ? hour >= 18
    : p.weekday === "Fri" ? hour < 17 : hour < 17 || hour >= 18;
  if (sessionHourCache.size > 20_000) sessionHourCache.clear();
  sessionHourCache.set(hourKey, open);
  return open;
}

function barExpectedOpen(start: number, duration: number): boolean {
  // H4 candles can contain both the daily pause and open hours. They are still required.
  for (let t = start; t < start + duration; t += Math.min(duration, 3_600_000)) {
    if (goldMarketOpen(t)) return true;
  }
  return false;
}

function missingOpenBar(previous: number, current: number, duration: number): boolean {
  for (let t = previous + duration; t < current; t += duration) {
    if (barExpectedOpen(t, duration)) return true;
  }
  return false;
}

export function goldSession(now: number, asiaRangeComplete = false): GoldSession {
  const l = clockParts(londonClock, now), n = clockParts(nyClock, now);
  const londonHour = Number(l.hour), nyHour = Number(n.hour);
  const marketOpen = goldMarketOpen(now), utcHour = new Date(now).getUTCHours();
  const active: string[] = [];
  if (marketOpen && utcHour >= 0 && utcHour < 7) active.push("Asia range");
  if (marketOpen && londonHour >= 8 && londonHour < 17) active.push("London");
  if (marketOpen && nyHour >= 8 && nyHour < 17) active.push("New York");
  return { marketOpen, londonEntryWindow: marketOpen && londonHour >= 8 && londonHour < 10,
    asiaRangeComplete, londonLocalTime: `${l.hour}:${l.minute}`, newYorkLocalTime: `${n.hour}:${n.minute}`,
    utcDate: new Date(now).toISOString().slice(0, 10), active,
    explanation: "Asia range: 00:00–07:00 UTC. London entries: 08:00–10:00 Europe/London, adjusted for daylight saving. Indicative gold hours: Sunday 18:00 to Friday 17:00 America/New_York, with a daily 17:00–18:00 pause. Broker hours can differ." };
}

type Frame = { bars: GoldBar[]; issues: string[]; fresh: boolean; atr: number | null };
function normalizeFrame(input: GoldBar[], tf: GoldTimeframe, now: number, cfg: GoldConfig): Frame {
  const ms = GOLD_FRAME_MS[tf], issues: string[] = [];
  const eligible: GoldBar[] = [];
  for (const b of Array.isArray(input) ? input : []) {
    if (!b || !finite(b.t)) { issues.push(`${tf.toUpperCase()}: a candle has an invalid timestamp.`); continue; }
    // A provider may return its forming candle or a replay may supply later bars. Neither can influence this decision.
    if (b.t + ms > now) continue;
    if (![b.o, b.h, b.l, b.c].every(finite) || b.t < 0 || !Number.isInteger(b.t) || b.t % ms !== 0
      || b.l <= 0 || b.h < Math.max(b.o, b.c, b.l) || b.l > Math.min(b.o, b.c, b.h)) {
      issues.push(`${tf.toUpperCase()}: an invalid completed candle was rejected.`); continue;
    }
    eligible.push({ t: b.t, o: b.o, h: b.h, l: b.l, c: b.c });
  }
  eligible.sort((a, b) => a.t - b.t);
  const counts = new Map<number, number>();
  for (const b of eligible) counts.set(b.t, (counts.get(b.t) ?? 0) + 1);
  if ([...counts.values()].some(n => n > 1)) issues.push(`${tf.toUpperCase()}: duplicate completed timestamps were rejected.`);
  const bars = eligible.filter(b => counts.get(b.t) === 1);
  if (bars.length < cfg.minBars[tf]) issues.push(`${tf.toUpperCase()}: at least ${cfg.minBars[tf]} completed candles are required.`);
  const last = bars.at(-1);
  const fresh = !!last && now >= last.t + ms && now - last.t - ms <= cfg.staleAfterMs[tf];
  if (!fresh) issues.push(`${tf.toUpperCase()}: completed market candles are stale or unavailable.`);
  const recent = bars.slice(-(cfg.atrPeriod + 1));
  if (recent.some((b, i) => i > 0 && missingOpenBar(recent[i - 1].t, b.t, ms))) issues.push(`${tf.toUpperCase()}: recent candles are missing an expected open-market bar; volatility is not ready.`);
  const value = atr(bars, cfg.atrPeriod);
  if (value === null || value <= 0) issues.push(`${tf.toUpperCase()}: positive volatility is not available.`);
  return { bars, issues: [...new Set(issues)], fresh, atr: value };
}

function atr(bars: GoldBar[], period: number): number | null {
  if (bars.length < period + 1) return null;
  let total = 0;
  for (let i = bars.length - period; i < bars.length; i++) {
    const b = bars[i], prior = bars[i - 1];
    total += Math.max(b.h - b.l, Math.abs(b.h - prior.c), Math.abs(b.l - prior.c));
  }
  const result = total / period;
  return finite(result) && result > 0 ? result : null;
}

function swingBias(swings: GoldSwing[], tolerance = 0): GoldBias {
  const highs = swings.filter(s => s.kind === "high").slice(-2), lows = swings.filter(s => s.kind === "low").slice(-2);
  if (highs.length < 2 || lows.length < 2) return "unknown";
  if (highs[1].price > highs[0].price + tolerance && lows[1].price > lows[0].price + tolerance) return "bullish";
  if (highs[1].price < highs[0].price - tolerance && lows[1].price < lows[0].price - tolerance) return "bearish";
  return "range";
}

function structure(frame: Frame, tf: GoldTimeframe, cfg: GoldConfig): GoldStructure {
  const bars = frame.bars, ms = GOLD_FRAME_MS[tf], swings: GoldSwing[] = [];
  const latestByKind: Partial<Record<GoldSwing["kind"], GoldSwing>> = {};
  for (let i = cfg.swingLeft; i < bars.length - cfg.swingRight; i++) {
    const b = bars[i], around = bars.slice(i - cfg.swingLeft, i + cfg.swingRight + 1);
    if (around.some((a, j) => j > 0 && a.t !== around[j - 1].t + ms)) continue;
    for (const kind of ["high", "low"] as const) {
      const price = kind === "high" ? b.h : b.l;
      const extreme = around.every(a => a.t === b.t || (kind === "high" ? a.h < price : a.l > price));
      if (!extreme) continue;
      const prior = latestByKind[kind];
      const label: GoldSwing["label"] = !prior ? kind === "high" ? "H" : "L"
        : Math.abs(price - prior.price) <= 0.01 ? kind === "high" ? "EQH" : "EQL"
        : kind === "high" ? price > prior.price ? "HH" : "LH" : price > prior.price ? "HL" : "LL";
      const swing: GoldSwing = { kind, label, price: round(price), at: b.t, knownAt: bars[i + cfg.swingRight].t + ms };
      swings.push(swing);
      latestByKind[kind] = swing;
    }
  }
  const events: GoldStructureEvent[] = [], broken = new Set<string>();
  // knownAt is ordered by the confirmation candle. Advance through it once, retaining
  // only the same last two confirmed highs/lows that swingBias() previously filtered
  // from the full history on every bar. This bounded, call-local memo cannot leak
  // future pivots, persist revised provider bars, or change the resulting structure.
  let knownIndex = 0;
  let earlierHigh: GoldSwing | undefined, latestHigh: GoldSwing | undefined;
  let earlierLow: GoldSwing | undefined, latestLow: GoldSwing | undefined;
  for (let i = 1; i < bars.length; i++) {
    const b = bars[i], prev = bars[i - 1];
    if (b.t - prev.t !== ms) continue;
    while (knownIndex < swings.length && swings[knownIndex].knownAt <= b.t) {
      const known = swings[knownIndex++];
      if (known.kind === "high") { earlierHigh = latestHigh; latestHigh = known; }
      else { earlierLow = latestLow; latestLow = known; }
    }
    const priorBias: GoldBias = !earlierHigh || !latestHigh || !earlierLow || !latestLow ? "unknown"
      : latestHigh.price > earlierHigh.price && latestLow.price > earlierLow.price ? "bullish"
      : latestHigh.price < earlierHigh.price && latestLow.price < earlierLow.price ? "bearish" : "range";
    for (const side of ["buy", "sell"] as const) {
      const p = side === "buy" ? latestHigh : latestLow;
      if (!p) continue;
      const key = `${side}:${p.at}`, d = direction(side);
      if (broken.has(key) || d * (prev.c - p.price) > 0 || d * (b.c - p.price) <= 0) continue;
      broken.add(key);
      events.push({ kind: (side === "buy" && priorBias === "bearish") || (side === "sell" && priorBias === "bullish") ? "CHoCH" : "BOS",
        side, level: p.price, at: b.t + ms, pivotAt: p.at });
    }
  }
  const highs = swings.filter(s => s.kind === "high").slice(-2), lows = swings.filter(s => s.kind === "low").slice(-2);
  const rangeHigh = highs.length ? Math.max(...highs.map(s => s.price)) : null;
  const rangeLow = lows.length ? Math.min(...lows.map(s => s.price)) : null;
  const equilibrium = rangeHigh !== null && rangeLow !== null && rangeHigh > rangeLow ? round((rangeHigh + rangeLow) / 2) : null;
  const bias = swingBias(swings);
  const summary = bias === "bullish" ? "Confirmed higher highs and higher lows."
    : bias === "bearish" ? "Confirmed lower highs and lower lows."
    : bias === "range" ? "Confirmed swings do not form one directional sequence." : "Waiting for two confirmed highs and lows.";
  return { timeframe: tf, bias, atr: frame.atr === null ? null : round(frame.atr), bars: bars.length,
    lastClosedAt: bars.at(-1) ? bars.at(-1)!.t + ms : null, fresh: frame.fresh,
    swings: swings.slice(-24), events: events.slice(-8), rangeHigh, rangeLow, equilibrium, summary };
}

function zonesFor(frame: Frame, tf: GoldTimeframe, s: GoldStructure, cfg: GoldConfig): GoldZone[] {
  const bars = frame.bars, ms = GOLD_FRAME_MS[tf], zones: GoldZone[] = [];
  const append = (z: GoldZone, from: number) => {
    const after = bars.slice(from);
    const invalid = after.some(b => z.side === "buy" ? b.l <= z.low : b.h >= z.high);
    if (invalid) return;
    const touched = after.some(b => z.side === "buy" ? b.l <= z.high : b.h >= z.low);
    zones.push({ ...z, status: touched ? "touched" : "untouched" });
  };
  for (let i = Math.max(cfg.atrPeriod, bars.length - 100); i < bars.length; i++) {
    const a = bars[i - 2], m = bars[i - 1], b = bars[i];
    if (!a || m.t - a.t !== ms || b.t - m.t !== ms) continue;
    // Threshold uses only history available at the creation candle.
    const historicAtr = atr(bars.slice(0, i + 1), cfg.atrPeriod);
    if (!historicAtr) continue;
    const minimum = Math.max(0.01, historicAtr * cfg.minFvgAtr);
    for (const side of ["buy", "sell"] as const) {
      const low = side === "buy" ? a.h : b.h, high = side === "buy" ? b.l : a.l;
      if (high - low < minimum) continue;
      append({ id: `fvg:${tf}:${side}:${b.t}`, kind: "fvg", timeframe: tf, side, low: round(low), high: round(high),
        createdAt: b.t + ms, originAt: a.t, status: "untouched", explanation: "Three completed candles leave a wick-to-wick gap. A full fill invalidates it." }, i + 1);
    }
  }
  for (const e of s.events) {
    const index = bars.findIndex(b => b.t + ms === e.at);
    if (index < 1) continue;
    const displacement = bars[index], priorAtr = atr(bars.slice(0, index + 1), cfg.atrPeriod);
    if (!priorAtr || Math.abs(displacement.c - displacement.o) < priorAtr * 0.5) continue;
    let origin = -1;
    for (let i = index - 1; i >= Math.max(0, index - 6); i--) {
      if (bars[i + 1].t - bars[i].t !== ms) break;
      if (e.side === "buy" ? bars[i].c < bars[i].o : bars[i].c > bars[i].o) { origin = i; break; }
    }
    if (origin < 0) continue;
    const b = bars[origin];
    // An order block is identified only after its confirming structure break has closed.
    append({ id: `ob:${tf}:${e.side}:${b.t}:${e.at}`, kind: "order_block", timeframe: tf, side: e.side,
      low: round(b.l), high: round(b.h), createdAt: e.at, originAt: b.t, status: "untouched",
      explanation: "Last opposite candle before a displacement candle closes through a previously confirmed swing. Full wick penetration invalidates it." }, index + 1);
  }
  return zones.sort((a, b) => b.createdAt - a.createdAt).slice(0, 16);
}

function completeRange(bars: GoldBar[], start: number, end: number, scheduledOnly: boolean): GoldBar[] | null {
  const inside = bars.filter(b => b.t >= start && b.t < end), times = new Set(inside.map(b => b.t));
  let expected = 0;
  for (let t = start; t < end; t += GOLD_FRAME_MS.m5) {
    if (scheduledOnly && !goldMarketOpen(t)) continue;
    expected++;
    if (!times.has(t)) return null;
  }
  return expected > 0 && inside.length >= expected ? inside : null;
}

function liquidityFor(frames: Record<GoldTimeframe, Frame>, structures: Record<GoldTimeframe, GoldStructure>, now: number, cfg: GoldConfig) {
  const bars = frames.m5.bars, today = dateStart(now), levels: GoldLiquidityLevel[] = [];
  let asiaComplete = false;
  const rangeLevels = (rows: GoldBar[], knownAt: number, kind: "previous_day" | "asia") => {
    levels.push({ id: `${kind}:high:${knownAt}`, kind: kind === "asia" ? "asia_high" : "previous_day_high",
      side: "above", price: round(Math.max(...rows.map(b => b.h))), knownAt, touches: 1,
      label: kind === "asia" ? "Asia high · 00–07 UTC" : "Previous UTC trading-day high" });
    levels.push({ id: `${kind}:low:${knownAt}`, kind: kind === "asia" ? "asia_low" : "previous_day_low",
      side: "below", price: round(Math.min(...rows.map(b => b.l))), knownAt, touches: 1,
      label: kind === "asia" ? "Asia low · 00–07 UTC" : "Previous UTC trading-day low" });
  };
  if (now >= today + 7 * 3_600_000) {
    const asia = completeRange(bars, today, today + 7 * 3_600_000, false);
    if (asia) { asiaComplete = true; rangeLevels(asia, today + 7 * 3_600_000, "asia"); }
  }
  for (let days = 1; days <= 4; days++) {
    const start = today - days * DAY, end = start + DAY;
    const expectedOpen = [start, start + 12 * 3_600_000, end - GOLD_FRAME_MS.m5].some(goldMarketOpen);
    if (!expectedOpen) continue;
    const prior = completeRange(bars, start, end, true);
    // An incomplete most recent trading day must never be replaced by an older convenient range.
    if (prior) rangeLevels(prior, end, "previous_day");
    break;
  }
  for (const tf of GOLD_TIMEFRAMES) {
    const tolerance = Math.max(0.02, (frames[tf].atr ?? 0) * cfg.equalLevelAtr);
    for (const kind of ["high", "low"] as const) {
      const pivots = structures[tf].swings.filter(s => s.kind === kind).slice(-8);
      for (let i = 1; i < pivots.length; i++) {
        const a = pivots[i - 1], b = pivots[i];
        if (Math.abs(a.price - b.price) > tolerance) continue;
        const isHigh = kind === "high";
        const price = isHigh ? Math.max(a.price, b.price) : Math.min(a.price, b.price);
        const alreadyTaken = [...frames[tf].bars, ...frames.m5.bars].some(c => c.t >= b.knownAt
          && (isHigh ? c.h > price + 0.01 : c.l < price - 0.01));
        if (alreadyTaken) continue;
        levels.push({ id: `equal:${tf}:${kind}:${a.at}:${b.at}`, kind: isHigh ? "equal_highs" : "equal_lows", side: isHigh ? "above" : "below",
          price, knownAt: b.knownAt, touches: 2,
          label: `${tf.toUpperCase()} equal ${isHigh ? "highs" : "lows"}` });
      }
    }
  }
  return { levels: levels.sort((a, b) => a.price - b.price), asiaComplete };
}

export function evaluateGoldNews(news: GoldNewsInput, now: number, cfg: GoldConfig = goldConfig()): GoldNewsState {
  const events = (Array.isArray(news?.events) ? news.events : []).filter(e => e && typeof e.id === "string" && typeof e.title === "string"
    && typeof e.currency === "string" && finite(e.at) && ["high", "medium", "low", "unknown"].includes(e.impact))
    .map(e => ({ ...e })).sort((a, b) => a.at - b.at);
  const checkedAt = finite(news?.checkedAt) ? news.checkedAt : null;
  const common = { checkedAt, source: typeof news?.source === "string" ? news.source : null, events, blockingEvents: [] };
  if (!news?.available || checkedAt === null || checkedAt > now) return { ...common, status: "unavailable", reason: "A verified economic calendar is unavailable. New paper entries are blocked." };
  if (now - checkedAt > cfg.newsMaxAgeMs) return { ...common, status: "stale", reason: "Economic calendar verification is stale. Refresh it before a new entry." };
  const blockingEvents = events.filter(e => e.currency.toUpperCase() === "USD" && (e.impact === "high" || e.impact === "unknown") && Math.abs(e.at - now) <= cfg.newsBufferMs);
  if (blockingEvents.length) return { ...common, blockingEvents, status: "blocked", reason: "A high-impact or unclassified USD event is within the 15-minute entry buffer." };
  const coverageValid = finite(news.coverageStart) && finite(news.coverageEnd)
    && news.coverageStart <= now - cfg.newsBufferMs && news.coverageEnd >= now + cfg.newsBufferMs;
  if (!coverageValid) return { ...common, status: "unavailable", reason: "The calendar does not verify coverage across the full entry window. An empty event list is not an all-clear." };
  if (events.length !== (news.events ?? []).length) return { ...common, status: "unavailable", reason: "Some calendar events could not be validated. New paper entries are blocked." };
  return { ...common, status: "clear", reason: "Verified calendar coverage has no high-impact USD event within 15 minutes." };
}

type Context = { now: number; cfg: GoldConfig; frames: Record<GoldTimeframe, Frame>; structures: Record<GoldTimeframe, GoldStructure>;
  zones: GoldZone[]; liquidity: GoldLiquidityLevel[]; session: GoldSession; globalRules: GoldRule[]; blockers: string[] };

function opposing(ctx: Context, side: GoldSide, entry: number, knownAt: number): GoldLiquidityLevel | null {
  const d = direction(side);
  return ctx.liquidity.filter(l => l.knownAt <= knownAt && l.side === (side === "buy" ? "above" : "below") && d * (l.price - entry) > 0)
    .sort((a, b) => d * (a.price - b.price))[0] ?? null;
}

function buildPlan(ctx: Context, strategy: GoldStrategy, side: GoldSide, signal: GoldBar, rawStop: number, referenceLevel: number,
  target: GoldLiquidityLevel | null, requireLiquidity: boolean): { plan: GoldPlan | null; riskRule: GoldRule; roomRule: GoldRule } {
  const d = direction(side), entry = round(signal.c), sl = outward(rawStop, side), risk = round(d * (entry - sl));
  const stopOk = risk >= ctx.cfg.minStopUsd && risk <= ctx.cfg.maxStopUsd;
  const targetRoom = target ? d * (target.price - entry) : risk * 3;
  const roomOk = risk > 0 && targetRoom + 1e-8 >= risk * ctx.cfg.minRewardRisk && (!requireLiquidity || !!target);
  const riskRule = rule("stop", "Structural stop fits the configured bounds", stopOk,
    `Proposed stop distance ${risk.toFixed(2)} USD; allowed ${ctx.cfg.minStopUsd.toFixed(2)}–${ctx.cfg.maxStopUsd.toFixed(2)} USD in gold price.`);
  const roomRule = rule("target_room", requireLiquidity ? "Opposing liquidity offers at least 2R" : "At least 2R before opposing liquidity", roomOk,
    !target && requireLiquidity ? "No verified opposing liquidity target is available."
      : target ? `${target.label} at ${target.price.toFixed(2)} leaves ${risk > 0 ? (targetRoom / risk).toFixed(2) : "0"}R.` : "No nearer verified liquidity barrier; use a proposed 1R / 2R / 3R research ladder.");
  if (!stopOk || !roomOk) return { plan: null, riskRule, roomRule };
  const far = Math.min(risk * 3, targetRoom);
  const signalAt = signal.t + GOLD_FRAME_MS.m5;
  const plan: GoldPlan = { id: `${ctx.cfg.version}:${strategy}:${side}:${signalAt}:${round(referenceLevel)}:${sl}`,
    strategy, side, symbol: "XAUUSD", mode: "paper", signalAt, expiresAt: signalAt + ctx.cfg.planLifetimeMs,
    entry, sl, tp1: round(entry + d * risk), tp2: round(entry + d * risk * 2), tp3: round(entry + d * far),
    riskPerUnit: risk, rewardRisk: 2, targetBasis: target ? `TP2: 2R; TP3: ${target.label}, capped at 3R` : "TP2: 2R; TP3: proposed 3R research target",
    referenceLevel: round(referenceLevel), invalidation: side === "buy" ? `Invalid below ${sl.toFixed(2)}.` : `Invalid above ${sl.toFixed(2)}.` };
  return { plan, riskRule, roomRule };
}

function candidate(ctx: Context, strategy: GoldStrategy, label: string, side: GoldSide | null, rules: GoldRule[], plan: GoldPlan | null): GoldCandidate {
  const all = [...ctx.globalRules, ...rules];
  if (plan) all.push(rule("expiry", "The completed signal is still current", ctx.now >= plan.signalAt && ctx.now < plan.expiresAt,
    "The plan expires one five-minute candle after confirmation; a later refresh cannot extend its life."));
  const passed = all.every(r => r.passed) && !!plan;
  const status = ctx.blockers.length ? "blocked" : passed ? "ready" : "waiting";
  return { strategy, label, side, status, rules: all, reasons: all.filter(r => !r.passed).map(r => r.detail), plan: passed ? plan : null };
}

function london(ctx: Context): GoldCandidate {
  const bars = ctx.frames.m5.bars, b = bars.at(-1), prev = bars.at(-2), volatility = ctx.frames.m5.atr ?? 0;
  const high = ctx.liquidity.find(l => l.kind === "asia_high"), low = ctx.liquidity.find(l => l.kind === "asia_low");
  const buffer = Math.max(ctx.cfg.minBufferUsd, volatility * ctx.cfg.stopAtrBuffer);
  const signalSide: GoldSide | null = b && prev && high && low && high.knownAt <= b.t && low.knownAt <= b.t
    ? b.c > high.price + buffer * 0.5 && prev.c <= high.price ? "buy"
      : b.c < low.price - buffer * 0.5 && prev.c >= low.price ? "sell" : null : null;
  const rules = [rule("asia", "Complete the 00:00–07:00 UTC Asia range", !!high && !!low,
    high && low ? `Completed range: ${low.price.toFixed(2)}–${high.price.toFixed(2)}.` : "All 84 completed five-minute candles of today's Asia range are required."),
    rule("london", "Enter from 08:00 to 10:00 London local time", ctx.session.londonEntryWindow,
      `London time is ${ctx.session.londonLocalTime}; the window follows Europe/London daylight saving.`),
    rule("breakout", "A fresh M5 close crosses beyond the completed range", !!signalSide,
      signalSide ? `The latest completed M5 candle closed ${signalSide === "buy" ? "above the Asia high" : "below the Asia low"}.`
        : "Waiting for a fresh completed M5 close through the Asia boundary, with the preceding close still inside that boundary.")];
  let plan: GoldPlan | null = null;
  if (b && signalSide && high && low) {
    const target = opposing(ctx, signalSide, b.c, b.t);
    const result = buildPlan(ctx, "london_breakout", signalSide, b, signalSide === "buy" ? low.price - buffer : high.price + buffer,
      signalSide === "buy" ? high.price : low.price, target, false);
    plan = result.plan; rules.push(result.riskRule, result.roomRule);
  }
  return candidate(ctx, "london_breakout", "London breakout", signalSide, rules, plan);
}

type SweepReference = Pick<GoldLiquidityLevel, "price" | "knownAt" | "side" | "label">;

/** Only the twelve uninterrupted M5 bars before the signal. Never use the signal's own extremes. */
function previousHour(bars: GoldBar[]): SweepReference[] {
  const signal = bars.at(-1), prior = bars.slice(-13, -1);
  if (!signal || prior.length !== 12 ||
    prior.some((bar, i) => bar.t !== signal.t - (12 - i) * GOLD_FRAME_MS.m5)) return [];
  return [
    { side: "above", label: "Previous rolling hour high", price: round(Math.max(...prior.map(b => b.h))), knownAt: signal.t },
    { side: "below", label: "Previous rolling hour low", price: round(Math.min(...prior.map(b => b.l))), knownAt: signal.t },
  ];
}

function sweep(ctx: Context, extra?: { originalReady: boolean }): GoldCandidate {
  const bars = ctx.frames.m5.bars, b = bars.at(-1), prev = bars.at(-2), volatility = ctx.frames.m5.atr ?? 0;
  const buffer = Math.max(ctx.cfg.minBufferUsd, volatility * ctx.cfg.stopAtrBuffer);
  const eligible = ctx.liquidity.filter(l => ["previous_day_high", "previous_day_low", "asia_high", "asia_low"].includes(l.kind) && b && l.knownAt <= b.t);
  // Include all eligible references in the ambiguity check, but only the rolling range
  // can trigger the extra profile. It never replaces the original opposing target list.
  const hourly = extra ? previousHour(bars) : [];
  const swept = b && prev ? [...eligible, ...hourly].filter(l => l.side === "below"
    ? prev.c >= l.price && b.l < l.price - buffer * 0.5 && b.c > l.price
    : prev.c <= l.price && b.h > l.price + buffer * 0.5 && b.c < l.price) : [];
  const bothSides = swept.some(l => l.side === "above") && swept.some(l => l.side === "below");
  const level = bothSides ? null : extra ? swept.find(l => hourly.includes(l)) ?? null
    : swept.sort((a, b2) => b2.knownAt - a.knownAt)[0] ?? null;
  const side: GoldSide | null = level ? level.side === "below" ? "buy" : "sell" : null;
  const rules = [extra
    ? rule("liquidity", "Twelve consecutive M5 bars define the prior hour", hourly.length === 2,
      hourly.length ? "The rolling high and low were known before the signal candle." : "Waiting for twelve consecutive M5 candles before the signal.")
    : rule("liquidity", "A completed daily or Asian range supplies a known level", eligible.length > 0,
    eligible.length ? `${eligible.length} eligible reference levels were known before the signal candle.` : "Waiting for a fully observed prior UTC trading day or completed Asian range."),
    rule("sweep", "M5 sweeps liquidity and closes back through the level", !!side,
      bothSides ? "One candle swept both sides; the direction is ambiguous and no entry is allowed."
        : side && level ? `${level.label} at ${level.price.toFixed(2)} was swept and reclaimed on a completed M5 candle.`
          : "Waiting for a wick beyond the known high/low and a completed close back inside, after the preceding close stayed inside.")];
  if (extra) rules.push(rule("priority", "Original Gold has priority on this candle", !extra.originalReady,
    extra.originalReady ? "An Original setup already qualifies on this candle. Suppressing additional signals." : "No Original setup qualifies."));
  let plan: GoldPlan | null = null;
  if (b && side && level) {
    const result = buildPlan(ctx, "liquidity_sweep", side, b, side === "buy" ? b.l - buffer : b.h + buffer,
      level.price, opposing(ctx, side, b.c, b.t), true);
    plan = result.plan; rules.push(result.riskRule, result.roomRule);
  }
  return candidate(ctx, "liquidity_sweep", extra ? "Rolling hour liquidity sweep" : "Liquidity sweep reversal", side, rules, plan);
}

function trend(ctx: Context): GoldCandidate {
  const { h4, h1, m5 } = ctx.structures, bars = ctx.frames.m5.bars, b = bars.at(-1), prev = bars.at(-2);
  const side: GoldSide | null = h4.bias === h1.bias && h1.bias === "bullish" ? "buy"
    : h4.bias === h1.bias && h1.bias === "bearish" ? "sell" : null;
  const volatility = ctx.frames.m5.atr ?? 0, buffer = Math.max(ctx.cfg.minBufferUsd, volatility * ctx.cfg.stopAtrBuffer);
  const zones = ctx.zones.filter(z => z.timeframe === "h1" && z.side === side && h1.equilibrium !== null
    && (side === "buy" ? (z.high + z.low) / 2 <= h1.equilibrium : (z.high + z.low) / 2 >= h1.equilibrium)
    && !bars.some(c => c.t >= z.createdAt && (side === "buy" ? c.l <= z.low : c.h >= z.high)));
  let zone: GoldZone | null = null, touch: GoldBar | null = null;
  for (const z of zones) {
    const t = bars.slice(-13, -1).filter(c => c.t >= z.createdAt && c.l <= z.high && c.h >= z.low
      && (side === "buy" ? c.l > z.low : c.h < z.high)).at(-1);
    if (t) { zone = z; touch = t; break; }
  }
  const pivot = side && b ? m5.swings.filter(p => p.kind === (side === "buy" ? "high" : "low") && p.knownAt <= b.t).at(-1) : null;
  const confirmed = !!(side && b && prev && pivot && touch && b.t > touch.t
    && direction(side) * (prev.c - pivot.price) <= 0 && direction(side) * (b.c - pivot.price) > buffer * 0.5);
  const rules = [rule("alignment", "H4 and H1 confirmed structure agree", !!side,
    side ? `${h4.bias === "bullish" ? "Higher highs / higher lows" : "Lower highs / lower lows"} agree on H4 and H1.` : `H4 is ${h4.bias}; H1 is ${h1.bias}. Both need the same directional swing structure.`),
    rule("location", "Pull back into an H1 zone in discount or premium", !!zone && !!touch,
      zone && touch ? `A completed M5 candle returned to a valid H1 ${zone.kind === "fvg" ? "fair value gap" : "order block"} in ${side === "buy" ? "discount" : "premium"}.`
        : "Waiting for a pullback after an H1 order block or FVG is confirmed, in the correct half of the H1 swing range."),
    rule("structure_break", "M5 closes through a previously confirmed swing", confirmed,
      confirmed && pivot ? `M5 closed through ${pivot.price.toFixed(2)} after the pullback.` : "Waiting for a fresh completed M5 structure break after the zone touch.")];
  let plan: GoldPlan | null = null;
  if (side && b && confirmed && touch && zone && pivot) {
    const protective = m5.swings.filter(p => p.kind === (side === "buy" ? "low" : "high") && p.knownAt <= b.t && p.at >= touch.t - 6 * GOLD_FRAME_MS.m5).at(-1);
    const extreme = side === "buy" ? Math.min(touch.l, protective?.price ?? touch.l) : Math.max(touch.h, protective?.price ?? touch.h);
    const result = buildPlan(ctx, "trend_continuation", side, b, extreme - direction(side) * buffer, pivot.price, opposing(ctx, side, b.c, b.t), false);
    plan = result.plan; rules.push(result.riskRule, result.roomRule);
  }
  return candidate(ctx, "trend_continuation", "Trend continuation", side, rules, plan);
}

/** Pure analysis: no broker calls, database writes, network I/O or real-money activation. */
export function analyzeGold(input: GoldAnalyzeInput): GoldSnapshot {
  return analyzeGoldProfile(input, false);
}

/** Additive paper signals only. The original scanner and member journals use analyzeGold. */
export function analyzeAggressiveGold(input: GoldAnalyzeInput): GoldSnapshot {
  return analyzeGoldProfile(input, true);
}

function analyzeGoldProfile(input: GoldAnalyzeInput, aggressive: boolean): GoldSnapshot {
  if (!finite(input.now) || input.now <= 0) throw new Error("Gold analysis needs a valid UTC timestamp.");
  const cfg = goldConfig(input.config), now = input.now;
  const frames = Object.fromEntries(GOLD_TIMEFRAMES.map(tf => [tf, normalizeFrame(input.frames?.[tf], tf, now, cfg)])) as Record<GoldTimeframe, Frame>;
  const structures = Object.fromEntries(GOLD_TIMEFRAMES.map(tf => [tf, structure(frames[tf], tf, cfg)])) as Record<GoldTimeframe, GoldStructure>;
  const zones = GOLD_TIMEFRAMES.flatMap(tf => zonesFor(frames[tf], tf, structures[tf], cfg));
  const { levels: liquidity, asiaComplete } = liquidityFor(frames, structures, now, cfg);
  const session = goldSession(now, asiaComplete), news = evaluateGoldNews(input.news, now, cfg);
  const dataIssues = GOLD_TIMEFRAMES.flatMap(tf => frames[tf].issues);
  const blockers = [...dataIssues, ...(!session.marketOpen ? ["The indicative gold market session is closed."] : []), ...(news.status !== "clear" ? [news.reason] : [])];
  const globalRules = [rule("data", "All four timeframe feeds are complete and fresh", dataIssues.length === 0,
    dataIssues.length ? dataIssues.join(" ") : "Completed M5, M15, H1 and H4 candles passed validation."),
    rule("session", "The indicative gold market is open", session.marketOpen, session.marketOpen ? "The indicative gold trading session is open." : "Gold is in its scheduled daily or weekend closure."),
    rule("news", "Verified USD calendar is outside the news buffer", news.status === "clear", news.reason)];
  const ctx: Context = { now, cfg, frames, structures, zones, liquidity, session, globalRules, blockers };
  const original = [london(ctx), sweep(ctx), trend(ctx)];
  const version = aggressive ? `${cfg.version}-aggressive-hour-v1` : cfg.version;
  const candidates = aggressive
    ? [sweep({ ...ctx, cfg: { ...cfg, version } }, { originalReady: original.some(c => c.status === "ready") })]
    : original;
  const last = frames.m5.bars.at(-1);
  const overallBias: GoldBias = structures.h4.bias === structures.h1.bias ? structures.h1.bias
    : structures.h4.bias === "unknown" || structures.h1.bias === "unknown" ? "unknown" : "range";
  const macro = normalizeGoldMacro(input.macro, now);
  return { version, symbol: "XAUUSD", asOf: now, mode: "paper",
    status: blockers.length ? "blocked" : candidates.some(c => c.status === "ready") ? "ready" : "waiting",
    price: last ? round(last.c) : null, priceAt: last ? last.t + GOLD_FRAME_MS.m5 : null, overallBias,
    health: { fresh: dataIssues.length === 0, blockers, warnings: [
      "Reference candles and paper plans are not executable broker quotes.",
      ...(!macro.available ? ["DXY and real-yield data are unavailable; no macro numbers or conclusions are invented."] : []),
    ] }, structures, zones, liquidity, session, news, macro, candidates,
    methodology: [
      ...(aggressive ? ["Additional paper signals only. A closed M5 candle sweeps and reclaims the previous twelve consecutive M5 bars' high or low. Original setups take priority. The rolling range is never a new target."] : []),
      "Research implementation of three illustrative strategy concepts. Parameters are explicit design choices; no profitability claim is implied.",
      "Pivots need two completed candles on each side. A break must cross a pivot already known before the signal candle opens. Future and forming candles are excluded.",
      "FVGs use three closed candles. Order blocks need a closed displacement through confirmed structure. A full wick fill invalidates either zone.",
      "Daily liquidity uses complete prior UTC trading days; scheduled New York maintenance hours are excluded from required coverage. Asia uses every five-minute candle from 00:00 to 07:00 UTC.",
      "London breakout stops sit beyond the opposite Asia-range boundary. Sweep stops sit beyond the sweep wick; continuation stops sit behind the pullback swing. All add 0.2 M5 ATR, with a minimum 0.15 USD buffer and a 1–15 USD distance limit. Prices use a 0.01 reference tick.",
      "Plans expire one M5 candle after confirmation. TP1 is 1R, TP2 is 2R, and TP3 is opposing liquidity capped at 3R; TP2 and TP3 may coincide. Reported reward/risk refers to TP2. Sweep reversals require verified opposing liquidity.",
      "An unavailable, stale or unverified empty calendar blocks entries. High-impact and unclassified USD events block the 15 minutes before and after their scheduled time.",
      "No position sizing, broker execution, account activation or unattended trading occurs in this engine.",
    ] };
}
