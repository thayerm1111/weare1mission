import type { GoldBar, GoldPlan, GoldSnapshot, GoldStrategy, GoldSide } from "./types";
import { GOLD_CONFIG } from "./config";

const M5 = 300_000;
const MAX_TRADES = 2_000;
const MAX_IDS = 4_000;
export type GoldPaperRisk = 0.25 | 0.5 | 1;
export type GoldPaperSettings = {
  startingEquity: number; riskPct: GoldPaperRisk; dailyLossLimitPct: 2;
  spreadUsd: number; slippageUsd: number; commissionPerLot: number; contractSize: number;
};
export type GoldPaperQuote = { price: number; at: number };
export type GoldPaperPosition = {
  id: string; planId: string; strategy: GoldStrategy; side: GoldSide; openedAt: number;
  entry: number; referenceEntry: number; sl: number; tp1: number; tp2: number; tp3: number;
  quantityLots: number; units: number; riskUsd: number; entryCostUsd: number;
  /** Forward fills within a candle need that candle reconciled before a target can be credited. */
  entryBarChecked?: boolean; pendingTargetQuoteAt?: number;
};
export type GoldPaperTrade = GoldPaperPosition & {
  closedAt: number; exit: number; pnl: number; netR: number; costUsd: number;
  outcome: "target" | "stop" | "end_of_data" | "session_exit";
  ambiguousEntryBar?: boolean; resolutionNote?: string;
};
export type GoldPaperState = {
  schemaVersion: 1; mode: "paper"; running: boolean; startedAt: number | null;
  createdAt: number; updatedAt: number; settings: GoldPaperSettings; equity: number;
  position: GoldPaperPosition | null; trades: GoldPaperTrade[];
  daily: { date: string; startEquity: number; realizedLoss: number };
  consumedPlanIds: string[]; lastProcessedBarAt: number | null; lastDecision: string;
};
const validNumber = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
const positive = (n: unknown): n is number => validNumber(n) && n > 0;
const round = (n: number, digits = 8) => Number(n.toFixed(digits));
const day = (at: number) => new Date(at).toISOString().slice(0, 10);
const sideSign = (side: GoldSide) => side === "buy" ? 1 : -1;
const entryBarVerified = (p: GoldPaperPosition) => p.openedAt % M5 === 0 || p.entryBarChecked === true;
const isStrategy = (s: unknown): s is GoldStrategy => ["london_breakout", "liquidity_sweep", "trend_continuation"].includes(String(s));

/** Model assumptions, not a broker specification. XAUUSD model uses 100 oz/lot. */
export function paperSettings(input: Partial<GoldPaperSettings> = {}): GoldPaperSettings {
  const riskPct = input.riskPct ?? 0.5;
  if (![0.25, 0.5, 1].includes(riskPct)) throw new Error("paper_risk_invalid");
  const value: GoldPaperSettings = {
    startingEquity: input.startingEquity ?? 10_000, riskPct, dailyLossLimitPct: 2,
    spreadUsd: input.spreadUsd ?? 0.30, slippageUsd: input.slippageUsd ?? 0.10,
    commissionPerLot: input.commissionPerLot ?? 7, contractSize: input.contractSize ?? 100,
  };
  if (!positive(value.startingEquity) || value.startingEquity < 100 || value.startingEquity > 10_000_000 ||
    !validNumber(value.spreadUsd) || value.spreadUsd < 0 || value.spreadUsd > 20 ||
    !validNumber(value.slippageUsd) || value.slippageUsd < 0 || value.slippageUsd > 20 ||
    !validNumber(value.commissionPerLot) || value.commissionPerLot < 0 || value.commissionPerLot > 100 ||
    !positive(value.contractSize) || value.contractSize > 10_000 ||
    (input.dailyLossLimitPct != null && input.dailyLossLimitPct !== 2)) throw new Error("paper_settings_invalid");
  return value;
}

export function createPaperState(now: number, input: Partial<GoldPaperSettings> = {}): GoldPaperState {
  if (!positive(now)) throw new Error("paper_clock_invalid");
  const settings = paperSettings(input);
  return { schemaVersion: 1, mode: "paper", running: false, startedAt: null,
    createdAt: now, updatedAt: now, settings, equity: settings.startingEquity,
    position: null, trades: [], daily: { date: day(now), startEquity: settings.startingEquity, realizedLoss: 0 },
    consumedPlanIds: [], lastProcessedBarAt: null, lastDecision: "Paper automation is paused." };
}

