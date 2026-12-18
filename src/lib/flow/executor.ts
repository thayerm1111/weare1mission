import { executablePrice, bracketStillValid } from "./executionQuote";
import { feedPrice } from "./feedPrice";
import { brokerConfig, columnMap, positionForOrder } from './brokerEvidence';
import { createAdminClient } from "@/lib/supabase/admin";
import { logTrade } from "@/lib/flow/tradeLog";
import { normalizeQuantity, getInstrument } from "@/lib/flow/instruments";
import { freshAccessToken, activeAccounts, type ActiveAccount } from "@/lib/flow/connection";
import { sizeFromRisk, contractKey, floorStop } from "@/lib/flow/sizing";
import { listInstruments, createOrder, getQuote, listOrders, listPositions, listAccounts, listOrdersHistory, modifyPosition, withBrokerPriority, type TLEnv, type TLInstrument } from "@/lib/flow/tradelocker";
import { reserveGold, markReservation, releaseGold } from "@/lib/genx2/reservation";
import { goldResvKey } from "@/lib/genx/hedge";
import { recordExec, execContext } from "@/lib/flow/execTelemetry";
import { chargePlacedFire, fireEligibleAccountIds, isManualSource, type FireGate } from "@/lib/flow/flowBilling";
import { workingEntrySides, workingBlocks } from "@/lib/flow/workingOrders";
import { nearTargetPrice, nearTargetApplies } from "@/lib/flow/nearTarget";
import { goldTradeShape, GOLD_MIN_TARGET_R, GOLD_MAX_STOP_USD, isGold, expectedFill } from "@/lib/flow/goldRules";

/**
 * FLOW order placement (server-only). Places a single market order on the
 * member's connected + selected TradeLocker account. This is only ever reached
 * through /api/flow/execute, which requires the member's own authenticated
 * session and (for the test path) is triggered by an explicit member tap.
 * It never runs on its own and never loops.
 */

export type PlaceOutcome =
  | { status: "placed"; symbol: string; side: "buy" | "sell"; qty: number; orderId: string | null; positionId: string | null; environment: string; accountId: string }
  | { status: "error"; reason: string; environment?: string };

function normSym(s: string): string { return String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, ""); }

// Broker symbols vary (GOLD vs XAUUSD, US100 vs NAS100). Match canonical first,
// then a few common aliases, then a normalized prefix (e.g. "XAUUSD.r").
const ALIASES: Record<string, string[]> = {
  XAUUSD: ["XAUUSD", "GOLD", "XAUUSDT"],
  XAGUSD: ["XAGUSD", "SILVER"],
  NAS100: ["NAS100", "US100", "USTEC", "NASDAQ", "USTECH"],
  US30: ["US30", "DJ30", "US30USD", "DOW"],
  USOIL: ["USOIL", "WTI", "CRUDE", "OIL", "USOUSD"],
};
export function matchInstrument(canonical: string, instruments: TLInstrument[]): TLInstrument | null {
  const want = normSym(canonical);
  const aliases = (ALIASES[canonical] ?? [canonical]).map(normSym);
  for (const i of instruments) {
    const bs = normSym(i.brokerSymbol || i.canonical || "");
    if (bs === want || aliases.includes(bs)) return i;
  }
  for (const i of instruments) {
    const bs = normSym(i.brokerSymbol || i.canonical || "");
    if (bs.startsWith(want) || aliases.some((a) => bs.startsWith(a))) return i;
  }
  return null;
}

/**
 * Live equity of the member's SELECTED connected account (for risk-based sizing).
 * Returns { ok:false } when no account is connected so callers can fall back to a
 * saved account size.
 */
export async function accountEquity(userId: string): Promise<{ ok: true; equity: number; balance: number | null; currency: string | null; accountId: string; environment: string } | { ok: false; reason: string }> {
  const fresh = await freshAccessToken(userId);
  if (!fresh.ok) return { ok: false, reason: fresh.error };
  const accountId = fresh.conn.selected_account_id;
  if (!accountId) return { ok: false, reason: "no_account_selected" };
  const res = await listAccounts(fresh.env, fresh.token);
  if (!res.ok) return { ok: false, reason: res.error };
  const acc = res.data.find((a) => String(a.accountId) === String(accountId)) ?? res.data[0];
  if (!acc) return { ok: false, reason: "account_not_found" };
  const equity = typeof acc.equity === "number" ? acc.equity : (typeof acc.balance === "number" ? acc.balance : NaN);
  if (!Number.isFinite(equity)) return { ok: false, reason: "no_equity" };
  return { ok: true, equity, balance: acc.balance ?? null, currency: acc.currency ?? null, accountId, environment: fresh.env };
}

async function logEvent(userId: string, e: Record<string, unknown>): Promise<void> {
  try {
    const admin = createAdminClient();
    if (admin) await admin.from("flow_auto_events").insert({ user_id: userId, ...e });
  } catch { /* logging is best-effort */ }
}

/** Core: place ONE market order on a specific (env, token, account). No logging;
 *  the caller records the event so multi-account fan-out can log per account. */
/** Broker rejections that mean "not this session" — rollover, closed, pre-open,
 *  or the instrument's session phase forbids protected orders. These are NOT
 *  failures to fix; the executor simply retries on the next tick once the session
 *  reopens. Matched case-insensitively against the broker's message. */
