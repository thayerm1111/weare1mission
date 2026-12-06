import type { GoldMacro, GoldMacroFeed } from "./types";

const DAY = 86_400_000;
const RETRY_MS = 60_000;
const REQUEST_TIMEOUT_MS = 10_000;
export const GOLD_DXY_URL = "https://query1.finance.yahoo.com/v8/finance/chart/DX-Y.NYB?interval=60m&range=5d";
export const GOLD_REAL_YIELD_URL = "https://fred.stlouisfed.org/graph/fredgraph.csv?id=DFII10";
const TREASURY_URL = "https://home.treasury.gov/resource-center/data-chart-center/interest-rates/pages/xml";
const DXY_SOURCE = { source: "Yahoo Finance · ICE US Dollar Index", sourceUrl: "https://finance.yahoo.com/quote/DX-Y.NYB/" };
const TREASURY_SOURCE = { source: "U.S. Treasury · 10-year real yield", sourceUrl: "https://home.treasury.gov/resource-center/data-chart-center/interest-rates/TextView?type=daily_treasury_real_yield_curve" };
const FRED_SOURCE = { source: "Federal Reserve / FRED · DFII10", sourceUrl: "https://fred.stlouisfed.org/series/DFII10" };

type Observation = { value: number; at: number };
type SourcedObservation = Observation & Pick<GoldMacroFeed, "source" | "sourceUrl">;
type FeedState = { good: SourcedObservation | null; checkedAt: number | null; nextAttemptAt: number; error: string | null };
const record = (value: unknown): Record<string, unknown> | null => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const fresh = (at: number, now: number, maxAge: number) => Number.isFinite(at) && at > 0 && at <= now && now - at < maxAge;

function realObservation(date: string, text: string, now: number): Observation | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(text.trim())) return null;
  const at = Date.parse(date + "T00:00:00Z"), value = Number(text);
  if (!fresh(at, now, 10 * DAY) || new Date(at).toISOString().slice(0, 10) !== date || !Number.isFinite(value) || value <= -20 || value >= 30) return null;
  return { value, at };
}

/** A published, potentially delayed index quote; never a synthetic basket or a completed-hour claim. */
export function latestDxy(raw: unknown, now: number): Observation | null {
  const chart = record(record(raw)?.chart);
  if (!chart || chart.error != null || !Array.isArray(chart.result)) return null;
  const meta = record(record(chart.result[0])?.meta);
  if (!meta || meta.symbol !== "DX-Y.NYB" || meta.instrumentType !== "INDEX" ||
      !finite(meta.regularMarketPrice) || meta.regularMarketPrice <= 30 || meta.regularMarketPrice >= 200 ||
      !finite(meta.regularMarketTime) || !Number.isInteger(meta.regularMarketTime)) return null;
  const at = meta.regularMarketTime * 1_000;
  return fresh(at, now, 4 * DAY) ? { value: meta.regularMarketPrice, at } : null;
}

export function latestRealYield(csv: string, now: number): Observation | null {
  const lines = csv.trim().split(/\r?\n/);
  if (!/^(observation_date|DATE),DFII10$/i.test(lines[0]?.trim() ?? "")) return null;
  let latest: Observation | null = null;
  for (const line of lines.slice(1)) {
    const fields = line.split(",");
    if (fields.length !== 2) continue;
    const value = realObservation(fields[0].trim(), fields[1].trim(), now);
    if (value && (!latest || value.at > latest.at)) latest = value;
  }
  return latest;
}

/** Read only the documented numeric fields, paired inside one Treasury Atom entry. No XML entities are evaluated. */
export function latestTreasuryRealYield(xml: string, now: number): Observation | null {
  if (!/<feed\b/.test(xml) || /<!DOCTYPE/i.test(xml)) return null;
  let latest: Observation | null = null;
  for (const entry of xml.matchAll(/<entry\b[^>]*>([\s\S]*?)<\/entry>/g)) {
    const date = entry[1].match(/<d:NEW_DATE\b([^>]*)>([^<]*)<\/d:NEW_DATE>/);
    const rate = entry[1].match(/<d:TC_10YEAR\b([^>]*)>([^<]*)<\/d:TC_10YEAR>/);
    if (!date || !rate || /m:null\s*=\s*["']true["']/.test(date[1] + " " + rate[1]) ||
        !/^\d{4}-\d{2}-\d{2}T00:00:00(?:Z)?$/.test(date[2].trim())) continue;
    const value = realObservation(date[2].trim().slice(0, 10), rate[2].trim(), now);
    if (value && (!latest || value.at > latest.at)) latest = value;
  }
  return latest;
}

export function treasuryRealYieldUrls(now: number): [string, string] {
  const date = new Date(now);
  return [0, -1].map(offset => {
    const month = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + offset, 1));
    const stamp = `${month.getUTCFullYear()}${String(month.getUTCMonth() + 1).padStart(2, "0")}`;
    return `${TREASURY_URL}?data=daily_treasury_real_yield_curve&field_tdr_date_value_month=${stamp}`;
  }) as [string, string];
}

class MacroReadError extends Error {}
function safeReason(error: unknown): string {
  if (error instanceof MacroReadError) return error.message;
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) return "Request timed out.";
  return "Source request failed.";
}