function validPosition(raw: unknown): raw is GoldPaperPosition {
  if (!raw || typeof raw !== "object") return false;
  const p = raw as GoldPaperPosition;
  const dir = p.side === "buy" ? 1 : p.side === "sell" ? -1 : 0;
  return dir !== 0 && typeof p.id === "string" && p.id.length > 0 && p.id.length <= 240 &&
    typeof p.planId === "string" && p.planId.length > 0 && p.planId.length <= 240 && isStrategy(p.strategy) &&
    [p.openedAt,p.entry,p.referenceEntry,p.sl,p.tp1,p.tp2,p.tp3,p.quantityLots,p.units,p.riskUsd].every(positive) &&
    validNumber(p.entryCostUsd) && p.entryCostUsd >= 0 &&
    (p.entryBarChecked === undefined || typeof p.entryBarChecked === "boolean") &&
    (p.pendingTargetQuoteAt === undefined || (positive(p.pendingTargetQuoteAt) && p.pendingTargetQuoteAt > p.openedAt)) &&
    dir * (p.entry - p.sl) > 0 && dir * (p.tp2 - p.entry) > 0 &&
    dir * (p.tp2 - p.tp1) >= 0 && dir * (p.tp3 - p.tp2) >= 0 && p.quantityLots <= 100;
}
function validTrade(raw: unknown): raw is GoldPaperTrade {
  if (!validPosition(raw)) return false;
  const t = raw as GoldPaperTrade;
  return positive(t.closedAt) && t.closedAt >= t.openedAt && positive(t.exit) &&
    validNumber(t.pnl) && validNumber(t.netR) && validNumber(t.costUsd) && t.costUsd >= 0 &&
    ["target", "stop", "end_of_data", "session_exit"].includes(t.outcome) &&
    (t.ambiguousEntryBar === undefined || typeof t.ambiguousEntryBar === "boolean") &&
    (t.resolutionNote === undefined || typeof t.resolutionNote === "string");
}

/** Refuse corrupted persisted state instead of resetting exposure or deduplication. */
export function validatePaperState(raw: unknown): GoldPaperState | null {
  try {
    if (!raw || typeof raw !== "object") return null;
    const s = raw as GoldPaperState;
    if (s.schemaVersion !== 1 || s.mode !== "paper" || typeof s.running !== "boolean" ||
      !positive(s.createdAt) || !positive(s.updatedAt) || s.updatedAt < s.createdAt ||
      (s.startedAt !== null && (!positive(s.startedAt) || s.startedAt < s.createdAt || s.startedAt > s.updatedAt)) ||
      (s.running && s.startedAt === null) || !validNumber(s.equity) ||
      !s.daily || !/^\d{4}-\d{2}-\d{2}$/.test(s.daily.date) || !validNumber(s.daily.startEquity) ||
      !validNumber(s.daily.realizedLoss) || s.daily.realizedLoss < 0 ||
      !Array.isArray(s.trades) || s.trades.length > MAX_TRADES || !s.trades.every(validTrade) ||
      !Array.isArray(s.consumedPlanIds) || s.consumedPlanIds.length > MAX_IDS ||
      !s.consumedPlanIds.every(id => typeof id === "string" && id.length > 0 && id.length <= 240) ||
      new Set(s.consumedPlanIds).size !== s.consumedPlanIds.length ||
      (s.lastProcessedBarAt !== null && (!positive(s.lastProcessedBarAt) || s.lastProcessedBarAt > s.updatedAt)) ||
      typeof s.lastDecision !== "string" || (s.position !== null && !validPosition(s.position))) return null;
    const settings = paperSettings(s.settings);
    if (Object.entries(settings).some(([key, value]) => s.settings[key as keyof GoldPaperSettings] !== value)) return null;
    if (s.position && (s.position.openedAt > s.updatedAt || (s.position.pendingTargetQuoteAt ?? 0) > s.updatedAt || !s.consumedPlanIds.includes(s.position.planId))) return null;
    if (s.trades.some(t => t.closedAt > s.updatedAt)) return null;
    return JSON.parse(JSON.stringify(s)) as GoldPaperState;
  } catch { return null; }
}

export function setPaperRunning(input: GoldPaperState, running: boolean, now: number): GoldPaperState {
  const state = validatePaperState(input);
  if (!state || !positive(now) || now < state.updatedAt) throw new Error("paper_state_invalid");
  if (running && !state.running) state.startedAt = now;
  state.running = running;
  state.updatedAt = now;
  state.lastDecision = running ? "Waiting for a new confirmed setup and a fresh quote." :
    state.position ? "New entries paused. The existing paper position remains monitored." : "Paper automation is paused.";
  return state;
}

