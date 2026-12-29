import { memberAccessDenied } from "@/lib/memberAccess";
import { type NextRequest } from "next/server";
import { authedContext } from "@/lib/supabase/bearer";
import { gateCredits, chargeCredit } from "@/lib/credits";
import { series, livePrice, isPriorityEmail, livePriceSane } from "@/lib/marketData";
import { findAsset } from "@/data/signalAssets";
import { logSignal } from "@/lib/signalLog";
import { evaluateSetup, confirmationSignals } from "@/lib/confirmation";
import { getAdjustmentPenalty } from "@/lib/learningStore";
import { closedBars } from "@/lib/mtf";
import { collectTimeframeConfirmations, type ObservationData } from "@/lib/plays/timeframeObservations";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const ANTHROPIC_URL = "https://api.anthropic.com/v1/messages";
const MODEL = process.env.OM_AI_MODEL || "claude-sonnet-4-6";

type Row = { datetime: string; open: string; high: string; low: string; close: string };
type Trend = "bullish" | "bearish" | "ranging";
type Dir = "LONG" | "SHORT";
type Factor = { label: string; ok: boolean };
type TFResult = { checklist: Factor[]; confirmed: number; total: number; tfTrend: Trend; okByKey: Record<string, boolean> };
const numOk = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);

function sma(vals: number[], n: number): number | null {
  if (vals.length < n) return null;
  return vals.slice(-n).reduce((a, b) => a + b, 0) / n;
}
function rsi(closes: number[], period = 14): number | null {
  if (closes.length < period + 1) return null;
  let g = 0, l = 0;
  for (let i = closes.length - period; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    if (d >= 0) g += d; else l -= d;
  }
  const ag = g / period, al = l / period;
  if (al === 0) return 100;
  return 100 - 100 / (1 + ag / al);
}
function findFVGs(rows: Row[]) {
  const bull: [number, number][] = [], bear: [number, number][] = [];
  for (let i = 2; i < rows.length; i++) {
    const aH = +rows[i - 2].high, aL = +rows[i - 2].low, cH = +rows[i].high, cL = +rows[i].low;
    if (aH < cL) bull.push([aH, cL]);
    if (aL > cH) bear.push([cH, aL]);
  }
  return { bull: bull.slice(-2), bear: bear.slice(-2) };
}
// Returns the candles, or "ratelimit" when Twelve Data says we're out of
// per-minute credits (so the caller can show an honest message instead of
// mislabelling it "insufficient candles"), or null on any other failure.
// Community-cached candle pull via the shared fetcher (skips API + budget on a cache hit).
async function fetchSeries(td: string, interval: string, size: number, key: string, fresh = false): Promise<Row[] | "ratelimit" | null> {
  return series(td, interval, size, key, fresh);
}

// Short-lived in-memory cache for the higher-timeframe "flow" candles (4H/1H).
// These barely change minute-to-minute, so caching them means a member can
// rapidly re-generate a scalp without re-pulling the slow frames every time —
// which keeps us well under Twelve Data's 8-requests/minute free limit. The
// cache lives on the warm serverless instance and is best-effort only.
type CacheEntry = { at: number; rows: Row[] };
const flowCache = new Map<string, CacheEntry>();
async function fetchSeriesCached(td: string, interval: string, size: number, key: string, ttlMs: number, fresh = false): Promise<Row[] | "ratelimit" | null> {
  const ck = `${td}|${interval}|${size}`;
  const now = Date.now();
  if (!fresh) {
    const hit = flowCache.get(ck);
    if (hit && now - hit.at < ttlMs) return hit.rows;
  }
  const res = await fetchSeries(td, interval, size, key, fresh);
  if (Array.isArray(res)) flowCache.set(ck, { at: now, rows: res });
  return res;
}

// Repair glitch/spike bars from the data feed (e.g. a single bar whose wick
// prints hundreds of points away from every other candle, or a stale weekend
// feed that briefly flickers). We NEVER expand a bar — we only clip wicks that
// stick out far beyond the bar's own body relative to the recent typical range,
// so a bad tick can't corrupt the dealing range, the AI's targets, or the chart.
// Bodies (open/close) are trusted; only implausible high/low wicks are clamped.
function cleanRows(rows: Row[] | null): Row[] | null {
  if (!Array.isArray(rows) || rows.length < 5) return rows;
  const ranges = rows
    .map((r) => Math.abs(+r.high - +r.low))
    .filter((n) => Number.isFinite(n))
    .sort((a, b) => a - b);
  if (!ranges.length) return rows;
  const med = ranges[Math.floor(ranges.length / 2)] || 0;
  const px = Math.abs(+rows[rows.length - 1].close) || 1;
  // Max wick beyond the body: 12× the typical bar range, with a small
  // price-based floor so perfectly-flat (frozen) data still allows a real wick.
  const cap = Math.max(med * 12, px * 0.0015);
  return rows.map((r) => {
    const o = +r.open, c = +r.close, h = +r.high, l = +r.low;
    if (![o, c, h, l].every(Number.isFinite)) return r;
    const bodyTop = Math.max(o, c), bodyBot = Math.min(o, c);
    // clip an over-extended wick back toward the body, never past the body
    const nh = Math.max(bodyTop, Math.min(h, bodyTop + cap));
    const nl = Math.min(bodyBot, Math.max(l, bodyBot - cap));
    if (nh === h && nl === l) return r;
    return { ...r, high: String(nh), low: String(nl) };
  });
}

// Live spot price (latest tick) — used to anchor a MARKET play to the real
// fill price instead of the last completed candle's close, which can trail the
// market by a couple of dollars during a fast move. Returns null on any failure
// so the caller can fall back to the candle close.
async function fetchLivePrice(td: string, key: string, fresh = false): Promise<number | null> {
  return livePrice(td, key, fresh);
}

// Swing pivots (fractal highs/lows) — the basis for structure, S/R, fib and break-&-retest.
function pivots(highs: number[], lows: number[], k = 2) {
  const sh: { i: number; p: number }[] = [];
  const sl: { i: number; p: number }[] = [];
  for (let i = k; i < highs.length - k; i++) {
    let isH = true, isL = true;
    for (let j = i - k; j <= i + k; j++) {
      if (j === i) continue;
      if (highs[j] >= highs[i]) isH = false;
      if (lows[j] <= lows[i]) isL = false;
    }
    if (isH) sh.push({ i, p: highs[i] });
    if (isL) sl.push({ i, p: lows[i] });
  }
  return { sh, sl };
}

// Simple trend read for one timeframe: price vs SMA20 vs SMA50 alignment.
function trendOf(rows: Row[] | null): Trend {
  if (!rows || rows.length < 20) return "ranging";
  const c = rows.map((v) => +v.close);
  const p = c[c.length - 1], s20 = sma(c, 20), s50 = sma(c, 50);
  if (!s20 || !s50) return "ranging";
  return p > s20 && s20 > s50 ? "bullish" : p < s20 && s20 < s50 ? "bearish" : "ranging";
}