/** Independent caches preserve original observation dates and retry failures without blanking the other feed. */
export function createGoldMacroReader({ fetcher = fetch, now = Date.now }: { fetcher?: typeof fetch; now?: () => number } = {}): () => Promise<GoldMacro> {
  const dollar: FeedState = { good: null, checkedAt: null, nextAttemptAt: 0, error: null };
  const real: FeedState = { good: null, checkedAt: null, nextAttemptAt: 0, error: null };
  let pending: Promise<GoldMacro> | null = null;

  async function request(url: string, json = false): Promise<unknown> {
    const response = await fetcher(url, { cache: "no-store", signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      headers: { accept: json ? "application/json" : "text/csv, application/atom+xml, application/xml, text/xml", "user-agent": "OneMissionGold/1.0" } });
    if (!response.ok) throw new MacroReadError(`Source returned HTTP ${response.status}.`);
    return json ? response.json() : response.text();
  }

  async function readDollar(): Promise<SourcedObservation> {
    const value = latestDxy(await request(GOLD_DXY_URL, true), now());
    if (!value) throw new MacroReadError("A recent, valid ICE US Dollar Index observation was not returned.");
    return { ...value, ...DXY_SOURCE };
  }

  async function readReal(): Promise<SourcedObservation> {
    const [currentUrl, previousUrl] = treasuryRealYieldUrls(now());
    const treasury = async (url: string): Promise<SourcedObservation> => {
      const value = latestTreasuryRealYield(String(await request(url)), now());
      if (!value) throw new MacroReadError("No recent Treasury real-yield observation was returned.");
      return { ...value, ...TREASURY_SOURCE };
    };
    const fred = async (): Promise<SourcedObservation> => {
      const value = latestRealYield(String(await request(GOLD_REAL_YIELD_URL)), now());
      if (!value) throw new MacroReadError("No recent FRED DFII10 observation was returned.");
      return { ...value, ...FRED_SOURCE };
    };
    const results = await Promise.allSettled([treasury(currentUrl), fred()]);
    // Treasury wins equal-date ties; a newer FRED release is preferred to an older Treasury result.
    const valid = results.flatMap(result => result.status === "fulfilled" ? [result.value] : []).sort((a, b) => b.at - a.at);
    if (valid.length) return valid[0];
    // The current month can be empty during holidays/weekends at a month or year boundary.
    if (new Date(now()).getUTCDate() <= 10) {
      try { return await treasury(previousUrl); } catch { /* Report the two principal source failures below. */ }
    }
    throw new MacroReadError(results.map((result, i) => `${i ? "FRED" : "Treasury"}: ${result.status === "rejected" ? safeReason(result.reason) : "Unavailable."}`).join(" "));
  }

  async function refresh(state: FeedState, read: () => Promise<SourcedObservation>, refreshMs: number, maxAge: number): Promise<void> {
    const started = now();
    // Even a normal cache hit must age out by its observation date, never its retrieval date.
    if (state.good && !fresh(state.good.at, started, maxAge)) {
      state.good = null;
      state.nextAttemptAt = Math.min(state.nextAttemptAt, started);
    }
    if (started < state.nextAttemptAt) return;
    state.checkedAt = started;
    try {
      const value = await read();
      if (state.good && value.at < state.good.at) throw new MacroReadError("The source returned an older observation; retaining the newer verified value.");
      state.good = value;
      state.error = null;
      state.nextAttemptAt = now() + refreshMs;
    } catch (error) {
      state.error = safeReason(error);
      state.nextAttemptAt = now() + RETRY_MS;
    }
  }

  function feed(state: FeedState, fallback: Pick<GoldMacroFeed, "source" | "sourceUrl">, maxAge: number): { value: Observation | null; feed: GoldMacroFeed } {
    const good = state.good && fresh(state.good.at, now(), maxAge) ? state.good : null;
    return { value: good, feed: { source: good?.source ?? fallback.source, sourceUrl: good?.sourceUrl ?? fallback.sourceUrl,
      status: good ? state.error ? "cached" : "observed" : "unavailable",
      checkedAt: state.checkedAt, error: state.error } };
  }

  return function readGoldMacro(): Promise<GoldMacro> {
    if (pending) return pending;
    pending = (async () => {
      await Promise.all([refresh(dollar, readDollar, 300_000, 4 * DAY), refresh(real, readReal, 900_000, 10 * DAY)]);
      const dxy = feed(dollar, DXY_SOURCE, 4 * DAY), yield10y = feed(real, TREASURY_SOURCE, 10 * DAY);
      const checkTimes = [dollar.checkedAt, real.checkedAt].filter(finite);
      return { available: Boolean(dxy.value || yield10y.value), observedAt: checkTimes.length ? Math.max(...checkTimes) : null,
        dollarIndex: dxy.value?.value ?? null, dollarIndexAt: dxy.value?.at ?? null, dollarIndexFeed: dxy.feed,
        realYield10y: yield10y.value?.value ?? null, realYieldAt: yield10y.value?.at ?? null, realYieldFeed: yield10y.feed,
        source: `${dxy.feed.source} · ${yield10y.feed.source}`,
        note: "DXY is a delayed reference quote. The 10-year TIPS real yield is a daily publication. Observation dates are preserved through weekends and failed refreshes. Context only; neither value is an entry trigger." };
    })().finally(() => { pending = null; });
    return pending;
  };
}

export const readGoldMacro = createGoldMacroReader();
