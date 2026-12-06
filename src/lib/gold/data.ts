import { series, type Row } from "../marketData";
import { createAdminClient } from "../supabase/admin";
import type { GoldAnalyzeInput, GoldBar, GoldMacro, GoldNewsInput, GoldNewsEvent, GoldTimeframe } from "./types";

const MINUTE = 60_000;
export const GOLD_FRAMES = {
  m5: { interval: "5min", ms: 5 * MINUTE, count: 900, refreshMs: 30_000 },
  m15: { interval: "15min", ms: 15 * MINUTE, count: 600, refreshMs: 60_000 },
  h1: { interval: "1h", ms: 60 * MINUTE, count: 320, refreshMs: 60_000 },
  h4: { interval: "4h", ms: 240 * MINUTE, count: 160, refreshMs: 60_000 },
} as const;
export const GOLD_CALENDAR_URL = "https://nfs.faireconomy.media/ff_calendar_thisweek.json";
export const GOLD_REAL_YIELD_URL = "https://fred.stlouisfed.org/graph/fredgraph.csv?id=DFII10";
const calendarSource = "Forex Factory calendar via Fair Economy";
type CachedFrame = { at: number; bars: GoldBar[] };
const frameCache = new Map<string, CachedFrame>();
const inFlight = new Map<string, Promise<GoldBar[]>>();
let calendarCache: { at: number; value: GoldNewsInput } | null = null;
let macroCache: { at: number; value: GoldMacro } | null = null;
let researchCache: { at: number; frames: GoldAnalyzeInput["frames"] } | null = null;

/** The cutoff is fixed before the request. A cached forming candle cannot become confirmed during I/O. */
export function goldRows(rows: Row[], intervalMs: number, cutoff: number): GoldBar[] {
  return rows.map(row => {
    const stamp = String(row.datetime ?? "");
    const t = Date.parse(/[zZ]$|[+-]\d\d:?\d\d$/.test(stamp) ? stamp : stamp.replace(" ", "T") + "Z");
    return { t, o: Number(row.open), h: Number(row.high), l: Number(row.low), c: Number(row.close) };
  }).filter(b => Number.isFinite(b.t) && b.t + intervalMs <= cutoff)
    .sort((a, b) => a.t - b.t);
  // Invalid/duplicate OHLC deliberately reaches the engine's explicit data-quality guard.
}

async function readFrame(tf: GoldTimeframe, count: number = GOLD_FRAMES[tf].count, history = false): Promise<GoldBar[]> {
  const spec = GOLD_FRAMES[tf], cacheKey = `${tf}:${count}`;
  const now = Date.now(), hit = frameCache.get(cacheKey);
  if (hit && now - hit.at < (history ? 300_000 : spec.refreshMs)) return hit.bars;
  const pending = inFlight.get(cacheKey);
  if (pending) return pending;
  const work = (async () => {
    const key = process.env.TWELVEDATA_API_KEY;
    if (!key) throw new Error("Gold market data is not configured.");
    const cacheAge = Math.max(0, Number(process.env.MD_CACHE_TTL || 30)) * 1_000;
    const cutoff = now - cacheAge - 5_000;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const rows = await Promise.race([
        series("XAU/USD", spec.interval, count, key, false, "UTC"),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("Gold candle request timed out.")), 12_000); }),
      ]);
      if (!Array.isArray(rows)) throw new Error(rows === "ratelimit" ? "Gold market-data budget is temporarily busy." : "Gold candles are unavailable.");
      const bars = goldRows(rows, spec.ms, cutoff);
      frameCache.set(cacheKey, { at: now, bars });
      return bars;
    } finally { if (timer) clearTimeout(timer); }
  })();
  inFlight.set(cacheKey, work);
  try { return await work; } finally { inFlight.delete(cacheKey); }
}

export function parseGoldCalendar(raw: unknown, checkedAt: number): GoldNewsInput {
  if (!Array.isArray(raw) || raw.length === 0) return { available: false, checkedAt, events: [], source: calendarSource };
  const events: GoldNewsEvent[] = [];
  for (const value of raw) {
    if (!value || typeof value !== "object") return { available: false, checkedAt, events: [], source: calendarSource };
    const row = value as Record<string, unknown>;
    const at = Date.parse(String(row.date ?? ""));
    const currency = String(row.country ?? "").toUpperCase();
    const title = String(row.title ?? "").trim().slice(0, 200);
    if (!Number.isFinite(at) || !title || !/^[A-Z]{3}$/.test(currency)) return { available: false, checkedAt, events: [], source: calendarSource };
    const impact = String(row.impact ?? "").toLowerCase();
    events.push({ id: `${at}:${currency}:${title}`, at, title, currency,
      impact: impact === "high" || impact === "medium" || impact === "low" ? impact : "unknown" });
  }
  if (!events.length) return { available: false, checkedAt, events: [], source: calendarSource };
  events.sort((a, b) => a.at - b.at);
  // Weekly feed provenance is bounded by its actual events, never by our download time.
  const first = new Date(events[0].at), day = first.getUTCDay();
  const coverageStart = Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), first.getUTCDate() - day);
  const coverageEnd = coverageStart + 7 * 86_400_000;
  const coherent = events.every(e => e.at >= coverageStart && e.at < coverageEnd);
  return { available: coherent, checkedAt, events, coverageStart, coverageEnd, source: calendarSource };
}