// Combine the 4H and 1H reads into one "market flow". When both agree (and
// neither is ranging) the flow is aligned and strong. When they disagree we
// FOLLOW THE 1H direction but flag the flow as not-aligned, so confidence gets
// capped downstream. Both ranging → no clear flow.
function combineFlow(t4: Trend, t1: Trend): { t4: Trend; t1: Trend; dir: Dir | null; trend: Trend; aligned: boolean } {
  let dir: Dir | null = null;
  let trend: Trend = "ranging";
  let aligned = false;
  if (t4 !== "ranging" && t4 === t1) { trend = t4; aligned = true; dir = t4 === "bullish" ? "LONG" : "SHORT"; }
  else if (t1 !== "ranging") { trend = t1; dir = t1 === "bullish" ? "LONG" : "SHORT"; }
  else if (t4 !== "ranging") { trend = t4; dir = t4 === "bullish" ? "LONG" : "SHORT"; }
  return { t4, t1, dir, trend, aligned };
}

// Confirmations catalog — keys must match the client.
const CONFIRMATIONS: Record<string, string> = {
  structure: "Market structure (swing highs/lows, BOS / CHoCH, trend)",
  ob: "Order blocks (last opposing candle before displacement)",
  fvg: "Fair value gaps / imbalances",
  liquidity: "Liquidity sweeps of equal highs/lows (stop hunts)",
  sr: "Support / resistance & supply/demand zones",
  trend: "Trend via moving averages (SMA20/50 alignment)",
  rsi: "RSI momentum (overbought/oversold, divergence)",
  fib: "Fibonacci / OTE (0.62–0.79 optimal trade entry)",
  breakRetest: "Break & retest of a reclaimed level or structure",
  volume: "Volume behaviour (expansion on displacement)",
};

// Objective, multi-factor confirmation checklist computed from ONE timeframe's
// real candles (not the model's self-report). `E` is the entry price we're
// checking for confluence; `flowTrend` is the shared higher-timeframe bias used
// for the "trend aligned" factor. Returns the checklist plus this frame's own
// trend so the card can show it.
function buildChecklist(rows: Row[], dir: Dir, E: number, flowTrend: Trend, confs: string[]): TFResult {
  const highs = rows.map((v) => +v.high);
  const lows = rows.map((v) => +v.low);
  const closes = rows.map((v) => +v.close);
  const rangeHi = Math.max(...highs.slice(-40));
  const rangeLo = Math.min(...lows.slice(-40));
  const eq = (rangeHi + rangeLo) / 2;
  const span = (rangeHi - rangeLo) || 1;
  const tol = span * 0.06;
  const fvg = findFVGs(rows.slice(-30));
  const rsiNow = rsi(closes);
  const price = closes[closes.length - 1];

  const piv = pivots(highs, lows, 2);
  const shs = piv.sh, sls = piv.sl;
  const lastSH = shs.length ? shs[shs.length - 1] : null;
  const lastSL = sls.length ? sls[sls.length - 1] : null;
  const prevSH = shs.length > 1 ? shs[shs.length - 2] : null;
  const prevSL = sls.length > 1 ? sls[sls.length - 2] : null;

  let structureDir: "LONG" | "SHORT" | "none" = "none";
  if (lastSH && price > lastSH.p) structureDir = "LONG";
  else if (lastSL && price < lastSL.p) structureDir = "SHORT";
  else if (prevSH && lastSH && prevSL && lastSL) {
    if (lastSH.p > prevSH.p && lastSL.p > prevSL.p) structureDir = "LONG";
    else if (lastSH.p < prevSH.p && lastSL.p < prevSL.p) structureDir = "SHORT";
  }

  const legHi = lastSH ? lastSH.p : rangeHi;
  const legLo = lastSL ? lastSL.p : rangeLo;
  const legSpan = (legHi - legLo) || 1;
  const inOTE = dir === "LONG"
    ? E >= legHi - 0.79 * legSpan && E <= legHi - 0.62 * legSpan
    : E >= legLo + 0.62 * legSpan && E <= legLo + 0.79 * legSpan;

  const fvgEdges = [...fvg.bull.flat(), ...fvg.bear.flat()].filter(numOk) as number[];
  const srLevels = [...shs.map((s) => s.p), ...sls.map((s) => s.p), rangeHi, rangeLo, eq].filter(numOk);

  const last6 = rows.slice(-6);
  const swept = dir === "LONG"
    ? !!lastSL && last6.some((c) => +c.low < lastSL!.p && +c.close > lastSL!.p)
    : !!lastSH && last6.some((c) => +c.high > lastSH!.p && +c.close < lastSH!.p);

  const brOk = dir === "LONG"
    ? shs.some((s) => price > s.p && Math.abs(E - s.p) <= tol * 1.5 && s.i < highs.length - 2)
    : sls.some((s) => price < s.p && Math.abs(E - s.p) <= tol * 1.5 && s.i < lows.length - 2);

  const momentumOk = rsiNow == null ? false
    : dir === "LONG" ? (rsiNow >= 45 && rsiNow <= 72) || rsiNow < 32
    : (rsiNow <= 55 && rsiNow >= 28) || rsiNow > 68;

  const FACTORS: Record<string, Factor> = {
    trend:       { label: "Trend aligned (HTF)",          ok: dir === "LONG" ? flowTrend !== "bearish" : flowTrend !== "bullish" },
    structure:   { label: "Market structure (BOS/CHoCH)", ok: structureDir === dir },
    ob:          { label: "At an order block / origin",   ok: dir === "LONG" ? !!lastSL && Math.abs(E - lastSL.p) <= tol * 1.5 : !!lastSH && Math.abs(E - lastSH.p) <= tol * 1.5 },
    fvg:         { label: "Fair value gap / imbalance",   ok: fvgEdges.some((L) => Math.abs(E - L) <= tol) },
    liquidity:   { label: "Liquidity swept",              ok: swept },
    sr:          { label: "At support / resistance",      ok: srLevels.some((L) => Math.abs(E - L) <= tol) },
    fib:         { label: "In fib OTE zone (0.62–0.79)",  ok: inOTE },
    breakRetest: { label: "Break & retest",               ok: brOk },
    rsi:         { label: "Momentum (RSI) agrees",        ok: momentumOk },
  };

  const PRO_DEFAULT = ["trend", "structure", "fvg", "liquidity", "sr", "fib", "breakRetest", "rsi"];
  const active = (confs.length ? confs : PRO_DEFAULT).filter((k) => FACTORS[k]);
  const checklist = active.map((k) => FACTORS[k]);
  const confirmed = checklist.filter((c) => c.ok).length;
  // Keyed pass/fail for every factor we actually evaluated — the confirmation
  // gate reads structure / institutional-level factors off this map.
  const okByKey: Record<string, boolean> = {};
  for (const k of Object.keys(FACTORS)) okByKey[k] = FACTORS[k].ok;

  const s20 = sma(closes, 20), s50 = sma(closes, 50), last = closes[closes.length - 1];
  const tfTrend: Trend = s20 && s50 ? (last > s20 && s20 > s50 ? "bullish" : last < s20 && s20 < s50 ? "bearish" : "ranging") : "ranging";
  return { checklist, confirmed, total: checklist.length, tfTrend, okByKey };
}

