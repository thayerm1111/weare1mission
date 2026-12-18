import type { AtlasIdea, TrendRead } from "./idea";
import type { MarketSnapshot } from "../core/types";

type QualityContext = {
  now: number;
  open: boolean;
  stale: boolean;
  blockers: MarketSnapshot["blockers"];
  newsLock: boolean;
  setup: AtlasIdea["engine"]["state"];
  trend: Pick<TrendRead, "dir" | "unanimous"> | null;
  score: number | null;
};

type ScreenedIdea = AtlasIdea & {
  // Stored in the existing idea JSON so post-change results can be audited separately.
  screen: { version: "atlas-1"; reason: string; candidateSource: AtlasIdea["source"] };
};

const positive = (n: number | null): n is number => n !== null && Number.isFinite(n) && n > 0;

/** Validate the prices themselves. A rounded R label cannot prove the stop and target are reachable
 * on opposite sides of the whole entry zone. */
function validLevels({ side, price, kind, entry, stop, targets }: AtlasIdea): boolean {
  if (!side || !entry || !stop || !targets.length || !positive(price) || !positive(stop.price)
    || !positive(entry.low) || !positive(entry.high) || !positive(entry.price)
    || entry.price < entry.low || entry.price > entry.high) return false;
  if (kind === "enter_now" && (price < entry.low || price > entry.high)) return false;
  const buy = side === "buy";
  if (buy ? stop.price >= entry.low : stop.price <= entry.high) return false;
  let last = buy ? entry.high : entry.low;
  for (const t of targets) {
    if (!positive(t.price) || (buy ? t.price <= last : t.price >= last)) return false;
    last = t.price;
  }
  // Check the gross first objective from the worse of the reference and current market price in quote cents.
  const cents = (n: number) => Math.round(n * 100);
  const at = kind === "enter_now" ? (buy ? Math.max(price, entry.price) : Math.min(price, entry.price)) : entry.price;
  return Math.abs(cents(targets[0].price) - cents(at)) >= Math.abs(cents(at) - cents(stop.price));
}

/** Screen new member-facing ideas before saving. Keep the original analysis and historical results
 * independent of this decision. No execution path or automatic order is created here. */
export function screenAtlasIdea(c: AtlasIdea, ctx: QualityContext): ScreenedIdea {
  const screen = (reason: string) => ({ version: "atlas-1" as const, reason, candidateSource: c.source });
  const wait = (code: string, headline: string, why: string, next: string): ScreenedIdea => ({
    version: c.version, id: null, at: c.at, snapshotAt: c.snapshotAt, snapshotId: c.snapshotId,
    options: c.options, chart: c.chart, price: positive(c.price) ? c.price : null, screen: screen(code),
    kind: "stand_aside", source: null, side: null, style: null, strategy: null,
    badge: "WAIT · NO ENTRY", headline, reasoning: why, waitingFor: [next],
    entry: null, stop: null, targets: [], rr: null, confidence: null, bias: null, poi: null,
    targeting: null, invalidation: null, confirmations: [], paths: [], warnings: [], alternative: null,
    engine: { state: c.engine.state, headline, say: why }, expiresAt: null, watch: null,
    execute: { now: false, via: null, manual: null, approved: null, note: "Generate a fresh read once conditions change." },
    say: why + " Wait for " + next + ".",
  });

  if (c.kind === "stand_aside") return { ...c, screen: screen("unavailable") };
  if (!ctx.open || ctx.blockers.some(b => b.code === "market_closed"))
    return wait("closed", "Gold is closed", "A gap at the reopen can change the setup.", "a new price after the market reopens");
  if (ctx.stale || !positive(ctx.now) || !positive(c.snapshotAt) || c.snapshotAt > ctx.now
    || (c.expiresAt !== null && (!positive(c.expiresAt) || c.expiresAt <= ctx.now)))
    return wait("stale", "Market read out of date", "Atlas needs a current snapshot to check the entry.", "a fresh gold price and updated candles");
  if (ctx.newsLock)
    return wait("news", "News window active", "A scheduled release can move the price through the planned stop.", "the news window to end and spreads to settle");
  if (ctx.blockers.some(b => b.code === "chaotic"))
    return wait("chaotic", "Gold is moving erratically", "The market is too unstable to confirm an entry.", "conditions to settle on a fresh market read");
  if (ctx.blockers.length)
    return wait("feed", "Price data needs a recheck", "Atlas cannot verify the current market data.", "the price feeds to update and agree");
  if (ctx.setup === "blocked" || !c.source)
    return wait("blocked", "Setup checks are on hold", "Atlas has paused new setups under current conditions.", "the setup checks to clear");
  if (!validLevels(c))
    return wait("levels", "Entry and risk need a recheck", "The price must fit the entry zone, with the stop outside it and a first target covering at least the planned risk before costs.", "a fresh setup with enough room to the first target");

  if (c.source === "setup_engine") return { ...c, screen: screen("setup") };
  // Forced direction alone can default to a buy in a tie. Require all three closed-candle checks
  // AND a same-side evidence balance before showing a discretionary idea.
  const d = c.side === "buy" ? 1 : -1;
  if (!ctx.trend?.unanimous || ctx.trend.dir !== d)
    return wait("trend", "Direction is unconfirmed", "The moving averages and the four- and eight-hour price swings do not all confirm the same direction.", "all three checks to agree on closed five-minute candles");
  if (ctx.score === null || !Number.isFinite(ctx.score) || d * Math.round(ctx.score) <= 0)
    return wait("evidence", "The market read is mixed", "Recent price action points one way, but the broader evidence is missing, flat or opposed.", "the evidence and price trend to agree");
  return { ...c, screen: screen("aligned"), badge: "TREND ALIGNED · MANUAL REVIEW",
    headline: (c.side === "buy" ? "Buy" : "Sell") + " plan for gold",
    entry: c.entry && { ...c.entry, text: "Review the entry zone against a fresh quote. This plan has no confirmed setup." },
    execute: { ...c.execute, note: "Review the live quote before opening a ticket. Atlas has not confirmed this setup." },
  };
}
