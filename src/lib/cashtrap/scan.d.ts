export type BrokerPayout = { pair: string; payout: number };
export type BrokerSnapshot = { source: 'captured' | 'linked-tab'; observedAt: number };
export type BrokerCatalog = BrokerSnapshot & { pairs: BrokerPayout[] };
export type MarketDirection = 'UP' | 'DOWN' | 'WAIT';
export type MarketCandle = [number, number, number, number, number];
export type MarketAnalysis = {
  traps?: {direction: 'UP' | 'DOWN'; level: number; zone: [number,number]; score: number; confirmations: MarketAnalysis['confirmations']; setup: 'momentum' | 'reaction'}[];
  direction: MarketDirection;
  lean: MarketDirection;
  flow: 'Range' | 'Uptrend' | 'Downtrend';
  score: number;
  entry: number | null;
  zone: [number, number] | null;
  setup: 'momentum' | 'reaction' | null;
  confirmations: {name: string; vote: MarketDirection; detail: string}[];
  watch: {
    direction: 'UP' | 'DOWN'; level: number; zone: [number, number]; source: string;
    distance: number; distanceAtr: number; inside: boolean; touched: boolean; votes: number;
    missing: string[]; references: {band: number; rangeEdge: number | null}; setup?: 'momentum';
  }[];
  series: Record<'upper'|'mid'|'lower'|'ema'|'rsi'|'rsiSignal'|'k'|'d'|'dmi', (number|null)[]> & {dmiMarks: ('UP'|'DOWN'|null)[]};
};
export type MarketRecord = BrokerPayout & {
  status: 'fresh' | 'stale' | 'unavailable'; message: string; barTime: number | null;
  expiresAt: number; close: number | null; bars: MarketCandle[]; result: MarketAnalysis | null;
};
export type CashtrapScan = {
  source: 'biquote'; window: number; purchaseWindow: number; asOf: number; expiresAt: number; watchExpiresAt: number;
  scannedCount: number; freshCount: number; qualifiedCount: number; broker: BrokerSnapshot; records: MarketRecord[];
};
export function resolveBrokerCatalog(linked?: unknown, now?: number): BrokerCatalog;
export function normalizeMarketPair(value: unknown): string | null;
export function fxOpen(seconds: number): boolean;
export function getCachedMarketCandle(pair: string, window: number): Promise<MarketCandle | null>;
export function readMarketPair(pair: string): Promise<CashtrapScan | null>;
export function scanMarket(options?: {broker?: unknown}): Promise<CashtrapScan>;
/** Pass the stored, authenticated purchase receipt's original scan, never client-supplied symbols. */
export function refreshMarketWatch(initial: unknown): Promise<CashtrapScan>;