export async function POST(req: NextRequest) {
  const requestStartedAt = Date.now();
  // Accept EITHER the web's cookie session OR the native app's Bearer token — the
  // app has no cookie jar, so a cookie-only check 401s every AI Play from the app.
  const { supabase, user: authUser } = await authedContext(req);
  if (!supabase) return json({ error: "membership_unavailable" }, 503);
  if (!authUser) return json({ error: "unauthorized" }, 401);
  const denied = await memberAccessDenied(supabase, authUser.id);
  if (denied) return denied;
  const fresh = isPriorityEmail(authUser.email);
  const loggedUserId = authUser.id;
  const aiKey = process.env.ANTHROPIC_API_KEY;
  const mdKey = process.env.TWELVEDATA_API_KEY;
  if (!aiKey) return json({ notConfigured: "ai" }, 200);
  if (!mdKey) return json({ notConfigured: "marketdata" }, 200);

  let body: { td?: unknown; orderType?: unknown; style?: unknown; method?: unknown; confirmations?: unknown; mode?: unknown };
  try { body = await req.json(); } catch { return json({ error: "bad_request" }, 400); }
  const td = typeof body?.td === "string" ? body.td : "";
  const orderType = body?.orderType === "market" ? "Market" : "Limit";
  // Trading personality: accelerator (aggressive, 1.8R, releases ≥75) or the
  // default institutional (strict, 2.5R, A+/A only).
  const profile = body?.mode === "accelerator" ? "accelerator" : "institutional";
  const isAccel = profile === "accelerator";
  const STYLE: Record<string, { interval: string; htf: string; htfLabel: string; label: string; note: string }> = {
    scalp: { interval: "15min", htf: "1h", htfLabel: "4H/1H flow", label: "Scalp (5·15·30m)", note: "a very short-term scalp — tight stop, nearby targets" },
    intraday: { interval: "1h", htf: "4h", htfLabel: "4H", label: "Intraday (1H)", note: "an intraday trade on the 1H timeframe" },
    swing: { interval: "1day", htf: "1week", htfLabel: "1W", label: "Swing (Daily)", note: "a multi-day swing on the daily timeframe" },
  };
  const styleKey = typeof body?.style === "string" && STYLE[body.style] ? (body.style as string) : "intraday";
  const sty = STYLE[styleKey];
  const isScalp = styleKey === "scalp";
  const method = ["best", "smc", "structure"].includes(String(body?.method)) ? String(body?.method) : "best";
  const confs: string[] = Array.isArray(body?.confirmations)
    ? (body!.confirmations as unknown[]).filter((c): c is string => typeof c === "string" && !!CONFIRMATIONS[c])
    : [];
  const found = findAsset(td);
  if (!found) return json({ error: "unknown_asset" }, 400);

  // Credit gate — reject before doing any paid work if the member is out.
  // OM AI Plays is on the FLOW Pass (owner 11-02); `signal` itself also bills the scalp tool and the scanner.
  const gate = await gateCredits("signal", supabase, { pass: true });
  if (!gate.ok && gate.reason === "unauthorized") return json({ error: "unauthorized" }, 401);
  if (!gate.ok && gate.reason === "insufficient") return json({ error: "insufficient_credits", balance: gate.balance }, 402);

  const RL_MSG = "You've hit the free market-data limit (8 requests a minute). Give it about a minute, then generate again.";

  // ── Gather candles ────────────────────────────────────────────────────────
  // Scalp: 30m + 15m(entry) + 5m for the trade, 4H + 1H (cached) for the flow.
  // Intraday/swing: a single execution frame + one higher-timeframe bias frame.
  let rows: Row[] | null;
  let m30: Row[] | null = null;
  let m5: Row[] | null = null;
  let flow: { t4: Trend; t1: Trend; dir: Dir | null; trend: Trend; aligned: boolean } | null = null;
  // References to feeds already required by the strategy. Extra display observations reuse these exact
  // responses after the decision; recording them here does not change the engine's reads or its timing.
  const observationFeeds = new Map<string, ObservationData>();

  if (isScalp) {
    const [r30, r15, r5, r4h, r1h] = await Promise.all([
      fetchSeries(td, "30min", 80, mdKey, fresh),
      fetchSeries(td, "15min", 80, mdKey, fresh),
      fetchSeries(td, "5min", 80, mdKey, fresh),
      fetchSeriesCached(td, "4h", 60, mdKey, 120000, fresh),
      fetchSeriesCached(td, "1h", 60, mdKey, 60000, fresh),
    ]);
    observationFeeds.set("30min", r30); observationFeeds.set("15min", r15); observationFeeds.set("5min", r5);
    observationFeeds.set("4h", r4h); observationFeeds.set("1h", r1h);
    if (r15 === "ratelimit" || r30 === "ratelimit" || r5 === "ratelimit") return json({ error: "ratelimit", detail: RL_MSG }, 429);
    rows = cleanRows(Array.isArray(r15) ? r15 : null);
    m30 = cleanRows(Array.isArray(r30) ? r30 : null);
    m5 = cleanRows(Array.isArray(r5) ? r5 : null);
    const f4 = cleanRows(Array.isArray(r4h) ? r4h : null);
    const f1 = cleanRows(Array.isArray(r1h) ? r1h : null);
    flow = combineFlow(trendOf(closedBars(f4)), trendOf(closedBars(f1)));
  } else {
    const rowsRes = await fetchSeries(td, sty.interval, 80, mdKey, fresh);
    observationFeeds.set(sty.interval, rowsRes);
    if (rowsRes === "ratelimit") return json({ error: "ratelimit", detail: RL_MSG }, 429);
    rows = cleanRows(rowsRes);
  }
  if (!rows || rows.length < 25) return json({ error: "marketdata_error", detail: "not enough price history for this asset on this timeframe — try a different timeframe." }, 502);

  const closes = rows.map((v) => +v.close);
  const highs = rows.map((v) => +v.high);
  const lows = rows.map((v) => +v.low);
  // Anchor to the LIVE tick when we can get it (matches the "current price" the
  // card shows and the price a market order actually fills at); fall back to the
  // last candle close. A 5% sanity band rejects a garbage tick.
  const candleClose = closes[closes.length - 1];
  const liveTick = await fetchLivePrice(td, mdKey, fresh);
  // Trust the live tick only when it agrees with recent candle closes. A bad
  // tick (which once put USD/JPY at 159.6 vs a real 162.9) is rejected and we
  // anchor to the trusted candle reference instead — never a garbage price.
  const liveOk = livePriceSane(liveTick, rows);
  const price = (liveTick != null && liveOk.ok) ? liveTick : (liveOk.reference ?? candleClose);
  const rangeHi = Math.max(...highs.slice(-40));
  const rangeLo = Math.min(...lows.slice(-40));
  const eq = (rangeHi + rangeLo) / 2;
  const zone = price > eq ? "PREMIUM (above equilibrium)" : "DISCOUNT (below equilibrium)";
  const fvg = findFVGs(rows.slice(-30));
  const dec = price >= 1000 ? 2 : price >= 1 ? 4 : 6;
  const f = (n: number) => n.toFixed(dec);
  const briefTf = (rws: Row[] | null): string => {
    if (!rws || rws.length < 10) return "unavailable";
    const c = rws.map((v) => +v.close), h = rws.map((v) => +v.high), l = rws.map((v) => +v.low);
    const hi = Math.max(...h.slice(-30)), lo = Math.min(...l.slice(-30)), rr = rsi(c);
    return `trend ${trendOf(rws)}, range ${f(lo)}–${f(hi)}, RSI ${rr != null ? rr.toFixed(0) : "n/a"}`;
  };

  // Higher-timeframe bias / market flow
  let htfBias = "unavailable";
  let htfTrend: Trend = "ranging";
  if (isScalp && flow) {
    htfTrend = flow.trend;
    htfBias = `4H ${flow.t4}, 1H ${flow.t1} → ${flow.aligned ? `aligned ${flow.dir}` : flow.dir ? `mixed, following 1H (${flow.dir})` : "no clear flow"}`;
  } else if (!isScalp) {
    const htfRes = await fetchSeries(td, sty.htf, 60, mdKey, fresh);
    observationFeeds.set(sty.htf, htfRes);
    const htf = Array.isArray(htfRes) ? closedBars(cleanRows(htfRes)) : null;
    if (htf && htf.length > 20) {
      const hc = htf.map((v) => +v.close);
      const hp = hc[hc.length - 1], hs20 = sma(hc, 20), hs50 = sma(hc, 50);
      const hHi = Math.max(...htf.map((v) => +v.high)), hLo = Math.min(...htf.map((v) => +v.low));
      const trend: Trend = hs20 && hs50 ? (hp > hs20 && hs20 > hs50 ? "bullish" : hp < hs20 && hs20 < hs50 ? "bearish" : "ranging") : "ranging";
      htfTrend = trend;
      htfBias = `${trend}; price in ${hp > (hHi + hLo) / 2 ? "premium" : "discount"} of the ${sty.htfLabel} range (${f(hLo)}–${f(hHi)})`;
    }
  }

  // Direction is TREND-FIRST. We trade WITH the higher-timeframe flow and never
  // against it: in a downtrend we SELL pullbacks, in an uptrend we BUY dips.
  // Mean-reversion (discount zone / oversold RSI) is ONLY allowed to pick a side
  // when the higher timeframe is genuinely rangebound — a falling market can stay
  // "oversold" for a long time, so oversold RSI must NEVER, on its own, call a
  // long into a bearish trend. (This is the exact bug that produced repeated BUY
  // scalps into a falling gold market: bearish −2, discount +1, oversold +1 = 0,
  // and the old `>= 0` tie defaulted to LONG.) For a scalp, htfTrend is the
  // combined 4H/1H flow, so the flow is authoritative here too.
  const rsiNow = rsi(closes);
  let requiredDir: Dir;
  if (htfTrend === "bearish") requiredDir = "SHORT";
  else if (htfTrend === "bullish") requiredDir = "LONG";
  else {
    // Rangebound only: fade the extreme back toward equilibrium.
    let mr = 0;
    mr += price <= eq ? 1 : -1;
    if (rsiNow != null) { if (rsiNow < 35) mr += 1; else if (rsiNow > 65) mr -= 1; }
    requiredDir = mr >= 0 ? "LONG" : "SHORT";
  }
  const leanDir = requiredDir;                        // kept for the prompt below
  const trendLocked = htfTrend !== "ranging";         // clear trend → direction is not negotiable
  // A genuinely STRONG trend (clear direction + both HTF frames aligned for a scalp
  // + with-trend momentum) unlocks breakout-continuation entries, so the engine can
  // join a runaway move instead of only ever waiting for a pullback that may not come.
  const momWithTrend = rsiNow != null && (requiredDir === "LONG" ? rsiNow >= 55 : rsiNow <= 45);
  const strongTrend = trendLocked && (flow ? flow.aligned : true) && momWithTrend;

  // Market open/closed.
  // Crypto trades 24/7. Forex & metals follow the FX week (Sun 21:00 → Fri
  // 21:00 UTC) — Twelve Data's `is_market_open` is unreliable for FX, so the
  // calendar is authoritative there. Stocks & indices: trust the quote when it
  // answers, otherwise fall back to a rough US cash-session window.
  let marketClosed = false;
  const mkt = found.market.id;
  if (mkt !== "crypto") {
    const now = new Date();
    const dow = now.getUTCDay(); // 0 Sun … 6 Sat
    const hr = now.getUTCHours();
    const mins = hr * 60 + now.getUTCMinutes();
    const fxWeekendClosed =
      dow === 6 ||
      (dow === 0 && hr < 21) ||
      (dow === 5 && hr >= 21);

    if (mkt === "forex" || mkt === "metal") {
      // Calendar is authoritative; do not let the quote flip this open.
      marketClosed = fxWeekendClosed;
    } else {
      // Stocks / indices — prefer a definitive quote answer.
      let decided = false;
      try {
        const q = await fetch(`https://api.twelvedata.com/quote?symbol=${encodeURIComponent(td)}&apikey=${mdKey}`, { cache: "no-store" });
        const qj = await q.json();
        if (qj && (qj.is_market_open === true || qj.is_market_open === false)) {
          marketClosed = qj.is_market_open === false;
          decided = true;
        }
      } catch { /* fall through to time window */ }
      if (!decided) {
        // Rough regular US cash session ~13:30–20:00 UTC, closed weekends.
        marketClosed = dow === 0 || dow === 6 || mins < 13 * 60 + 30 || mins >= 20 * 60;
      }
    }
  }

  const completed = rows.slice(0,-1);
  const recent = completed.slice(-40);
  const series = recent.map((v) => `${f(+v.open)},${f(+v.high)},${f(+v.low)},${f(+v.close)}`).join(" | ");

  const methodLine =
    method === "smc"
      ? "Analyze PURELY with ICT / Smart Money Concepts: liquidity (BSL/SSL) & sweeps, order blocks, fair value gaps, premium/discount of the dealing range, displacement, and BOS/CHoCH."
      : method === "structure"
      ? "Analyze primarily with CLASSICAL MARKET STRUCTURE: trend via swing highs/lows (HH/HL vs LH/LL), break of structure / change of character, and support/resistance & supply/demand zones."
      : "Use OM AI's OPTIMAL high-probability blend: higher-timeframe bias + market structure + a key smart-money POI (order block or fair value gap) + a momentum check (RSI) + support/resistance. Prioritise the cleanest confluence.";
  const confLine = confs.length
    ? `The trader has selected these confirmations — require confluence across them and reference each you use: ${confs.map((c) => CONFIRMATIONS[c]).join("; ")}.`
    : "Use the cleanest set of confirmations you judge best for this market.";

  const scalpDirective = isScalp
    ? `\nThis is a SCALP. Take DIRECTION from the higher-timeframe 4H/1H flow (${htfBias}). Then TIME the trade using the shorter frames: the 30m quick move, the 15m entry, and the 5m for what is about to happen right now. Keep the stop tight and the targets nearby — a typical scalp is a quick 30–150 pip move. Entry, stop and every take-profit must sit on the 15m structure.\n`
    : "";

  const system = `You are OM AI's signal engine for the 1 Mission trading community.
${methodLine}
${confLine}
${scalpDirective}
Build the play: 1) align with the ${sty.htfLabel} bias; 2) identify the draw on liquidity / next objective; 3) place entry at a valid point of interest confirmed by displacement/structure, in the correct premium/discount zone; 4) stop-loss just beyond the level that invalidates it; targets at liquidity / opposing range / next imbalance. Aim for clean R:R (≥1:2 when possible).

ALWAYS return a directional call — LONG or SHORT. Never return NEUTRAL. This is a WITH-TREND engine: you trade in the direction of the higher-timeframe flow, NEVER against it. Buying a downtrend or shorting an uptrend is prohibited.

DIRECTION IS ${leanDir}. ${trendLocked
  ? `The higher-timeframe flow is ${htfTrend.toUpperCase()}, so this MUST be a ${leanDir} — a with-trend continuation. ${strongTrend
      ? `This is a STRONG, aligned trend with momentum behind it, so you may enter EITHER of two ways — pick whichever the CURRENT price action actually offers, do not invent one that isn't there: (a) PULLBACK — ${leanDir === "SHORT" ? "sell a rally UP into a premium POI (bearish order block, unfilled bearish FVG, broken support now resistance, or the 0.62–0.79 retracement of the last down-leg)" : "buy a dip DOWN into a discount POI (bullish order block, unfilled bullish FVG, reclaimed resistance now support, or the 0.62–0.79 retracement of the last up-leg)"}; OR (b) BREAKOUT CONTINUATION — if price is breaking structure to a fresh ${leanDir === "SHORT" ? "low" : "high"} with displacement and NO clean pullback is on offer, enter the break itself at market, with the stop tucked just ${leanDir === "SHORT" ? "above the broken low (now resistance)" : "below the broken high (now support)"}. When a strong trend is running and not retracing, the break IS the entry — do not sit out the move waiting for a pullback that isn't coming.`
      : `${leanDir === "SHORT"
        ? "SELL a pullback/rally UP into a premium point of interest: a broken support now acting as resistance, a bearish order block, an unfilled bearish FVG, or the 0.62–0.79 retracement of the last down-leg. Do NOT buy the bounce, do NOT try to catch the falling knife, and do NOT sell the low — wait for price to rally into resistance and sell the continuation down."
        : "BUY a pullback/dip DOWN into a discount point of interest: a reclaimed resistance now acting as support, a bullish order block, an unfilled bullish FVG, or the 0.62–0.79 retracement of the last up-leg. Do NOT short the dip and do NOT chase the high — wait for price to pull back into support and buy the continuation up."}`} A counter-trend ${leanDir === "SHORT" ? "LONG" : "SHORT"} is NOT permitted no matter how oversold/overbought RSI looks or how far price has already run.`
  : `The higher timeframe is rangebound, so fade the range: ${leanDir} back toward equilibrium from the ${leanDir === "LONG" ? "discount (lower)" : "premium (upper)"} extreme. If price is mid-range with no clean edge, say so in the rationale and keep confidence Low.`}

CONSISTENCY: the setup, bias, poi, liquidityTarget and rationale MUST all describe the SAME side as "direction". Never write a bearish narrative (e.g. a sweep of buy-side liquidity that reverses down) for a LONG, or a bullish one for a SHORT. If you catch yourself doing that, flip the direction to match the read.

Build the SINGLE highest-probability trade a professional would take — synthesise ACROSS these factors, never rely on just one. The more that genuinely align, the higher the conviction:
- TREND & higher-timeframe bias (${sty.htfLabel}) — trade with it unless a confirmed shift says otherwise.
- MARKET STRUCTURE — BOS / CHoCH and the sequence of swing highs/lows.
- SMART MONEY — order blocks, fair value gaps / imbalances, and liquidity sweeps of equal highs/lows.
- FIBONACCI / OTE — the 0.62–0.79 retracement of the last impulse leg.
- SUPPORT / RESISTANCE & supply/demand zones.
- BREAK & RETEST — price reclaiming a broken level or structure and retesting it.
- MOMENTUM (RSI) — with-trend, or a clean reversal from an overbought/oversold extreme.
Enter at a REAL point of interest where these stack up (not mid-range); stop just beyond the level that invalidates the idea; targets at liquidity / opposing range / next imbalance. Aim for clean R:R (≥1:2 when possible). In the rationale, name the specific factors that line up.

${orderType === "Limit" ? "Use a pullback entry strictly below the current price for LONG or above it for SHORT." : "Use the current price for the market entry."}
CRITICAL — numbers: the current price is EXACTLY ${price}. Entry, stopLoss and every take-profit MUST be within a few percent of ${price} and in the same order of magnitude — never add or drop a digit. Sanity-check each number against ${price} before returning. LONG: SL below entry, TPs above; SHORT: reverse. Sized for a ${sty.label} play. Use ${dec} decimals.

Respond with ONLY valid minified JSON, exactly:
{"direction":"LONG|SHORT","setup":"the setup in a few words","bias":"HTF bias in a few words","poi":"entry POI zone","liquidityTarget":"the liquidity/objective targeted","entry":number,"stopLoss":number,"takeProfits":[number,number,number],"confidence":"Low|Medium|High","riskReward":"e.g. 1:2.5","timeframe":"${sty.label}","rationale":"2-4 sentences referencing the confirmations you used","invalidation":"one line: the level that kills the idea"}
Educational analysis, not financial advice. No guarantees.`;

  const scalpContext = isScalp
    ? `SCALP MULTI-TIMEFRAME:
Market flow (bigger picture) — 4H: ${flow?.t4}, 1H: ${flow?.t1} → ${flow?.aligned ? `aligned ${flow?.dir}` : flow?.dir ? `mixed, following the 1H (${flow?.dir})` : "no clear flow — trade the cleaner side"}
30m (near-term quick move): ${briefTf(m30)}
5m (immediate trigger / what's about to happen): ${briefTf(m5)}
Entry, stop and targets are anchored on the 15m candles below.\n`
    : "";

  const user = `Asset: ${found.asset.symbol} (${found.asset.name}) · ${orderType} · ${sty.label}
Current price: ${f(price)}${marketClosed ? " (market currently CLOSED — analyse last session)" : ""}
${isScalp ? scalpContext : `Higher-timeframe (${sty.htfLabel}) bias: ${htfBias}`}
Dealing range (last 40 bars, 15m): high(BSL) ${f(rangeHi)} | low(SSL) ${f(rangeLo)} | equilibrium ${f(eq)} → price is in ${zone}
Momentum (15m): RSI(14) ${rsi(closes)?.toFixed(1) ?? "n/a"} | SMA20 ${sma(closes, 20) ? f(sma(closes, 20)!) : "n/a"} | SMA50 ${sma(closes, 50) ? f(sma(closes, 50)!) : "n/a"}
Recent unfilled FVGs (15m) — bullish: ${fvg.bull.map(([a, b]) => `${f(a)}-${f(b)}`).join(", ") || "none"} | bearish: ${fvg.bear.map(([a, b]) => `${f(a)}-${f(b)}`).join(", ") || "none"}
Recent 40 candles (O,H,L,C, oldest→newest): ${series}
Return the JSON signal now.`;

  let ai: { content?: { type?: string; text?: string }[]; error?: { message?: string } };
  try {
    const r = await fetch(ANTHROPIC_URL, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": aiKey, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({ model: MODEL, max_tokens: 900, system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }], messages: [{ role: "user", content: user }] }),
    });
    ai = await r.json();
    if (!r.ok) return json({ error: "ai_error", detail: (ai?.error?.message || `status ${r.status}`).slice(0, 200) }, 502);
  } catch { return json({ error: "ai_unreachable" }, 502); }

  const raw = Array.isArray(ai.content) ? ai.content.filter((b) => b?.type === "text").map((b) => b.text ?? "").join("") : "";
  const match = raw.match(/\{[\s\S]*\}/);
  if (!match) return json({ error: "parse_error" }, 502);
  let signal: Record<string, unknown>;
  try { signal = JSON.parse(match[0]); } catch { return json({ error: "parse_error" }, 502); }

  // A conflict is a wait. Never flip a side and reuse the opposite thesis.
  if (!signal || typeof signal !== "object" || Array.isArray(signal)) return json({ error: "parse_error" }, 502);
  const proposed = signal.direction;
  const conflict = trendLocked && proposed !== requiredDir;
  const neutral = proposed !== "LONG" && proposed !== "SHORT";
  const dir: Dir = neutral ? requiredDir : proposed === "SHORT" ? "SHORT" : "LONG";
  const isLong = dir === "LONG";
  const sign = isLong ? 1 : -1;
  const rnd = (n: number) => +n.toFixed(dec);
  const suppliedEntry = numOk(signal.entry) && signal.entry > 0 && Math.abs(signal.entry-price) <= price*0.25;
  // Restore the v2 market anchor. Move the entire plan by the same amount.
  const aiEntry = suppliedEntry ? signal.entry as number : price;
  const entry = rnd(orderType === "Market" ? price : aiEntry);
  const delta = orderType === "Market" ? price - aiEntry : 0;
  const proposedStop = numOk(signal.stopLoss) && signal.stopLoss > 0 ? rnd(signal.stopLoss + delta) : 0;
  const targets = Array.isArray(signal.takeProfits)
    ? signal.takeProfits.slice(0, 3).map(t => numOk(t) && t > 0 ? rnd(t + delta) : 0)
    : [];

  // ATR of the recent candles → a natural, timeframe-scaled stop distance.
  const trs: number[] = [];
  for (let i = 1; i < recent.length; i++) {
    const h = +recent[i].high, l = +recent[i].low, pc = +recent[i - 1].close;
    trs.push(Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)));
  }
  const atr = trs.length ? trs.reduce((a, b) => a + b, 0) / trs.length : (rangeHi - rangeLo) * 0.05 || price * 0.002;
  const stopMult = styleKey === "scalp" ? 1.1 : styleKey === "swing" ? 2.4 : 1.6;
  const proposedRisk = sign * (entry - proposedStop);
  const useAtr = proposedStop > 0 && proposedRisk > 0 && (proposedRisk < atr * 0.5 || proposedRisk > atr * 6);
  const sl = useAtr ? rnd(entry - sign * Math.max(atr * stopMult, price * 0.0006)) : proposedStop;
  const risk = sign * (entry - sl);
  const ordered = (levels: number[]) => levels.length > 0 && levels.every((t, i) =>
    t > 0 && sign * (t - (i ? levels[i - 1] : entry)) > 0 && Math.abs(t - price) <= price * 0.25);

  // V2 uses risk multiples when the model's first target falls short. These
  // are projections, separate from the market levels identified by the model.
  const rrLadder = isAccel ? [1.8, 2.8, 4] : [2.5, 3.5, 5];
  const rrFloor = rrLadder[0];
  const projected = targets.length < 3 || sign * (targets[0] - entry) + 1e-9 < risk * rrFloor;
  // Round projected distances outward by whole price ticks so an odd-tick
  // stop cannot put TP1 half a tick below the profile minimum.
  const scale = 10 ** dec;
  const riskTicks = Math.round(risk * scale);
  const ladder = projected
    ? rrLadder.map(m => rnd(entry + sign * Math.ceil(riskTicks * m - 1e-9) / scale))
    : targets;
  const validPlan = suppliedEntry && !neutral && !conflict && price > 0 && proposedStop > 0 &&
    proposedRisk > 0 && sl > 0 && entry > 0 && atr > 0 && risk > 0 &&
    (orderType === "Market" || sign * (rnd(price) - entry) > 0) && ordered(targets) && ordered(ladder);
  if (validPlan && useAtr) signal.invalidation = "Volatility-based stop at " + f(sl) + ".";
  if (validPlan && projected) {
    signal.liquidityTarget = "Projected targets at " + rrLadder.join("R, ") + "R.";
    signal.rationale = "Targets are risk projections. " + (typeof signal.rationale === "string" ? signal.rationale : "");
  }
  const rr = validPlan ? Math.abs(ladder[0] - entry) / risk : 0;
  const hold = marketClosed ? "Market closed. Request a new read after the open." :
    neutral ? "No complete setup on this read. Wait for a confirmed level." :
    conflict ? "The proposed side conflicts with the higher timeframe. Wait for alignment." :
    !validPlan ? "The proposed entry, stop or targets are inconsistent. Wait for a new setup." :
    orderType === "Market" && !(liveTick != null && liveOk.ok) ? "A current price could not be verified." :
    rr+1e-9 < rrFloor ? "The first objective leaves " + rr.toFixed(2) + "R. This mode requires " + rrFloor + "R." : null;
  signal.entry = entry;
  signal.stopLoss = sl;
  signal.takeProfits = ladder;
  signal.riskReward = validPlan ? "1:" + rr.toFixed(2) : "—";
  delete signal.no_trade_reason;
  delete signal._directionCorrected;
  delete signal.chase_note;
  delete signal.ran_r;

  const asOfStamp = new Date().toISOString();
  const chaseRun = isLong ? price - entry : entry - price;   // distance live price ran past the ideal limit entry
  const chaseRunR = risk > 0 ? chaseRun / risk : 0;
  const priceExtended = validPlan && orderType === "Limit" && chaseRunR >= 1.5;
  signal.chased = priceExtended;               // kept as `chased` for the UI's existing binding
  signal.live_price = rnd(price);
  signal.as_of = asOfStamp;
  if (priceExtended) {
    signal.ran_r = +chaseRunR.toFixed(1);
    signal.chase_note = `Heads up — price has already moved ${chaseRunR.toFixed(1)}× the planned stop past the ideal entry (${rnd(entry)} → now ${rnd(price)}) since this level formed. The retest may be shallow or may not fill; wait for price to come back to the level rather than chasing it here.`;
  }

  // ── Objective, multi-factor confirmation checklist ────────────────────────
  signal.direction = dir;
  const E = numOk(signal.entry) ? (signal.entry as number) : price;

  // Captured for the institutional confirmation gate below: the keyed factor
  // reads for the primary execution frame (15m for a scalp, else the exec frame).
  let execOkByKey: Record<string, boolean> = {};

  if (isScalp && flow) {
    // Run the full confirmation stack on EACH scalp frame (30m / 15m / 5m).
    const frames: { tf: string; rows: Row[] | null }[] = [
      { tf: "30m", rows: m30 },
      { tf: "15m", rows },
      { tf: "5m", rows: m5 },
    ];
    const tfOut = frames.map(({ tf, rows: fr }) => {
      if (!fr || fr.length < 20) return { tf, trend: "ranging" as Trend, confirmed: 0, total: 0, checklist: [] as Factor[], okByKey: {} as Record<string, boolean>, unavailable: true };
      const cl = buildChecklist(fr.slice(0,-1), dir, E, flow!.trend, confs);
      return { tf, trend: cl.tfTrend, confirmed: cl.confirmed, total: cl.total, checklist: cl.checklist, okByKey: cl.okByKey, unavailable: false };
    });

    const totalConfirmed = tfOut.reduce((a, t) => a + t.confirmed, 0);
    const totalFactors = tfOut.reduce((a, t) => a + t.total, 0);
    const ratio = totalFactors ? totalConfirmed / totalFactors : 0;
    let level = ratio >= 0.7 ? 3 : ratio >= 0.45 ? 2 : 1;         // 3 High · 2 Medium · 1 Low
    if (flow.dir && dir !== flow.dir) level = Math.max(1, level - 1); // counter-flow trade → knock down a level
    if (!flow.aligned) level = Math.min(level, 2);                // mixed 4H/1H flow → cap at Medium
    const confidence = level >= 3 ? "High" : level >= 2 ? "Medium" : "Low";

    signal.confidence = confidence;
    signal.confirmed = totalConfirmed;
    signal.total = totalFactors;
    signal.checklist = tfOut[1].checklist;                        // 15m list for the compact card / back-compat
    execOkByKey = tfOut[1].okByKey;
    signal.timeframes = tfOut;
    signal.flow = { h4: flow.t4, h1: flow.t1, dir: flow.dir ?? "—", aligned: flow.aligned };
    signal.verdict = confidence === "High"
      ? "High-probability — the 4H/1H flow and the 30/15/5 timing line up."
      : confidence === "Medium"
      ? "Reasonable setup — partial confluence; manage risk and size sensibly."
      : "Lower-probability — thin confirmation right now; wait for a cleaner trigger or size down.";
  } else {
    const cl = buildChecklist(completed, dir, E, htfTrend, confs);
    signal.checklist = cl.checklist;
    signal.confirmed = cl.confirmed;
    signal.total = cl.total;
    execOkByKey = cl.okByKey;
    const ratio = cl.total ? cl.confirmed / cl.total : 0;
    signal.confidence = ratio >= 0.75 ? "High" : ratio >= 0.45 ? "Medium" : "Low";
  }

  // ── Confirmation gate (profile-aware) ─────────────────────────────────────
  // React, never anticipate: only release the play after a CLOSED confirmation
  // candle with the trend, momentum turning, and the profile's RR floor. The
  // accelerator profile relaxes HTF/pullback/level filters and drops to 1.8R;
  // institutional stays strict (full HTF agreement, completed pullback, ≥2.5R,
  // A+/A). Otherwise it's NO TRADE — waiting for confirmation.
  const cTrend = (t: Trend): "up" | "down" | "range" => (t === "bullish" ? "up" : t === "bearish" ? "down" : "range");
  const gDir: "long" | "short" = dir === "SHORT" ? "short" : "long";
  const cs = confirmationSignals(completed, gDir);
  const htfArr = isScalp && flow ? [cTrend(flow.t4), cTrend(flow.t1)] : [cTrend(htfTrend)];
  const confluencePct = (signal.total as number) > 0
    ? Math.round(((signal.confirmed as number) / (signal.total as number)) * 100)
    : 0;
  const instLevel = ["ob", "fvg", "liquidity", "sr", "fib", "breakRetest"].some((k) => execOkByKey[k]);
  // Continuous-learning context + learned penalty for this setup's buckets.
  const htfAlignOm: "with" | "against" | "range" = htfTrend === "ranging" ? "range" : ((htfTrend === "bullish") === (gDir === "long") ? "with" : "against");
  const sessScoreOm = strongTrend ? 78 : 68;
  const learned = await getAdjustmentPenalty({ instrument: td, mode: profile, regime: htfTrend, setup: method });
  const gateDecision = evaluateSetup({
    direction: gDir,
    htf: htfArr,
    htfLabel: isScalp ? "4H/1H" : sty.htfLabel,
    structure: {
      bosWithTrend: !!execOkByKey.structure,
      pullbackComplete: cs.pullbackComplete,
      atInstitutionalLevel: instLevel,
      score: confluencePct,
    },
    momentum: { turnedWithTrend: cs.momentumTurned, strongAgainst: cs.strongAgainst, score: cs.momentumScore },
    trigger: { closed: cs.closed, closedWithTrend: cs.closedWithTrend },
    liquidityScore: confluencePct,
    entry: signal.entry as number,
    stop: signal.stopLoss as number,
    tps: signal.takeProfits as number[],
    trendStrength: confluencePct,
    sessionScore: sessScoreOm,
    scorePenalty: learned.penalty, penaltyReasons: learned.reasons,
  }, profile);
  signal.mode = profile;
  signal.grade = gateDecision.grade;
  signal.gate_score = gateDecision.score;
  signal.gate_decision = gateDecision.decision;
  signal.gate_reasons = gateDecision.reasons;
  signal.momentum_rating = gateDecision.momentumRating;
  signal.trend_rating = gateDecision.trendRating;
  if (gateDecision.decision === "NO_TRADE") {
    signal.status = "no_trade";
    signal.no_trade_reason = gateDecision.noTradeReason;
    signal.verdict = `NO TRADE — ${gateDecision.noTradeReason}`;
  } else {
    signal.status = "setup";
  }

  // ── EXECUTION-STACK ALIGNMENT GATE (1H / 30m / 15m, closed candles only) ────
  // This is a with-trend engine that takes direction from the 4H/1H flow. That
  // alone caused stop-outs when the lower-timeframe stack was rolling over. Now a
  // trade only survives when 1H, 30m and 15m all agree with the direction —
  // otherwise it becomes a genuine NO-TRADE. (Scalp + intraday only; swing enters
  // on the daily and doesn't use this filter.)
  if ((isScalp || styleKey === "intraday") && signal.status === "setup") {
    let t1h: Trend, t30: Trend, t15: Trend;
    if (isScalp) {
      t1h = flow?.t1 ?? "ranging";
      t30 = trendOf(closedBars(m30, 20));
      t15 = trendOf(closedBars(rows, 20));
    } else {
      const [i30, i15] = await Promise.all([
        fetchSeries(td, "30min", 80, mdKey, fresh),
        fetchSeries(td, "15min", 80, mdKey, fresh),
      ]);
      observationFeeds.set("30min", i30); observationFeeds.set("15min", i15);
      t1h = trendOf(closedBars(rows, 20)); // rows is the 1h exec frame for intraday
      t30 = trendOf(closedBars(Array.isArray(i30) ? i30 : null, 20));
      t15 = trendOf(closedBars(Array.isArray(i15) ? i15 : null, 20));
    }
    const want: Trend = dir === "LONG" ? "bullish" : "bearish";
    const aligned = t1h === want && t30 === want && t15 === want;
    signal.mtf = [{ tf: "1H", trend: t1h }, { tf: "30m", trend: t30 }, { tf: "15m", trend: t15 }];
    signal.mtf_label = `1H ${t1h} · 30m ${t30} · 15m ${t15}`;
    if (!aligned) {
      signal.status = "no_trade";
      signal.no_trade_reason = `The 1H, 30m and 15m timeframes don't line up (${signal.mtf_label}). This is a with-trend engine — it only fires when the whole execution stack agrees, so it isn't taking an entry into a lower-timeframe pullback here. Standing aside.`;
      signal.verdict = "NO TRADE — 1H/30m/15m not aligned";
    }
  }
  const blocked = hold ?? (priceExtended ? "Price has moved too far beyond the planned entry. Wait for a fresh retest." : null);
  if (blocked || signal.status === "no_trade") {
    signal.status = "no_trade";
    signal.gate_decision = "NO_TRADE";
    signal.no_trade_reason = blocked ?? signal.no_trade_reason;
    signal.gate_reasons = [signal.no_trade_reason];
    signal.verdict = "WAIT — " + signal.no_trade_reason;
    signal.grade = null;
    if (!validPlan) {
      signal.direction = "NEUTRAL";
      signal.entry = signal.stopLoss = null;
      signal.takeProfits = [];
      signal.confidence = "Low";
      signal.setup = "Wait for confirmation";
      signal.invalidation = signal.poi = signal.liquidityTarget = "";
      signal.rationale = proposed === "NEUTRAL" && typeof signal.rationale === "string" ? signal.rationale : signal.no_trade_reason;
      signal.gate_score = null;
    }
  }
  signal.strategy_version = "v2-mtf-closedbar-restored";

  // Five requested timeframes, as display evidence only. Everything deciding the play is finished above:
  // these closed-candle observations cannot change its side, confidence, gate, levels or legacy fields.
  // Optional feeds run together for at most four seconds and stop before the final five-second reserve
  // for charging/logging. Failed/limited feeds stay unavailable, so a finished read is never lost to them.
  signal.timeframeConfirmations = await collectTimeframeConfirmations({
    existing: observationFeeds, direction: dir,
    load: (frame) => fetchSeriesCached(td, frame.interval, frame.size, mdKey, frame.ttlMs, fresh),
    evaluate: (closed) => buildChecklist(cleanRows(closed) ?? closed, dir, E, htfTrend, confs),
    deadlineMs: Math.min(Date.now() + 4_000, requestStartedAt + 55_000),
  });

  // Work succeeded — now charge the credit (best-effort; never charged on failure above).
  const credits = await chargeCredit("signal", supabase, { pass: true });

  // Universal outcome logging (fire-and-safe: never blocks or breaks the signal).
  // Only log ACTUAL trades — a NO_TRADE (gate said "wait") is not a position and
  // must never enter the win/loss ledger or it would corrupt the performance stats.
  if (signal.status !== "no_trade") {
    await logSignal({
      engine: "plays", userId: loggedUserId, instrument: td, symbol: found.asset.symbol,
      style: styleKey, method, direction: dir, orderType,
      fingerprint: [td, styleKey, method, profile, orderType, dir, entry, sl, ladder[0], completed.at(-1)?.datetime].join("|"),
      entry: signal.entry as number, stop: signal.stopLoss as number, tps: signal.takeProfits as number[],
      confidence: signal.confidence as string, regime: htfTrend, atr, priceAtIssue: price, interval: sty.interval,
      meta: {
        version: signal.strategy_version, mtf: signal.mtf ?? null,
        directionCorrected: signal._directionCorrected ?? false, confirmed: signal.confirmed ?? null, total: signal.total ?? null,
        grade: signal.grade ?? null, gate_score: signal.gate_score ?? null, gate_decision: signal.gate_decision ?? null, mode: profile,
        penalty_applied: learned.penalty, penalty_reasons: learned.reasons,
        ctx: { mode: profile, setup: method, htf_align: htfAlignOm, momentum: cs.momentumScore, trend: confluencePct, had_sweep: instLevel, bos: !!execOkByKey.structure, pullback: cs.pullbackComplete, session_score: sessScoreOm },
      },
    });
  }

  return json({
    credits,
    symbol: found.asset.symbol,
    name: found.asset.name,
    market: found.market.name,
    td,
    interval: sty.interval,
    orderType,
    style: sty.label,
    method,
    price,
    asOf: completed[completed.length - 1].datetime,
    as_of: asOfStamp,
    live_price: rnd(price),
    marketClosed,
    candles: recent.map((v) => ({ t: v.datetime, o: +v.open, h: +v.high, l: +v.low, c: +v.close })),
    signal,
  }, 200);
}

function json(obj: unknown, status: number) {
  return new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
}
