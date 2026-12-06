/** Deterministic, read-only XAUUSD research. All timestamps are UTC epoch milliseconds. */
export type GoldTimeframe = "m5" | "m15" | "h1" | "h4";
export type GoldSide = "buy" | "sell";
export type GoldBias = "bullish" | "bearish" | "range" | "unknown";
export type GoldStrategy = "london_breakout" | "liquidity_sweep" | "trend_continuation";
export type GoldBar = { t: number; o: number; h: number; l: number; c: number };
export type GoldNewsEvent = { id: string; title: string; currency: string; impact: "high" | "medium" | "low" | "unknown"; at: number };
export type GoldNewsInput = {
  available: boolean; checkedAt: number | null; events: GoldNewsEvent[];
  /** Explicit provider coverage is required to interpret an empty event list as clear. */
  coverageStart?: number | null; coverageEnd?: number | null; source?: string;
};
export type GoldMacroFeed = {
  status: "observed" | "cached" | "unavailable";
  source: string; sourceUrl: string; checkedAt: number | null; error?: string | null;
};
export type GoldMacro = {
  /** Legacy field: last source check, not the date of either observation. */
  available: boolean; observedAt: number | null; source?: string;
  dollarIndex?: number | null; realYield10y?: number | null; note?: string;
  dollarIndexAt?: number | null; realYieldAt?: number | null;
  dollarIndexFeed?: GoldMacroFeed; realYieldFeed?: GoldMacroFeed;
};
export type GoldRule = { id: string; label: string; passed: boolean; detail: string };
export type GoldSwing = {
  kind: "high" | "low"; label: "HH" | "LH" | "HL" | "LL" | "EQH" | "EQL" | "H" | "L";
  price: number; at: number; knownAt: number;
};
export type GoldStructureEvent = {
  kind: "BOS" | "CHoCH"; side: GoldSide; level: number; at: number; pivotAt: number;
};
export type GoldStructure = {
  timeframe: GoldTimeframe; bias: GoldBias; atr: number | null;
  bars: number; lastClosedAt: number | null; fresh: boolean;
  swings: GoldSwing[]; events: GoldStructureEvent[];
  rangeHigh: number | null; rangeLow: number | null; equilibrium: number | null;
  summary: string;
};
export type GoldZone = {
  id: string; kind: "fvg" | "order_block"; timeframe: GoldTimeframe; side: GoldSide;
  low: number; high: number; createdAt: number; originAt: number;
  status: "untouched" | "touched"; explanation: string;
};
export type GoldLiquidityLevel = {
  id: string; kind: "previous_day_high" | "previous_day_low" | "asia_high" | "asia_low" | "equal_highs" | "equal_lows";
  side: "above" | "below"; price: number; knownAt: number; touches: number; label: string;
};
export type GoldSession = {
  marketOpen: boolean; londonEntryWindow: boolean; asiaRangeComplete: boolean;
  londonLocalTime: string; newYorkLocalTime: string; utcDate: string;
  active: string[]; explanation: string;
};
export type GoldNewsState = {
  status: "clear" | "blocked" | "unavailable" | "stale";
  checkedAt: number | null; source: string | null; events: GoldNewsEvent[];
  blockingEvents: GoldNewsEvent[]; reason: string;
};
export type GoldPlan = {
  id: string; strategy: GoldStrategy; side: GoldSide; symbol: "XAUUSD";
  mode: "paper"; signalAt: number; expiresAt: number;
  entry: number; sl: number; tp1: number; tp2: number; tp3: number;
  /** rewardRisk is the proposed gross ratio at TP2; execution costs are assessed separately. */
  riskPerUnit: number; rewardRisk: number; targetBasis: string;
  referenceLevel: number; invalidation: string;
};
export type GoldCandidate = {
  strategy: GoldStrategy; label: string; status: "ready" | "waiting" | "blocked";
  side: GoldSide | null; rules: GoldRule[]; reasons: string[]; plan: GoldPlan | null;
};
export type GoldConfig = {
  version: string; atrPeriod: number; swingLeft: number; swingRight: number;
  minBars: Record<GoldTimeframe, number>; staleAfterMs: Record<GoldTimeframe, number>;
  minStopUsd: number; maxStopUsd: number; stopAtrBuffer: number;
  minBufferUsd: number; minFvgAtr: number; equalLevelAtr: number;
  minRewardRisk: number; maxEntryDriftAtr: number; planLifetimeMs: number;
  newsBufferMs: number; newsMaxAgeMs: number;
};
export type GoldAnalyzeInput = {
  now: number; frames: Record<GoldTimeframe, GoldBar[]>; news: GoldNewsInput;
  macro?: GoldMacro; config?: Partial<Omit<GoldConfig, "minBars" | "staleAfterMs">> & {
    minBars?: Partial<Record<GoldTimeframe, number>>;
    staleAfterMs?: Partial<Record<GoldTimeframe, number>>;
  };
};
export type GoldSnapshot = {
  version: string; symbol: "XAUUSD"; asOf: number; mode: "paper";
  status: "ready" | "waiting" | "blocked"; price: number | null; priceAt: number | null;
  overallBias: GoldBias; health: { fresh: boolean; blockers: string[]; warnings: string[] };
  structures: Record<GoldTimeframe, GoldStructure>; zones: GoldZone[];
  liquidity: GoldLiquidityLevel[]; session: GoldSession; news: GoldNewsState;
  macro: GoldMacro; candidates: GoldCandidate[];
  methodology: string[];
};