function isSessionClosedReject(msg: string): boolean {
  return /session|market[^a-z]*(clos|halt)|forbidden|not[^a-z]*open|trading[^a-z]*(clos|halt|disabl)/i.test(String(msg || ""));
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Pull a position id out of a TradeLocker position entry (object OR columnar array). */
function posIdOf(p: unknown): string {
  if (Array.isArray(p)) return p.length ? String(p[0]) : "";
  if (p && typeof p === "object") { const o = p as Record<string, unknown>; const v = o.id ?? o.positionId ?? o.positionID; return v == null ? "" : String(v); }
  return "";
}

/**
 * Find the position a just-placed MARKET order created. TradeLocker returns an
 * orderId (not a positionId) for market orders, and the position registers a beat
 * after the order call returns — so we diff the open-position ids against a
 * pre-order snapshot and poll briefly for the new one. This is what lets the
 * trade-manager track the fill for break-even + partials.
 */
async function resolveNewPositionId(a: { env: TLEnv; token: string; accNum: string; accountId: string }, orderId: string, executedOnly = false): Promise<string | null> {
  const cfg = await brokerConfig(a.env, a.token, a.accNum, a.accountId);
  for (const delay of [0, 250, 500]) {
    if (delay) await sleep(delay);
    const history = await listOrdersHistory(a.env, a.token, a.accNum, a.accountId);
    if (!history.ok) continue;
    const id = positionForOrder(history.data, columnMap(cfg, 'ordersHistoryConfig'), orderId, executedOnly);
    if (id) return id;
  }
  return null;
}

// Instrument lists change rarely, but we were re-fetching the WHOLE list from the
// broker on every single order, for every account. With many accounts trading the
// same minute that tripped TradeLocker's rate limit (429 → "Couldn't load broker
// instruments"), so a trade would fill on some accounts and fail on others.
// Cache the list per account for a few minutes and retry once on a transient
// failure — dramatically fewer broker calls, so fills land on all accounts.
const INSTRUMENT_TTL_MS = 60 * 60_000; // owner 09-17 entry speed: 10→60 min so a signal never waits on the instrument list (stale copy is still the fallback)
const instrumentCache = new Map<string, { at: number; data: TLInstrument[] }>();
/** Pre-load a connection's instrument list before a setup triggers (entry speed, owner 09-17). */
export async function warmInstruments(a: { env: TLEnv; token: string; accNum: string; accountId: string; connId?: string }): Promise<boolean> { return (await instrumentsFor(a)).ok; }
/** The broker's instrument id for `canonical` on this account, or null. Uses the shared cache. */
export async function instrumentIdFor(a: { env: TLEnv; token: string; accNum: string; accountId: string; connId?: string }, canonical: string): Promise<string | number | null> {
  const r = await instrumentsFor(a);
  return r.ok ? (matchInstrument(canonical, r.data)?.tradableInstrumentId ?? null) : null;
}
/** Units in one lot of `canonical` on this account, when the broker's instrument list carries a contract size. Null: it does not say. Uses the shared cache. */
export async function contractSizeFor(a: { env: TLEnv; token: string; accNum: string; accountId: string; connId?: string }, canonical: string): Promise<number | null> {
  const r = await instrumentsFor(a);
  const size = r.ok ? matchInstrument(canonical, r.data)?.contractSize : undefined;
  return typeof size === "number" && Number.isFinite(size) && size > 0 ? size : null;
}
/**
 * The price an ENTRY on `side` would fill at on this account right now — the ask for a buy, the bid
 * for a sell — or null when the broker's quote cannot be read. The same instrument lookup and quote
 * call placeOnAccount makes, exposed so a caller that sizes its own orders (GEN FX, 10-02) can measure
 * the stop distance from the price the order will really get.
 */
export async function entryQuoteFor(a: { env: TLEnv; token: string; accNum: string; accountId: string; connId?: string }, canonical: string, side: "buy" | "sell"): Promise<number | null> {
  const r = await instrumentsFor(a);
  if (!r.ok) return null;
  const tl = matchInstrument(canonical, r.data);
  if (!tl) return null;
  const quote = await getQuote(a.env, a.token, a.accNum, tl.tradableInstrumentId, tl.infoRouteId || tl.routeId);
  return quote.ok ? executablePrice(quote.data, side, "entry") : null;
}
async function instrumentsFor(a: { env: TLEnv; token: string; accNum: string; accountId: string; connId?: string }): Promise<{ ok: true; data: TLInstrument[] } | { ok: false; error: string }> {
  // Key by CONNECTION when we know it: every account under one broker login shares
  // the same instrument universe, so the accounts on a multi-account login (e.g. the
  // 3 Crucial accounts) reuse ONE fetch instead of each hammering the broker — which
  // is what was tripping the broker's rate limit and failing all but one account.
  const key = a.connId ? `conn:${a.env}:${a.connId}` : `${a.env}:${a.accountId}`;
  const hit = instrumentCache.get(key);
  if (hit && Date.now() - hit.at < INSTRUMENT_TTL_MS) return { ok: true, data: hit.data };
  let lastErr = "instrument_list_failed";
  for (let i = 0; i < 2; i++) {
    const r = await listInstruments(a.env, a.token, a.accNum, a.accountId);
    if (r.ok && r.data.length) { instrumentCache.set(key, { at: Date.now(), data: r.data }); return { ok: true, data: r.data }; }
    lastErr = r.ok ? "no_instruments" : r.error;
    if (i === 0) await sleep(500); // brief backoff, then one retry
  }
  // Fall back to a stale cached copy if we have one — better than dropping the trade.
  if (hit) return { ok: true, data: hit.data };
  return { ok: false, error: lastErr };
}

/** Owner floor (09-03): never enter below 1:0.75 reward:risk. Mirrors GOLD_ENTRY_FLOOR_RR
 *  in the GENX watcher; kept local so execution never reaches into signal selection. */
// Owner 09-21: 0.8 (was 0.75). The marketable-limit cap below is priced at this ratio.
export const ENTRY_FLOOR_RR = 0.8;

/** The entry limit price: the WORST price that still yields ENTRY_FLOOR_RR against the
 *  signal's absolute stop/target. Solving (tp-px)/(px-stop) = F for a buy (and the mirror
 *  for a sell) gives the same cap = (tp + F*stop)/(1+F); a buy may not pay ABOVE it, a sell
 *  may not sell BELOW it.
 *
 *  The limit is the CAP itself, never the current quote. An IOC order still fills at the
 *  best price available, so the cap only ever sets how far the market may move against us
 *  between reading the quote and the broker receiving the order. Pricing the limit at the
 *  quote instead looks stricter but is the same thing as no tolerance at all: gold ticks
 *  during the round-trip, the limit is instantly unfillable, and the order cancels. That
 *  took GENX from a 72% fill rate to 0% — 4 entries submitted, none filled — until this
 *  was corrected. Fills between the quote and the cap are exactly the >= 0.75 range the
 *  owner asked to allow; only a price past the cap is refused.
 *
 *  With no target there is no ratio to enforce, so the limit is the executable price. */
export function entryLimitPrice(
  side: "buy" | "sell", price: number, stop?: number | null, tp?: number | null, prec = 2, maxEntry?: number | null,
  floorRR: number = ENTRY_FLOOR_RR,
): number {
  // Round toward the SAFE side, never with toFixed: a buy rounds DOWN and a sell rounds UP,
  // so snapping to the instrument's grid can only tighten the limit. Rounding to nearest
  // would let a capped price land a hair past the floor (a 4339.714 sell cap becomes
  // 4339.71 → 0.7496:1), which is exactly the sub-floor fill this exists to make impossible.
  const g = Math.pow(10, prec);
  const snap = (n: number) => (side === "buy" ? Math.floor(n * g) : Math.ceil(n * g)) / g;
  // CHASE CAP (owner 09-16): never pay more than maxEntry (the signal zone edge + the allowed
  // chase). Whichever of the R:R cap and the chase cap is stricter wins.
  const hasMax = maxEntry != null && Number.isFinite(maxEntry) && maxEntry > 0;
  const tighter = (px: number) => !hasMax ? px : side === "buy" ? Math.min(px, maxEntry as number) : Math.max(px, maxEntry as number);
  if (stop == null || tp == null || !Number.isFinite(stop) || !Number.isFinite(tp)) return snap(tighter(price));
  const cap = (tp + floorRR * stop) / (1 + floorRR);
  if (!Number.isFinite(cap)) return snap(tighter(price));
  return snap(tighter(cap));
}

/**
 * GOLD CHASE LIMIT (owner 09-16, after three straight losses that all filled 22-40 pips past
 * the GENX zone). Over the prior 3 weeks, managed gold fills inside the zone were stopped out
 * 28% of the time (avg +29 pips); fills 10-40 pips past the zone were stopped 37-39% of the
 * time (avg -12 to -19). The worst acceptable entry is the zone edge plus this many pips.
 * Env GENX_GOLD_MAX_CHASE_PIPS (default 10; 0 = off).
 */
export function goldMaxChasePips(): number {
  const raw = process.env.GENX_GOLD_MAX_CHASE_PIPS;
  if (raw == null || raw.trim() === "") return 10;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : 0;
}
export function goldMaxEntry(side: "buy" | "sell", entryLow: number | null | undefined, entryHigh: number | null | undefined, chasePips = goldMaxChasePips()): number | null {
  if (!(chasePips > 0)) return null;
  const edge = side === "buy" ? (entryHigh ?? entryLow) : (entryLow ?? entryHigh);
  if (edge == null || !(edge > 0)) return null;
  return side === "buy" ? +(edge + chasePips * 0.1).toFixed(2) : +(edge - chasePips * 0.1).toFixed(2);
}
/** True when the price has already run past the chase limit. */
export function goldPastChaseLimit(side: "buy" | "sell", price: number | null | undefined, maxEntry: number | null): boolean {
  if (maxEntry == null || price == null || !(price > 0)) return false;
  return side === "buy" ? price > maxEntry : price < maxEntry;
}

/**
 * SAY WHAT THE BROKER SAID, AND WHAT TO DO ABOUT IT (owner 09-29). TradeLocker answers 403 "You are not
 * allowed to use this API endpoint. Please check with your broker whether they allow API access" when
 * the BROKER has API trading switched off for the account — nothing on our side can place through it.
 * The old 160-character cut left members reading "...whether they allow A" with no idea who to call.
 * This keeps the broker's sentence whole and names the fix; every other error keeps the old shape.
 */
export function brokerRefusalMessage(detail: unknown): string {
  const text = String(detail ?? "");
  if (/not allowed to use this API endpoint/i.test(text) || /\(403\)/.test(text)) {
    return "broker_api_access_off (403): your broker has API trading switched off for this account, so FLOW cannot read or place on it. Ask the broker to enable API access, then re-check the connection here.";
  }
  return `instrument_list_failed: ${text}`.slice(0, 160);
}

// Only new automated orders pass through this policy. Shared stream ideas keep
// their reviewed levels and quantity limits. Open positions use flowManage.
type EntryPolicy = "automated" | "genfx" | { preserveTarget: true; limitEntry?: number };
const MAX_QUOTE_TO_SEND_MS = 10_000;
const MAX_SPREAD_FRACTION = 0.15;
const MAX_ADVERSE_MOVE_R = 0.05;

type PlacedOnAccount = { ok: true; qty: number; estLossAtStop?: number; orderId: string | null; positionId: string | null; note: string } | { ok: false; error: string; deferred?: boolean };
/**
 * placeOnAccountInner with one thing added for callers that need to know it: an error thrown BEFORE
 * any order was attempted carries `noOrderSent: true` (a quote that timed out, say). An error without
 * that mark may have left an order behind. Nothing else about the call or its errors changes.
 */
async function placeOnAccount(a: { env: TLEnv; token: string; accNum: string; accountId: string; connId?: string }, canonical: string, side: "buy" | "sell", qty: number, stop?: number | null, tp?: number | null, ensureBrackets?: boolean, risk?: { equity: number; riskPct: number }, maxEntry?: number | null, tag?: string | null, notAfterMs?: number | null, policy?: EntryPolicy): Promise<PlacedOnAccount> {
  let attempted = false;
  try {
    return await placeOnAccountInner(a, canonical, side, qty, stop, tp, ensureBrackets, risk, maxEntry, tag, notAfterMs, () => { attempted = true; }, policy);
  } catch (e) {
    if (!attempted && e && typeof e === "object") { try { (e as { noOrderSent?: boolean }).noOrderSent = true; } catch { /* a frozen error stays unmarked: treated as "may have been sent" */ } }
    throw e;
  }
}
async function placeOnAccountInner(a: { env: TLEnv; token: string; accNum: string; accountId: string; connId?: string }, canonical: string, side: "buy" | "sell", qty: number, stop?: number | null, tp?: number | null, ensureBrackets?: boolean, risk?: { equity: number; riskPct: number }, maxEntry?: number | null, tag?: string | null, notAfterMs?: number | null, attempted?: () => void, policy?: EntryPolicy): Promise<PlacedOnAccount> {
  const instRes = await instrumentsFor(a);
  if (!instRes.ok) return { ok: false, error: brokerRefusalMessage(instRes.error) };
  const tl = matchInstrument(canonical, instRes.data);
  if (!tl) return { ok: false, error: `instrument_not_found: ${canonical}` };

  // Round SL/TP to the instrument's price precision BEFORE they reach the
  // broker. Play levels can carry excess decimals (a BTC play at 79541.456789)
  // and some brokers reject — or silently DROP — a bracket at an off-grid
  // price while still filling the market order, leaving the position naked.
  const prec = getInstrument(canonical).pricePrecision;
  if (stop != null) stop = +stop.toFixed(prec);
  if (tp != null) tp = +tp.toFixed(prec);

  const automated = policy === "automated" || policy === "genfx";
  const sharedIdea = typeof policy === "object" ? policy : undefined;
  const requestedAt = Date.now();
  const quote = await getQuote(a.env, a.token, a.accNum, tl.tradableInstrumentId, tl.infoRouteId || tl.routeId);
  const quoteAt = Date.now();
  // A reference-feed print cannot prove what this account can actually trade.
  // Include the quote request and the broker client's send queue in the budget.
  if (automated) {
    if (notAfterMs != null && !Number.isFinite(notAfterMs)) return { ok: false, error: "entry_deadline_invalid" };
    notAfterMs = Math.min(notAfterMs ?? Infinity, requestedAt + MAX_QUOTE_TO_SEND_MS);
    if (!(quote.ok && executablePrice(quote.data, "buy", "entry") && executablePrice(quote.data, "sell", "entry"))) {
      return { ok: false, error: "entry_quote_unavailable (need a valid broker bid and ask)" };
    }
    if (stop == null || tp == null || ![stop, tp].every(n => Number.isFinite(n) && n > 0)) {
      return { ok: false, error: "entry_bracket_required (need a stop and target)" };
    }
  }
  const price = (quote.ok ? executablePrice(quote.data, side, "entry") : null) ?? (policy ? null : await feedPrice(canonical));
  if (price == null || !(price > 0)) return { ok: false, error: "entry_quote_unavailable" };
  const fixedEntry = sharedIdea?.limitEntry;
  if (fixedEntry != null && (!(fixedEntry > 0) || (side === "buy" ? price <= fixedEntry : price >= fixedEntry))) {
    return { ok: false, error: "limit_entry_already_reached" };
  }
  if (sharedIdea && fixedEntry != null && tp != null && (side === "buy" ? price >= tp : price <= tp)) {
    return { ok: false, error: "entry_target_already_crossed" };
  }
  const riskEntry = fixedEntry ?? price;
  if (stop != null) {
    if (!bracketStillValid(side, riskEntry, stop, tp)) return { ok: false, error: "entry_bracket_already_crossed" };
    if (risk && !automated) {
      const sized = sizeFromRisk({ canonical, entry: riskEntry, stop, equity: risk.equity, riskPct: risk.riskPct, floorToMinLot: true });
      if (!sized.ok || !(sized.lots > 0)) return { ok: false, error: "entry_size_unavailable" };
      qty = Math.min(qty, sized.lots);
    }
  }
  // Keep the strategy's tighter cap. Bound slippage relative to the quoted
  // stop distance as well, even when the strategy targets a very large move.
  let cap = maxEntry;
  if (automated && stop != null) {
    if (cap != null && !(Number.isFinite(cap) && cap > 0)) return { ok: false, error: "entry_limit_invalid" };
    const distance = Math.abs(price - stop);
    const allowed = Math.min(distance * (1 + MAX_ADVERSE_MOVE_R), isGold(canonical) ? GOLD_MAX_STOP_USD : Infinity);
    cap = side === "buy" ? Math.min(cap ?? Infinity, stop + allowed) : Math.max(cap ?? -Infinity, stop - allowed);
    if (!(Number.isFinite(cap) && cap > 0)) return { ok: false, error: "entry_limit_invalid" };
  }
  // Use the published TP1 and the final stop, including any structural
  // adjustments. Gold's separate managed exit can still take profit earlier.
  const genFx = policy === "genfx" && (canonical === "EURUSD" || canonical === "GBPJPY");
  const strictPlan = genFx || (automated && isGold(canonical));
  const managedFloor = isGold(canonical) ? GOLD_MIN_TARGET_R : ENTRY_FLOOR_RR;
  const floorRR = strictPlan ? Math.max(1.5, managedFloor) : managedFloor;
  if (strictPlan && stop != null && tp != null && Math.abs(tp - price) + 1e-9 < floorRR * Math.abs(price - stop)) {
    return { ok: false, error: "entry_reward_below_floor (plan needs at least 1.5R)" };
  }
  const limitPx = fixedEntry ?? entryLimitPrice(side, price, stop, tp, prec, cap, floorRR);
  if (automated && (!Number.isFinite(limitPx) || limitPx <= 0 || (side === "buy" ? price > limitPx : price < limitPx))) {
    return { ok: false, error: "entry_moved_past_limit (quote beyond allowed fill)" };
  }
  if (sharedIdea && fixedEntry == null && (side === "buy" ? price > limitPx : price < limitPx)) {
    return { ok: false, error: "entry_moved_past_approved_limit" };
  }
  /*
   * THE SHAPE OF A GOLD TRADE (owner 11-02, goldRules.ts): a stop more than $15 from the entry, or a
   * GENX target nearer than the stop, is not placed — on any path (copy, follower, a member's play).
   * Judged at the price the order would actually fill at, before anything is sent.
   */
  if (isGold(canonical) && stop != null) {
    const shape = goldTradeShape(side, expectedFill(side, price, limitPx), stop, tp ?? null);
    if (!shape.ok) return { ok: false, error: shape.reason };
  }
  // For automation measure the attached bracket from the worst allowed
  // entry. A better fill can only improve its reward/risk. Never extend it
  // past the signal's published target.
  const brokerTp = (() => {
    if (sharedIdea?.preserveTarget || tp == null || stop == null || !nearTargetApplies(canonical)) return tp;
    const entryRef = automated ? limitPx : expectedFill(side, price, limitPx);
    if (entryRef == null || !(entryRef > 0)) return tp;
    const px = nearTargetPrice(side, entryRef, stop, getInstrument(canonical).pipSize, tp);
    return px == null ? tp : +px.toFixed(prec);
  })();
  let lossPerLot: number | undefined;
  if (automated) {
    if (!quote.ok || quote.data.ask == null || quote.data.bid == null || stop == null || brokerTp == null ||
        !Number.isFinite(brokerTp) || !(brokerTp > 0) || !bracketStillValid(side, limitPx, stop, brokerTp)) {
      return { ok: false, error: "entry_bracket_invalid" };
    }
    const distance = Math.abs(limitPx - stop);
    const reward = Math.abs(brokerTp - limitPx);
    const exitFloor = isGold(canonical) ? Math.max(1, managedFloor) : floorRR;
    if (!(exitFloor > 0) || !(floorRR > 0) || tp == null ||
        Math.abs(tp - limitPx) + 1e-9 < distance * floorRR || reward + 1e-9 < distance * exitFloor) {
      return { ok: false, error: "entry_reward_below_floor" };
    }
    const spread = quote.data.ask - quote.data.bid;
    const budget = MAX_SPREAD_FRACTION * Math.min(Math.abs(price - stop), reward);
    if (spread > budget + 1e-9) return { ok: false, error: "entry_spread_high (over 15% of stop or reward)" };
    // The caller supplies fixed lots for GEN FX. For percentage sizing,
    // neither a late move nor the broker minimum may increase the risk budget.
    if (risk) {
      if (![risk.equity, risk.riskPct].every(n => Number.isFinite(n) && n > 0)) return { ok: false, error: "entry_risk_invalid" };
      const sized = sizeFromRisk({ canonical, entry: limitPx, stop, ...risk, broker: tl });
      if (!sized.ok || !(sized.lots > 0)) return { ok: false, error: "entry_size_below_minimum (risk or leverage cap)" };
      qty = Math.min(qty, sized.lots);
      lossPerLot = sized.valuePerLot * sized.stopDistance;
    }
  }
  const norm = normalizeQuantity(canonical, qty, { quantityStep: tl.quantityStep, minQuantity: tl.minQuantity });
  if (!norm.ok || !(norm.qty > 0)) return { ok: false, error: "invalid_broker_quantity" };
  if (sharedIdea && norm.qty > qty + 1e-9) return { ok: false, error: "broker_minimum_exceeds_reviewed_quantity" };
  const base = {
    accountId: a.accountId, accNum: a.accNum,
    tradableInstrumentId: tl.tradableInstrumentId, routeId: tl.routeId,
    // The broker rejects IOC limits. The send deadline does not cancel
    // an accepted GTC order if the market moves in transit.
    side, type: "limit" as const, price: limitPx, qty: norm.qty, validity: "GTC" as const,
    ...(tag ? { strategyId: tag } : {}),
    ...(tag || automated ? { exactlyOnce: true } : {}),
    ...(notAfterMs != null ? { notAfterMs } : {}),
  };
  const hasBracket = stop != null || tp != null;
  const hasStop = stop != null;
  // A caller that set a deadline (GEN FX) wants the order to leave by then or not at all: it has written
  // down "an order is on its way", and a later pass will treat a long silence as an order that never left.
  // (Checked here, and again inside the broker client when the request's turn in the queue comes.)
  if (notAfterMs != null && Date.now() > notAfterMs) return { ok: false, error: "entry_deadline_passed" };
  // From here on an order may exist. Anything thrown before this point is marked "no order was sent".
  attempted?.();
  const submitAt = Date.now();
  let ord = await createOrder(a.env, a.token, { ...base, stopLoss: stop ?? null, takeProfit: brokerTp ?? null });
  const ackAt = Date.now();
  const telem = (ok: boolean, orderId: string | null, positionId: string | null, error: string | null) => { if (execContext()) recordExec({ accountId: a.accountId, bid: quote.ok ? quote.data.bid : null, ask: quote.ok ? quote.data.ask : null, quoteAt, limitPrice: limitPx ?? null, qty: norm.qty, riskPct: risk?.riskPct ?? null, equity: risk?.equity ?? null, stop: stop ?? null, target: brokerTp ?? null, submitAt, ackAt, ok, orderId, positionId, error }); };
  let note = "";
  if (!ord.ok && ord.uncertain) throw new Error("order_uncertain: " + ord.error);
  if (!ord.ok && !policy && hasBracket && /take.?profit|bracket/i.test(ord.error)) {
    // Session-closed / rollover / pre-open: the broker won't accept a protected
    // order right now. Do NOT open anything — defer and let the next tick retry
    // once the session reopens. (This is the gold 21:00–22:00 UTC window.)
    if (isSessionClosedReject(ord.error)) return { ok: false, error: ord.error, deferred: true };
    // Non-session rejection. Take-profit is the leg brokers most often restrict,
    // so retry with the STOP still attached (drop only the TP). We NEVER open a
    // position without its stop-loss — an unprotected fill defeats the risk model
    // and is catastrophic on a large account. If a stop was required and the
    // stop-only retry still fails, we skip rather than open bare.
    if (hasStop) {
      const stopOnly = await createOrder(a.env, a.token, { ...base, stopLoss: stop, takeProfit: null });
      if (!stopOnly.ok && stopOnly.uncertain) throw new Error("order_uncertain: " + stopOnly.error);
      if (stopOnly.ok) { ord = stopOnly; note = " (TP dropped — SL kept)"; }
    } else {
      const bare = await createOrder(a.env, a.token, { ...base, stopLoss: null, takeProfit: null });
      if (!bare.ok && bare.uncertain) throw new Error("order_uncertain: " + bare.error);
      if (bare.ok) { ord = bare; note = " (TP rejected — opened)"; }
    }
  }
  if (!ord.ok) { telem(false, null, null, String(ord.error).slice(0, 200)); return { ok: false, error: ord.error, deferred: isSessionClosedReject(ord.error) }; }
  // Resolve the position id for the trade-manager when the broker didn't hand one
  // back (the usual case for market orders).
  // (A labelled order — GEN FX's — takes no position from the reply itself: its caller remembers a
  //  position id as proof the order EXECUTED, and only the order's own history row can say that.)
  let positionId = tag ? null : (ord.data.positionId ?? null);
  if (!positionId && hasStop && ord.data.orderId) {
    // after the order is in: position lookup yields to other members' orders (the manager also adopts it)
    // (A labelled order's caller — GEN FX — is told a position only when the order's row says it executed.)
    try { const oid = ord.data.orderId; positionId = await withBrokerPriority("normal", () => resolveNewPositionId(a, oid, !!tag)); } catch { note += " (position correlation pending)"; }
  }

  // BELT AND BRACES (member play executes): some TradeLocker routes accept a
  // market order but silently drop its SL/TP brackets — the fill lands NAKED
  // with no error anywhere. A member's play trade must never sit unprotected,
  // so once the position resolves, explicitly (re)apply the exact same levels
  // via modifyPosition. Idempotent when the brackets did attach; the repair
  // when they didn't. Any failure is surfaced in the note, never swallowed.
  if (ensureBrackets && hasBracket && positionId) {
    try {
      const fix = await modifyPosition(a.env, a.token, a.accNum, positionId, {
        ...(stop != null ? { stopLoss: stop } : {}),
        ...(brokerTp != null ? { takeProfit: brokerTp } : {}),
      });
      // "Nothing to change" is the broker CONFIRMING the brackets are already exactly
      // where we sent them — that's a verify SUCCESS, not a failure (live 09-09: every
      // healthy fill was logging a scary "verify failed: Nothing to change" note).
      if (!fix.ok && !/nothing to change/i.test(String(fix.error))) note += ` (bracket verify failed: ${String(fix.error).slice(0, 80)} — CHECK SL/TP ON THE POSITION)`;
    } catch {
      note += " (bracket verify threw — CHECK SL/TP ON THE POSITION)";
    }
  }
  telem(true, ord.data.orderId ?? null, positionId, null);
  return { ok: true, qty: norm.qty, ...(lossPerLot != null ? { estLossAtStop: +(lossPerLot * norm.qty).toFixed(2) } : {}), orderId: ord.data.orderId ?? null, positionId, note };
}

/** Place ONE market order on the member's PRIMARY selected account (single-account
 *  path — the read-only test button and legacy callers). */
export async function placeMarketOrder(opts: {
  userId: string; symbol: string; side: "buy" | "sell"; qty: number;
  stop?: number | null; tp?: number | null; source: string;
}): Promise<PlaceOutcome> {
  const canonical = normSym(opts.symbol) || "XAUUSD";

  const fresh = await freshAccessToken(opts.userId);
  if (!fresh.ok) return { status: "error", reason: fresh.error };
  const conn = fresh.conn;
  const accountId = conn.selected_account_id;
  if (!accountId) return { status: "error", reason: "no_account_selected", environment: fresh.env };

  const admin = createAdminClient();
  const { data: acctRow } = admin
    ? await admin.from("flow_broker_accounts").select("acc_num").eq("connection_id", conn.id).eq("account_id", accountId).maybeSingle()
    : { data: null };
  const accNum = acctRow?.acc_num ? String(acctRow.acc_num) : null;
  if (!accNum) return { status: "error", reason: "no_acc_num", environment: fresh.env };

  const r = await placeOnAccount({ env: fresh.env, token: fresh.token, accNum, accountId, connId: conn.id }, canonical, opts.side, opts.qty, opts.stop, opts.tp, true);
  if (!r.ok) {
    await logEvent(opts.userId, { symbol: canonical, side: opts.side, qty: opts.qty, status: r.deferred ? "deferred" : "error", reason: `${opts.source}: ${r.error}`.slice(0, 200), account_id: accountId });
    return { status: "error", reason: r.deferred ? "Market session closed — will retry when it reopens." : r.error, environment: fresh.env };
  }
  await logEvent(opts.userId, { symbol: canonical, side: opts.side, qty: r.qty, status: "placed", reason: `${opts.source}${r.note}`.slice(0, 60), order_id: r.orderId, account_id: accountId });
  return { status: "placed", symbol: canonical, side: opts.side, qty: r.qty, orderId: r.orderId, positionId: r.positionId, environment: fresh.env, accountId };
}

/**
 * GENX FOLLOWER placement — place ONE raw market order at a FIXED lot on a SPECIFIC
 * account (identified by a pre-minted token + connId/accountId/accNum). Unlike
 * placeOnActiveAccounts this does NO risk sizing (flat qty) and NO guards. It returns
 * the broker positionId so the caller can OPTIONALLY hand the fill to the trade-manager
 * (breakeven + partials) when the account has management turned on; with management off
 * the follower simply rides the broker-held SL/TP to its outcome, untouched.
 * The caller owns dedup (one fill per signal per account).
 */
export async function placeFixedLotFollower(opts: {
  userId: string; env: TLEnv; token: string; connId: string; accountId: string; accNum: string;
  symbol: string; side: "buy" | "sell"; qty: number; stop?: number | null; tp?: number | null; source: string;
  maxEntry?: number | null;
  /** GENX followers carry the account budget through to the final broker check. */
  risk?: { equity: number; riskPct: number };
  /** The caller's own label for the order (see CreateOrderInput.strategyId). Unset for GENX. */
  tag?: string | null;
  /** Do not send the order after this moment (ms). Unset for GENX. */
  notAfterMs?: number | null;
}): Promise<{ ok: true; orderId: string | null; positionId: string | null; qty: number } | { ok: false; reason: string; deferred: boolean }> {
  const canonical = normSym(opts.symbol) || "XAUUSD";
  if (isGold(canonical) && !opts.risk) return { ok: false, reason: "entry_risk_unavailable", deferred: false };
  const r = await withBrokerPriority("critical", () => placeOnAccount(
    { env: opts.env, token: opts.token, accNum: opts.accNum, accountId: opts.accountId, connId: opts.connId },
    canonical, opts.side, opts.qty, opts.stop ?? null, opts.tp ?? null, true, // verify brackets on followers too — brokers can silently drop a leg
    opts.risk, opts.maxEntry ?? null, opts.tag ?? null, opts.notAfterMs ?? null, opts.source === "genfx" ? "genfx" : "automated",
  ));
  if (!r.ok) {
    const st = r.deferred ? "deferred" : "error";
    await logEvent(opts.userId, { symbol: canonical, side: opts.side, qty: opts.qty, status: st, reason: `${opts.source}: ${r.error}`.slice(0, 200), account_id: opts.accountId });
    return { ok: false, reason: r.error, deferred: !!r.deferred };
  }
  await logEvent(opts.userId, { symbol: canonical, side: opts.side, qty: r.qty, status: "placed", reason: `${opts.source}${r.note}`.slice(0, 60), order_id: r.orderId, account_id: opts.accountId });
  return { ok: true, orderId: r.orderId, positionId: r.positionId, qty: r.qty };
}

/** One explicit, already reserved live-stream ticket on one owned account.
 * Uses FLOW's existing broker pipe and bracket verification, while preserving
 * the host's exact structural levels. No follower or automatic management is
 * enabled by taking a shared idea. The caller owns consent and durable dedupe. */
export async function placeStreamIdeaOrder(opts: {
  userId: string; ideaId: string; account: ActiveAccount;
  symbol: string; side: "buy" | "sell"; orderType: "market" | "limit";
  entry: number; stop: number; target: number; qty: number; riskPct: number;
  limitPrice: number; tag: string; notAfterMs: number;
}): Promise<PlacedOnAccount> {
  const a = opts.account;
  if (a.equity == null || !(a.equity > 0)) return { ok: false, error: "account_equity_unavailable" };
  const result = await withBrokerPriority("normal", () => placeOnAccount(
    a, contractKey(opts.symbol), opts.side, opts.qty, opts.stop, opts.target, true,
    { equity: a.equity!, riskPct: opts.riskPct }, opts.limitPrice, opts.tag, opts.notAfterMs,
    { preserveTarget: true, ...(opts.orderType === "limit" ? { limitEntry: opts.entry } : {}) },
  ));
  await logEvent(opts.userId, {
    symbol: contractKey(opts.symbol), side: opts.side, account_id: a.accountId,
    qty: result.ok ? result.qty : opts.qty, status: result.ok ? "placed" : "error",
    // "play" keeps recovery/automation from adopting this viewer-clicked order.
    reason: `play:stream:${opts.ideaId}:${result.ok ? result.note || "accepted" : result.error}`.slice(0, 200),
    ...(result.ok ? { order_id: result.orderId } : {}), entry: opts.entry, stop: opts.stop, tp: opts.target,
  });
  return result;
}

export type AccountFill = {
  accountId: string; accNum: string; name: string | null; environment: string;
  status: "placed" | "error" | "skipped"; qty?: number; lots?: number; estLossAtStop?: number;
  orderId?: string | null; reason?: string;
};

/**
 * Risk-size and place THE SAME setup on EVERY account the member has toggled ON
 * (across all their connections), each sized to its own live equity. This is what
 * auto-run and one-tap Execute use. Returns a per-account outcome list. Billing /
 * guardrails are handled by the caller (they're per-member, not per-account).
 */
export async function placeOnActiveAccounts(opts: {
  userId: string; symbol: string; side: "buy" | "sell";
  entry: number; stop: number; tp?: number | null; riskPct: number; source: string;
  accounts?: ActiveAccount[]; // pass a pre-fetched list to avoid re-minting tokens
  /** The stop is an ABSOLUTE structural level already validated by the caller
   *  (structure-first gold path) - skip the floor/cap re-derivation entirely. */
  structuralStop?: boolean;
  /** Worst acceptable entry price (zone edge + allowed chase); null = no chase cap. */
  maxEntry?: number | null;
}): Promise<{ accounts: AccountFill[]; placed: number }> {
  const canonical = normSym(opts.symbol) || "XAUUSD";
  // Widen a too-tight signal stop to the instrument's minimum distance BEFORE sizing and
  // placing — so the position is sized off a sane stop (no ballooned lots) and the broker
  // holds a stop with room to breathe (no noise whipsaw). Same risk %, professional size.
  const stop = opts.structuralStop ? opts.stop : floorStop(canonical, opts.side, opts.entry, opts.stop);
  // TP comes from the SIGNAL'S STRUCTURE, untouched (owner 09-07: no synthetic 1:1
  // mirroring — targets are strategy, not defaults). The R:R placement floor in
  // autoExec still rejects setups whose structural target is nearer than the risk.
  const tp = opts.tp ?? null;
  // FAN-OUT SPEED (owner 09-15: "the AI needs to enter right when it's time"): the
  // per-account bracket VERIFY+REPAIR (a synchronous modifyPosition round-trip AFTER the
  // fill) was the slowest leg of the entry hot path — it ran for every account inside the
  // single-IP rate-limited fan-out window, so each verify pushed the whole tail later. For a
  // MANAGED source (GENX / FLOW auto) the order is still SUBMITTED with its SL+TP, and the
  // trade-manager now GUARANTEES both legs on its first pass (SL self-heal + TP self-heal in
  // flowManage), so the entry no longer pays for the inline verify — one fewer broker
  // round-trip per account, and the fleet fills sooner. Unmanaged member PLAYS keep the
  // inline verify, since nothing manages them after the fill.
  const verifyBracketsInline = opts.source === "play";
  const policy: EntryPolicy | undefined = isManualSource(opts.source) ? undefined : "automated";
  // RULE #1 (GENX 2.0): one automated GOLD entry at a time per broker account. The
  // reservation is atomic (Postgres advisory lock + open-position backstop) and is taken
  // per account BEFORE the order, so it closes the read-check-then-act race that let two
  // signals ~97s apart both fill one account. Gold + automated only; unmanaged member
  // plays are exempt. Fail-open (a reservation error allows the entry on the v1 guards).
  const reserveOne = canonical === "XAUUSD" && opts.source !== "play";
  const resvKey = `${opts.source}:${opts.side}:${Math.round(opts.entry)}`;
  let accts = opts.accounts ?? (await activeAccounts(opts.userId));
  const tlog = createAdminClient(); // flight-recorder handle (best-effort; null-safe below)
  const fills: AccountFill[] = [];
  // FLOW CREDITS PER TRADE (owner 09-18: "5 credits per trade"): a member pays 5 credits when GENX puts an
  // order on their account — once for the whole fire, however many accounts they run. Watching is free.
  // PAY FOR THE TRADE, NOT THE ATTEMPT (owner 09-29): nobody is charged here. This only decides who may
  // trade (an account whose member cannot pay the fee sits out, as before); the fee itself is taken
  // below, after an order is confirmed on the account — see chargePlacedFire.
  let fireGate: FireGate = { eligible: new Set(), billable: new Set() };
  if (!isManualSource(opts.source) && tlog && accts.length) {
    fireGate = await fireEligibleAccountIds(tlog, accts.map((a) => String(a.accountId)));
    for (const a of accts) if (!fireGate.eligible.has(String(a.accountId))) {
      fills.push({ accountId: a.accountId, accNum: a.accNum, name: a.name, environment: a.env, status: "skipped", reason: "flow_credits: out of credits (account paused)" });
      await logEvent(opts.userId, { symbol: canonical, side: opts.side, status: "skipped", reason: `${opts.source}: flow_credits (out of credits)`.slice(0, 60), account_id: a.accountId });
    }
    accts = accts.filter((a) => fireGate.eligible.has(String(a.accountId)));
  }
  let placed = 0;
  // ONE ACCOUNT = ONE PLACEMENT PIPELINE (owner 09-09: "when a trade is there all
  // accounts need to be ready and fired upon"). The fan-out below runs these in
  // PARALLEL across the member's broker connections — account #3 no longer waits
  // for account #1's fill+verify round-trip before its own order even leaves.
  const placeOne = async (a: ActiveAccount): Promise<void> => {
    // VISIBLE SKIPS (owner 09-17: "some users say their accounts aren't taking the trades") — every account that
    // sits a trade out now leaves a flow_auto_events row with the reason.
    if (a.equity == null) { fills.push({ accountId: a.accountId, accNum: a.accNum, name: a.name, environment: a.env, status: "skipped", reason: "no_equity" }); await logEvent(opts.userId, { symbol: canonical, side: opts.side, status: "skipped", reason: `${opts.source}: no_equity (broker did not return this account)`.slice(0, 60), account_id: a.accountId }); return; }
    if (policy && String(a.currency ?? "").toUpperCase() !== "USD") {
      const reason = "entry_requires_usd_equity";
      await logEvent(opts.userId, { symbol: canonical, side: opts.side, status: "skipped", reason: `${opts.source}: ${reason}`, account_id: a.accountId });
      fills.push({ accountId: a.accountId, accNum: a.accNum, name: a.name, environment: a.env, status: "skipped", reason });
      return;
    }
    // Each account uses its own risk setting when present.
    let acctRisk = a.riskPct != null && a.riskPct > 0 ? a.riskPct : opts.riskPct;
    // SMALL-ACCOUNT GUARDRAILS (owner 09-08): the selected % only applies when the
    // account can actually carry it — under $2,000 equity the effective risk is capped
    // at 2%, and at $600 or less it's capped at 0.5%. Automated entries sit out when even
    // the smallest tradable size exceeds that cap.
    if (a.equity < 2000) acctRisk = Math.min(acctRisk, 2);
    if (a.equity <= 600) acctRisk = Math.min(acctRisk, 0.5);
    const s = sizeFromRisk({ canonical, entry: opts.entry, stop, equity: a.equity, riskPct: acctRisk, floorToMinLot: true });
    if (!s.ok || !(s.lots > 0)) { fills.push({ accountId: a.accountId, accNum: a.accNum, name: a.name, environment: a.env, status: "skipped", reason: s.reason || "size_too_small" }); await logEvent(opts.userId, { symbol: canonical, side: opts.side, status: "skipped", reason: `${opts.source}: size_skip ${s.reason || "size_too_small"}`.slice(0, 60), account_id: a.accountId }); return; }
    // The ticket displays the minimum tradeable lot. For automation this
    // is a hard ceiling on risk, even before fetching the final quote.
    if (policy && s.estLossAtStop > s.riskAmount) {
      await logEvent(opts.userId, { symbol: canonical, side: opts.side, qty: s.lots, status: "skipped", reason: `${opts.source}: min_lot_over_risk`.slice(0, 60), account_id: a.accountId });
      fills.push({ accountId: a.accountId, accNum: a.accNum, name: a.name, environment: a.env, status: "skipped", lots: s.lots, reason: `min_lot_over_risk: $${s.estLossAtStop} at stop vs $${s.riskAmount} risk` });
      return;
    }
    const lots = Math.min(s.lots, 100); // fat-finger backstop
    const t0 = Date.now();
    // RULE #1 gate: reserve THIS account for gold before the order leaves. reserved=false
    // means it already holds (or has in-flight) an automated gold entry → skip, never stack.
    if (reserveOne) {
      /*
       * RESTING ORDERS COUNT (owner 09-24: "multiple entries on all accounts, it's supposed to be one
       * at a time"). A zone entry is a LIMIT order that can rest for hours without ever becoming a
       * position, so the reservation (60s) and the open-position check both saw an empty account and
       * let a second same-side entry through. Checked BEFORE the reservation so a blocked account
       * never takes one out and has to release it.
       */
      // The instrument list is cached per broker login, so resolving the gold id here is
      // effectively free and keeps the check exact — a resting EURUSD order must not block gold.
      const instForChk = await instrumentsFor({ env: a.env, token: a.token, accNum: a.accNum, accountId: a.accountId, connId: a.connId });
      const goldId = instForChk.ok ? (matchInstrument(canonical, instForChk.data)?.tradableInstrumentId ?? null) : null;
      const wsides = await workingEntrySides({ env: a.env, token: a.token, accNum: a.accNum, accountId: a.accountId }, goldId);
      if (workingBlocks(wsides, opts.side)) {
        /*
         * SAY WHICH IT IS (owner 09-29). An unreadable broker and a genuine resting order are not
         * the same event, and calling both "one_open_gold" told members they were already in a
         * trade when the truth was that we could not reach their account. Same skip, honest label.
         */
        const reason = wsides === null
          ? "broker_unreadable (couldn't read your orders)"
          : "one_open_gold (resting_order)";
        await logEvent(opts.userId, { symbol: canonical, side: opts.side, qty: lots, status: "skipped", reason: `${opts.source}: ${reason}`.slice(0, 60), account_id: a.accountId });
        fills.push({ accountId: a.accountId, accNum: a.accNum, name: a.name, environment: a.env, status: "skipped", lots: s.lots, reason });
        return;
      }
      // 09-22: reserved per SIDE while hedging is on, so an open SELL does not refuse a BUY.
      const resv = await reserveGold(tlog, a.accountId, canonical, resvKey, 60, opts.side);
      if (!resv.reserved) {
        await logEvent(opts.userId, { symbol: canonical, side: opts.side, qty: lots, status: "skipped", reason: `${opts.source}: one_open_gold (${resv.reason})`.slice(0, 60), account_id: a.accountId });
        fills.push({ accountId: a.accountId, accNum: a.accNum, name: a.name, environment: a.env, status: "skipped", lots: s.lots, reason: `one_open_gold (${resv.reason})` });
        return;
      }
    }
    if (tlog) await logTrade(tlog, { account_id: a.accountId, user_id: opts.userId, symbol: canonical, phase: "entry_submitted", reason: opts.source, price: opts.entry, qty: lots, detail: { side: opts.side, stop, tp: tp } });
    let r: Awaited<ReturnType<typeof placeOnAccount>>;
    try {
      // EVERY bracketed fill gets the verify+repair pass (ensureBrackets), not just
      // member plays (owner 09-08: a genx fill at 23:02 UTC landed with its submitted
      // TP silently dropped by the broker — "WHY IS THERE NO TAKE PROFIT???"). Some
      // TradeLocker routes accept the order but drop a bracket leg with no error, so
      // the SL/TP the signal promised MUST be confirmed on the broker position.
      r = await placeOnAccount({ env: a.env, token: a.token, accNum: a.accNum, accountId: a.accountId, connId: a.connId }, canonical, opts.side, lots, stop, tp, verifyBracketsInline, { equity: a.equity, riskPct: acctRisk }, opts.maxEntry ?? null, null, null, policy);
    } catch (e) {
      // The order request THREW (e.g. a network timeout AFTER the broker may already have
      // filled). Never assume it failed and never abort the rest of the fan-out — log an
      // 'uncertain' intent (with the levels) so the manager's orphan-recovery can find and
      // adopt the live position if it did fill, then move on to the next account.
      // UNKNOWN result: the order may have filled. Hold the reservation as 'unknown' — never
      // release blind, or a second signal could stack while this one is actually live.
      if (reserveOne) await markReservation(tlog, a.accountId, goldResvKey(canonical, opts.side), "unknown");
      await logEvent(opts.userId, { symbol: canonical, side: opts.side, qty: lots, status: "uncertain", reason: `${opts.source}: ${(e instanceof Error ? e.message : "order_threw")}`.slice(0, 200), account_id: a.accountId, entry: opts.entry, stop, tp: tp });
      if (tlog) await logTrade(tlog, { account_id: a.accountId, user_id: opts.userId, symbol: canonical, phase: "entry_uncertain", reason: (e instanceof Error ? e.message : "order_threw").slice(0, 80), price: opts.entry, qty: lots, detail: { latencyMs: Date.now() - t0 } });
      fills.push({ accountId: a.accountId, accNum: a.accNum, name: a.name, environment: a.env, status: "error", lots: s.lots, reason: "order_uncertain (timeout — recovery will adopt if it filled)" });
      return;
    }
    // MARGIN FALLBACK (owner 09-08: "smaller accounts aren't taking the trades because
    // of margin"). If the broker rejected the risk-sized order for insufficient margin,
    // retry ONCE at 0.01 lots — the account still takes the trade at the minimum size
    // instead of sitting out. Only fires when the original size was above the minimum;
    // an account that can't carry even 0.01 genuinely can't take the trade.
    let fallbackNote = "";
    if (!r.ok && !r.deferred && /margin/i.test(String(r.error)) && lots > 0.011) {
      if (tlog) await logTrade(tlog, { account_id: a.accountId, user_id: opts.userId, symbol: canonical, phase: "entry_submitted", reason: `${opts.source}:margin_fallback`, price: opts.entry, qty: 0.01, detail: { originalLots: lots, originalError: String(r.error).slice(0, 120) } });
      try {
        const r2 = await placeOnAccount({ env: a.env, token: a.token, accNum: a.accNum, accountId: a.accountId, connId: a.connId }, canonical, opts.side, 0.01, stop, tp, verifyBracketsInline, { equity: a.equity, riskPct: acctRisk }, opts.maxEntry ?? null, null, null, policy);
        if (r2.ok) { r = r2; fallbackNote = " · margin_fallback_0.01"; }
      } catch {
        if (reserveOne) await markReservation(tlog, a.accountId, goldResvKey(canonical, opts.side), "unknown");
        await logEvent(opts.userId, {symbol:canonical, side:opts.side, qty:0.01, status:"uncertain", reason:`${opts.source}:margin_fallback_uncertain`, account_id:a.accountId, entry:opts.entry, stop, tp});
        fills.push({accountId:a.accountId,accNum:a.accNum,name:a.name,environment:a.env,status:"error",reason:"order_uncertain:margin_fallback"});
        return;
      }
    }
    if (!r.ok) {
      // Terminal, NO fill (session-closed defer or a hard reject) → release the account so a
      // later ENTER NOW can retry. Safe: the order is confirmed not to have opened anything.
      if (reserveOne) await releaseGold(tlog, a.accountId, goldResvKey(canonical, opts.side));
      // Session-closed rejection isn't a failure — the next tick retries once the
      // market reopens. Record it as "deferred"/skipped so it doesn't spam errors.
      const st = r.deferred ? "deferred" : "error";
      await logEvent(opts.userId, { symbol: canonical, side: opts.side, qty: s.lots, status: st, reason: `${opts.source}: ${r.error}`.slice(0, 200), account_id: a.accountId });
      fills.push({ accountId: a.accountId, accNum: a.accNum, name: a.name, environment: a.env, status: r.deferred ? "skipped" : "error", lots: s.lots, reason: r.deferred ? "session_closed" : r.error });
      return;
    }
    // Placed. filled (positionId resolved) → hold the reservation until the position closes;
    // accepted/resting (no positionId yet) → keep it 'active'. An accepted order is NEVER
    // treated as a confirmed fill.
    if (reserveOne) await markReservation(tlog, a.accountId, goldResvKey(canonical, opts.side), r.positionId ? "filled" : "active", r.orderId, r.positionId);
    await logEvent(opts.userId, { symbol: canonical, side: opts.side, qty: r.qty, status: "placed", reason: `${opts.source}${r.note}${fallbackNote}`.slice(0, 60), order_id: r.orderId, account_id: a.accountId, entry: opts.entry, stop, tp: tp });
    fills.push({ accountId: a.accountId, accNum: a.accNum, name: a.name, environment: a.env, status: "placed", qty: r.qty, lots: r.qty, estLossAtStop: r.estLossAtStop ?? s.estLossAtStop, orderId: r.orderId });
    if (tlog) await logTrade(tlog, { account_id: a.accountId, user_id: opts.userId, symbol: canonical, phase: "entry_confirmed", reason: opts.source, position_id: r.positionId, price: opts.entry, qty: r.qty, detail: { latencyMs: Date.now() - t0, orderId: r.orderId, estLossAtStop: r.estLossAtStop ?? s.estLossAtStop } });
    placed += 1;
    // FLOW CREDITS PER TRADE — collected now that an order is actually on the account (owner 09-29), once
    // per member per fire however many accounts filled. Billing never undoes a fill: a fee that cannot be
    // collected pauses the member for the next fire, and this trade stands.
    if (tlog && fireGate.billable.has(opts.userId)) {
      try { await chargePlacedFire(tlog, opts.userId, resvKey, fireGate); } catch { /* billing is best-effort after the fact */ }
    }
    // Hand the fill to the trade-manager (breakeven → partial → trail). Needs a
    // positionId + a real stop; a bare/unstopped fill isn't managed. OM AI PLAYS ARE
    // NOT ENROLLED (owner directive 09-01: "OM AI plays should not be managed — only
    // the FLOW and GENX trades"): a member who taps Execute on a play runs that trade
    // themselves with the stop/TP exactly as placed; the manager never moves them.
    if (opts.source !== "play" && r.positionId && stop != null) {
      try {
        const admin = createAdminClient();
        if (admin) await admin.from("flow_managed_positions").insert({
          user_id: opts.userId, connection_id: a.connId, account_id: a.accountId, acc_num: a.accNum, environment: a.env,
          position_id: r.positionId, symbol: canonical, side: opts.side,
          entry: opts.entry, init_stop: stop, tp1: tp,
          r: Math.abs(opts.entry - stop), qty: r.qty, cur_stop: stop, best_price: opts.entry,
        });
      } catch { /* management is best-effort */ }
    }
  };
  // PARALLEL ACROSS CONNECTIONS, SERIAL WITHIN ONE (owner 09-09 "all things firing
  // faster"): TradeLocker's rate limits are per credential, so accounts sharing one
  // login stay sequential (the multi-account rate-limit incident), while separate
  // connections fire simultaneously. For the common 1-account-per-connection member
  // this makes every account's order leave at the same moment.
  const groups = new Map<string, ActiveAccount[]>();
  for (const a of accts) {
    const k = a.connId || a.accountId;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(a);
  }
  // ENTRY SPEED v2 (owner 09-17): every broker call on an automated entry runs at CRITICAL priority, so the
  // fan-out jumps ahead of the trade manager's routine reads and the warm-up in the broker request budget.
  const pri = isManualSource(opts.source) ? "normal" : "critical";
  await Promise.all([...groups.values()].map((g) => withBrokerPriority(pri, async () => { for (const a of g) await placeOne(a); })));
  return { accounts: fills, placed };
}

/**
 * Read-only diagnostics — places NO order. Confirms the connection, the matched
 * instrument + its quantity rules, a live quote (is the market open / are we
 * getting prices?), and any working orders / open positions on the account.
 * Used to explain why a test order "didn't enter."
 */
export async function probeBroker(userId: string, symbol = "XAUUSD"): Promise<Record<string, unknown>> {
  const canonical = normSym(symbol) || "XAUUSD";
  const fresh = await freshAccessToken(userId);
  if (!fresh.ok) return { ok: false, reason: fresh.error };
  const conn = fresh.conn;
  const accountId = conn.selected_account_id;
  if (!accountId) return { ok: false, reason: "no_account_selected", environment: fresh.env };

  const admin = createAdminClient();
  const { data: acctRow } = admin
    ? await admin.from("flow_broker_accounts").select("acc_num").eq("connection_id", conn.id).eq("account_id", accountId).maybeSingle()
    : { data: null };
  const accNum = acctRow?.acc_num ? String(acctRow.acc_num) : null;
  if (!accNum) return { ok: false, reason: "no_acc_num", environment: fresh.env };

  const instRes = await listInstruments(fresh.env, fresh.token, accNum, accountId);
  if (!instRes.ok) return { ok: false, reason: `instrument_list_failed: ${instRes.error}`, environment: fresh.env };
  const tl = matchInstrument(canonical, instRes.data);
  if (!tl) {
    return { ok: false, reason: `instrument_not_found: ${canonical}`, environment: fresh.env, availableSymbols: instRes.data.slice(0, 40).map((i) => i.brokerSymbol) };
  }

  const norm = normalizeQuantity(canonical, 0.01, { quantityStep: tl.quantityStep, minQuantity: tl.minQuantity });
  const quote = await getQuote(fresh.env, fresh.token, accNum, tl.tradableInstrumentId, tl.infoRouteId || tl.routeId);
  const orders = await listOrders(fresh.env, fresh.token, accNum, accountId);
  const positions = await listPositions(fresh.env, fresh.token, accNum, accountId);
  const rawRoutes = (tl.raw && typeof tl.raw === "object") ? (tl.raw as Record<string, unknown>).routes : undefined;

  return {
    ok: true,
    environment: fresh.env,
    accountId,
    accNum,
    instrument: { brokerSymbol: tl.brokerSymbol, tradableInstrumentId: tl.tradableInstrumentId, routeId: tl.routeId, infoRouteId: tl.infoRouteId, quantityStep: tl.quantityStep, minQuantity: tl.minQuantity },
    rawRoutes,
    normalizedQty: { qty: norm.qty, ok: norm.ok, reason: norm.reason },
    quote: quote.ok ? quote.data : { error: quote.error },
    orders: orders.ok ? orders.data : { error: orders.error },
    positions: positions.ok ? positions.data : { error: positions.error },
  };
}