export function validPaperBar(bar: GoldBar): boolean {
  return [bar.t,bar.o,bar.h,bar.l,bar.c].every(positive) &&
    bar.t % M5 === 0 && bar.h >= Math.max(bar.o,bar.c) && bar.l <= Math.min(bar.o,bar.c) && bar.h >= bar.l;
}

function validPlan(p: GoldPlan): boolean {
  if (!p || p.mode !== "paper" || p.symbol !== "XAUUSD" || !isStrategy(p.strategy) ||
    typeof p.id !== "string" || p.id.length === 0 || p.id.length > 240 ||
    ![p.signalAt,p.expiresAt,p.entry,p.sl,p.tp1,p.tp2,p.tp3].every(positive) || p.expiresAt <= p.signalAt) return false;
  const dir = p.side === "buy" ? 1 : p.side === "sell" ? -1 : 0;
  return dir !== 0 && dir*(p.entry-p.sl)>0 && dir*(p.tp1-p.entry)>0 &&
    dir*(p.tp2-p.tp1)>=0 && dir*(p.tp3-p.tp2)>=0;
}

/** Pure sizing/fill model shared by forward paper and replay. Never submits an order. */
export function openPaperPosition(plan: GoldPlan, mid: number, at: number, equity: number,
  remainingDailyLoss: number, settings: GoldPaperSettings): { position: GoldPaperPosition | null; reason: string } {
  if (!validPlan(plan) || !positive(mid) || !positive(at) || !positive(equity) || !positive(remainingDailyLoss))
    return { position: null, reason: "Invalid setup, quote, equity, or daily loss allowance." };
  const dir = sideSign(plan.side), entry = mid + dir*(settings.spreadUsd/2 + settings.slippageUsd);
  const stopDistance = dir*(entry-plan.sl);
  const exitStopSlippage = settings.slippageUsd;
  if (stopDistance > GOLD_CONFIG.maxStopUsd)
    return { position: null, reason: `The filled entry would put the gold stop beyond $${GOLD_CONFIG.maxStopUsd.toFixed(2)}. Skip; never resize the structural stop.` };
  if (stopDistance <= 0 || dir*(plan.tp2-entry) <= 0)
    return { position: null, reason: "Price has already crossed the stop or target." };
  if (Math.abs(mid-plan.entry) > Math.min(1, Math.abs(plan.entry-plan.sl)*0.15))
    return { position: null, reason: "Price moved beyond the setup's entry allowance." };
  const lossPerLot = (stopDistance+exitStopSlippage)*settings.contractSize+settings.commissionPerLot;
  const gainPerLot = (dir*(plan.tp2-entry)-settings.slippageUsd)*settings.contractSize-settings.commissionPerLot;
  if (gainPerLot/lossPerLot < 1.5)
    return { position: null, reason: "Modeled reward/risk is below 1.5 after spread, slippage, and commission." };
  const budget = Math.min(equity*settings.riskPct/100, remainingDailyLoss);
  const quantityLots = Math.min(100, Math.floor((budget/lossPerLot+1e-10)*100)/100);
  if (quantityLots < 0.01) return { position: null, reason: "The minimum modeled lot exceeds the remaining risk allowance." };
  const units = quantityLots*settings.contractSize;
  return { position: { id: `paper:${plan.id}`, planId: plan.id, strategy: plan.strategy,
    side: plan.side, openedAt: at, entry: round(entry), referenceEntry: mid,
    sl: plan.sl, tp1: plan.tp1, tp2: plan.tp2, tp3: plan.tp3,
    quantityLots: round(quantityLots), units: round(units), riskUsd: round(lossPerLot*quantityLots),
    entryCostUsd: round((settings.spreadUsd/2+settings.slippageUsd)*units), entryBarChecked: at % M5 === 0 },
    reason: "Opened a modeled paper position. Full exit at TP2 or the stop." };
}

export function closePaperPosition(position: GoldPaperPosition, exit: number, at: number,
  outcome: GoldPaperTrade["outcome"], settings: GoldPaperSettings,
  exitCostPerUnit = settings.spreadUsd/2+settings.slippageUsd): GoldPaperTrade {
  const commission = settings.commissionPerLot*position.quantityLots;
  const pnl = sideSign(position.side)*(exit-position.entry)*position.units-commission;
  return { ...position, closedAt: at, exit: round(exit), pnl: round(pnl),
    netR: round(pnl/position.riskUsd),
    costUsd: round(position.entryCostUsd+exitCostPerUnit*position.units+commission), outcome };
}