export async function readGoldNews(): Promise<GoldNewsInput> {
  const now = Date.now();
  if (calendarCache && now - calendarCache.at < 300_000) return calendarCache.value;
  try {
    const response = await fetch(GOLD_CALENDAR_URL, { cache: "no-store", signal: AbortSignal.timeout(6_000), headers: { accept: "application/json" } });
    if (!response.ok) throw new Error("calendar_unavailable");
    const value = parseGoldCalendar(await response.json(), now);
    calendarCache = { at: now, value };
    return value;
  } catch {
    // Keep the original checkedAt on cached data; failure cannot refresh stale news.
    return calendarCache?.value ?? { available: false, checkedAt: null, events: [], source: calendarSource };
  }
}

export function latestRealYield(csv: string, now: number): { value: number; at: number } | null {
  const lines = csv.trim().split(/\r?\n/);
  if (!/^(observation_date|DATE),DFII10$/i.test(lines[0]?.trim() ?? "")) return null;
  for (let i = lines.length - 1; i > 0; i--) {
    const [date, text] = lines[i].split(",");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date ?? "") || !text?.trim() || text === ".") continue;
    const value = Number(text), at = Date.parse(date + "T00:00:00Z");
    if (Number.isFinite(value) && value > -20 && value < 30 && at <= now && now - at < 10 * 86_400_000) return { value, at };
  }
  return null;
}

export async function readGoldMacro(): Promise<GoldMacro> {
  const now = Date.now();
  if (macroCache && now - macroCache.at < 900_000) return macroCache.value;
  const results = await Promise.allSettled([
    (async () => {
      const key = process.env.TWELVEDATA_API_KEY;
      if (!key) return null;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const rows = await Promise.race([series("DXY", "1h", 24, key, false, "UTC"),
          new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("macro_timeout")), 6_000); })]);
        if (!Array.isArray(rows)) return null;
        const bar = goldRows(rows, 3_600_000, now - 35_000).at(-1);
        return bar && Number.isFinite(bar.c) && bar.c > 30 && bar.c < 200 && now - bar.t < 4 * 86_400_000 ? bar : null;
      } finally { if (timer) clearTimeout(timer); }
    })(),
    (async () => {
      const response = await fetch(GOLD_REAL_YIELD_URL, { cache: "no-store", signal: AbortSignal.timeout(6_000) });
      return response.ok ? latestRealYield(await response.text(), now) : null;
    })(),
  ]);
  const dollar = results[0].status === "fulfilled" ? results[0].value : null;
  const real = results[1].status === "fulfilled" ? results[1].value : null;
  const value: GoldMacro = { available: Boolean(dollar || real), observedAt: now,
    dollarIndex: dollar?.c ?? null, dollarIndexAt: dollar?.t ?? null,
    realYield10y: real?.value ?? null, realYieldAt: real?.at ?? null,
    source: "Twelve Data DXY · Federal Reserve/FRED DFII10",
    note: "Dollar index: completed hourly observation. Real yield: daily publication, shown by observation date. Context only; neither value is an entry trigger." };
  macroCache = { at: now, value };
  return value;
}

export async function loadGoldMarket(): Promise<GoldAnalyzeInput> {
  const timeframes = Object.keys(GOLD_FRAMES) as GoldTimeframe[];
  const [bars, news, macro] = await Promise.all([
    Promise.allSettled(timeframes.map(tf => readFrame(tf))), readGoldNews(), readGoldMacro(),
  ]);
  const frames = Object.fromEntries(timeframes.map((tf, i) => [tf, bars[i].status === "fulfilled" ? (bars[i] as PromiseFulfilledResult<GoldBar[]>).value : []])) as GoldAnalyzeInput["frames"];
  return { now: Date.now(), frames, news, macro };
}

export async function loadGoldResearchFrames(): Promise<GoldAnalyzeInput["frames"]> {
  const now = Date.now();
  if (researchCache && now - researchCache.at < 300_000) return researchCache.frames;
  const [m5, m15, h1, h4] = await Promise.all([
    readFrame("m5", 5000, true), readFrame("m15", 2000, true),
    readFrame("h1", 1200, true), readFrame("h4", 600, true),
  ]);
  const frames = { m5, m15, h1, h4 };
  researchCache = { at: now, frames };
  return frames;
}

export type GoldQuote = { price: number; at: number; providerAt: number; source: "reference_stream" };

/** Provider events are minute-bucketed. `at` is the actual stream receipt, not a fabricated event time. */
export function goldQuote(row: { price: unknown; received_at: unknown; tick_at: unknown }, reference: number, now: number): GoldQuote | null {
  const price = Number(row.price), received = Date.parse(String(row.received_at ?? "")), provider = Date.parse(String(row.tick_at ?? ""));
  if (!Number.isFinite(reference) || reference <= 0 || !Number.isFinite(price) || price <= 0 ||
      !Number.isFinite(received) || !Number.isFinite(provider) || received > now + 2_000 || provider > now + 2_000 ||
      provider > received + 2_000 || received - provider > 75_000 || now - received > 15_000 || now - provider > 75_000 ||
      Math.abs(price - reference) / reference > .02) return null;
  return { price, at: received, providerAt: provider, source: "reference_stream" };
}

export async function readGoldQuote(reference: number | null): Promise<GoldQuote | null> {
  const admin = createAdminClient();
  if (!admin || !reference || reference <= 0) return null;
  const { data, error } = await admin.from("market_live_ticks").select("price,received_at,tick_at").eq("symbol", "XAU/USD")
    .abortSignal(AbortSignal.timeout(2_000)).maybeSingle();
  if (error || !data) return null;
  return goldQuote(data, reference, Date.now());
}
