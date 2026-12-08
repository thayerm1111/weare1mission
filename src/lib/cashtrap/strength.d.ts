export type CurrencyStrength = {
  window: number; asOf: number; expiresAt: number; interval: '5m'; scannedCount: number; freshCount: number;
  currencies: {currency: string; pairs: number; availablePairs: number; score: number | null}[];
};
export function readCurrencyStrength(): Promise<CurrencyStrength | null>;