/**
 * OHLC cannot reveal touch order. A full post-fill bar touching both levels is a stop.
 * The overlapping entry bar is deliberately asymmetric: any stop touch is an
 * explicitly ambiguous modeled stop, even if its wick may have preceded the fill;
 * its high/low can never award a target. This may overcount losses, not profits.
 */
export function resolvePaperBar(position: GoldPaperPosition, bar: GoldBar,
  settings: GoldPaperSettings): GoldPaperTrade | null {
  if (!validPaperBar(bar) || bar.t + M5 <= position.openedAt) return null;
  const buy = position.side === "buy", half = settings.spreadUsd/2;
  const overlapsEntry = bar.t < position.openedAt;
  const stopTouched = buy ? bar.l-half <= position.sl : bar.h+half >= position.sl;
  const targetTouched = buy ? bar.h-half >= position.tp2 : bar.l+half <= position.tp2;
  if (stopTouched) {
    // The opening quote of an overlapping candle predates the fill: it cannot establish a post-fill gap.
    const exit = overlapsEntry ? position.sl+(buy?-1:1)*settings.slippageUsd :
      buy ? Math.min(position.sl,bar.o-half)-settings.slippageUsd :
        Math.max(position.sl,bar.o+half)+settings.slippageUsd;
    const trade = closePaperPosition(position,exit,bar.t+M5,"stop",settings);
    return overlapsEntry ? { ...trade, ambiguousEntryBar: true,
      resolutionNote: "The entry candle touched the stop, but its wick may have preceded entry. Conservatively scored as a modeled stop; no target is inferred from this candle's extremes." } : trade;
  }
  if (targetTouched && !overlapsEntry && entryBarVerified(position)) return closePaperPosition(position,
    position.tp2+(buy?-1:1)*settings.slippageUsd,bar.t+M5,"target",settings);
  return null;
}

function resolveQuote(position: GoldPaperPosition, quote: GoldPaperQuote,
  settings: GoldPaperSettings): GoldPaperTrade | null {
  if (quote.at <= position.openedAt) return null;
  const dir = sideSign(position.side), executable = quote.price-dir*settings.spreadUsd/2;
  if (dir*(executable-position.sl) <= 0)
    return closePaperPosition(position,executable-dir*settings.slippageUsd,quote.at,"stop",settings);
  if (dir*(executable-position.tp2) >= 0 && entryBarVerified(position))
    return closePaperPosition(position,position.tp2-dir*settings.slippageUsd,quote.at,"target",settings);
  return null;
}

function rollDay(state: GoldPaperState, at: number) {
  const current = day(at);
  if (current > state.daily.date) state.daily = { date: current, startEquity: state.equity, realizedLoss: 0 };
}
export function recordClose(state: GoldPaperState, trade: GoldPaperTrade) {
  const priorDayCorrection = day(trade.closedAt) < state.daily.date;
  rollDay(state, trade.closedAt);
  state.equity = round(state.equity+trade.pnl);
  if (priorDayCorrection) state.daily.startEquity = round(state.daily.startEquity+trade.pnl);
  else state.daily.realizedLoss = round(state.daily.realizedLoss+Math.max(0,-trade.pnl));
  state.trades.push(trade);
  state.position = null;
  state.lastDecision = `${trade.ambiguousEntryBar ? "Ambiguous entry candle conservatively scored as a paper stop" : `Paper ${trade.outcome === "target" ? "target" : trade.outcome === "session_exit" ? "session close" : "stop"} recorded`}; ${trade.pnl >= 0 ? "+" : ""}$${trade.pnl.toFixed(2)} after modeled costs.`;
  // Never silently discard the audit trail and resurrect old opportunities.
  if (state.trades.length >= MAX_TRADES) { state.running = false; state.lastDecision = "Paper journal reached its retention limit; export and archive before restarting."; }
}

/** Forward-only paper execution. Pausing blocks entries while exits keep being reconciled. */
export function advancePaper(input: GoldPaperState, update: {
  now: number; snapshot: GoldSnapshot; bars: GoldBar[]; quote?: GoldPaperQuote | null;
}): GoldPaperState {
  const state = validatePaperState(input);
  if (!state || !positive(update.now) || update.now < state.updatedAt) throw new Error("paper_state_invalid");
  const { now,snapshot,quote } = update;
  state.updatedAt = now;
  const grouped = new Map<number,GoldBar[]>();
  for (const bar of update.bars) if (validPaperBar(bar) && bar.t+M5 <= now) {
    grouped.set(bar.t,[...(grouped.get(bar.t) ?? []),bar]);
  }
  // Ambiguous duplicate timestamps are excluded, never selected opportunistically.
  const bars = [...grouped].filter(([, values]) => values.length === 1).map(([,values])=>values[0]).sort((a,b)=>a.t-b.t);
  let closed = false;
  for (const bar of bars) {
    const entryBar = state.position ? Math.floor(state.position.openedAt/M5)*M5 : null;
    const needsEntryCheck = state.position && !entryBarVerified(state.position) && bar.t === entryBar;
    if (state.lastProcessedBarAt !== null && bar.t <= state.lastProcessedBarAt && !needsEntryCheck) continue;
    if (state.position && bar.t+M5 > state.position.openedAt) {
      const trade = resolvePaperBar(state.position,bar,state.settings);
      if (trade) { recordClose(state,trade); closed = true; }
      else if (state.position) {
        if (needsEntryCheck) state.position.entryBarChecked = true;
        // Consider intervening completed bars before a target quote from a later candle.
        // The entry candle's pre-entry high/low alone is never target evidence.
        if (entryBarVerified(state.position) && state.position.pendingTargetQuoteAt && state.position.pendingTargetQuoteAt <= bar.t+M5) {
          const target = closePaperPosition(state.position,state.position.tp2-sideSign(state.position.side)*state.settings.slippageUsd,
            state.position.pendingTargetQuoteAt,"target",state.settings);
          recordClose(state,target);closed=true;
        }
      }
    }
    state.lastProcessedBarAt = Math.max(state.lastProcessedBarAt ?? bar.t,bar.t);
  }
  const quoteFresh = Boolean(quote && positive(quote.price) && positive(quote.at) && quote.at <= now && now-quote.at <= 15_000);
  if (state.position && quoteFresh) {
    const trade = resolveQuote(state.position,quote!,state.settings);
    if (trade) { recordClose(state,trade); closed = true; }
    else if (state.position && !entryBarVerified(state.position) && quote!.at > state.position.openedAt) {
      const dir = sideSign(state.position.side), executable = quote!.price-dir*state.settings.spreadUsd/2;
      if (dir*(executable-state.position.tp2) >= 0 && !state.position.pendingTargetQuoteAt)
        state.position.pendingTargetQuoteAt = quote!.at;
    }
  }
  rollDay(state,now);
  if (state.position) {
    state.lastDecision = state.position.pendingTargetQuoteAt && !entryBarVerified(state.position)
      ? "Target quote observed. Waiting for the entry candle to rule out an ambiguous stop before crediting a paper win."
      : state.running ? "Monitoring the open paper position." : "New entries paused; monitoring the open paper position.";
    return state;
  }
  if (closed) return state; // No close-and-reopen within one observation.
  if (!state.running) { state.lastDecision = "Paper automation is paused."; return state; }
  if (state.trades.length >= MAX_TRADES || state.consumedPlanIds.length >= MAX_IDS) {
    state.running = false; state.lastDecision = "Paper journal reached its retention limit; export and archive before restarting."; return state;
  }
  const remaining = state.daily.startEquity*state.settings.dailyLossLimitPct/100-state.daily.realizedLoss;
  if (remaining <= 0 || state.equity <= 0) { state.lastDecision = "Daily paper loss allowance reached. New entries wait for the next UTC day."; return state; }
  if (!snapshot || snapshot.mode !== "paper" || snapshot.symbol !== "XAUUSD" || !snapshot.health?.fresh ||
    snapshot.status === "blocked" || snapshot.news?.status !== "clear" || !snapshot.session?.marketOpen ||
    !positive(snapshot.asOf) || snapshot.asOf > now || now-snapshot.asOf > 60_000) {
    state.lastDecision = "Waiting for current market data, an open session, and a verified news calendar."; return state;
  }
  if (!quoteFresh) { state.lastDecision = "Waiting for a reference quote less than 15 seconds old."; return state; }
  const ready = snapshot.candidates.filter(c => c.status === "ready" && c.plan && validPlan(c.plan))
    .map(c=>c.plan!).filter(p=>p.signalAt >= (state.startedAt ?? now) && p.signalAt <= now &&
      p.expiresAt > now && now-p.signalAt <= M5 && quote!.at >= p.signalAt &&
      quote!.at >= (state.startedAt ?? now) && !state.consumedPlanIds.includes(p.id));
  if (!ready.length) { state.lastDecision = "Waiting for a new confirmed setup after paper activation."; return state; }
  for (const plan of ready) {
    const result = openPaperPosition(plan,quote!.price,now,state.equity,remaining,state.settings);
    state.lastDecision = result.reason;
    if (result.position) {
      state.position = result.position;
      state.consumedPlanIds.push(plan.id);
      break;
    }
  }
  return state;
}
