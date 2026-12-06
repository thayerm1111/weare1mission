import type { GoldAnalyzeInput, GoldConfig, GoldTimeframe } from "./types";

export const GOLD_TIMEFRAMES: GoldTimeframe[] = ["m5", "m15", "h1", "h4"];
export const GOLD_FRAME_MS: Record<GoldTimeframe, number> = {
  m5: 300_000, m15: 900_000, h1: 3_600_000, h4: 14_400_000,
};
export const GOLD_CONFIG: GoldConfig = {
  version: "om-gold-paper-v1",
  atrPeriod: 14, swingLeft: 2, swingRight: 2,
  minBars: { m5: 40, m15: 32, h1: 32, h4: 24 },
  staleAfterMs: { m5: 420_000, m15: 1_020_000, h1: 3_720_000, h4: 14_520_000 },
  minStopUsd: 1, maxStopUsd: 15, stopAtrBuffer: 0.2,
  minBufferUsd: 0.15, minFvgAtr: 0.1, equalLevelAtr: 0.12,
  minRewardRisk: 2, maxEntryDriftAtr: 0.5, planLifetimeMs: 300_000,
  newsBufferMs: 900_000, newsMaxAgeMs: 1_800_000,
};

/** A bad configuration fails explicitly rather than silently weakening a trading rule. */
export function goldConfig(input?: GoldAnalyzeInput["config"]): GoldConfig {
  const cfg: GoldConfig = { ...GOLD_CONFIG, ...input,
    minBars: { ...GOLD_CONFIG.minBars, ...input?.minBars },
    staleAfterMs: { ...GOLD_CONFIG.staleAfterMs, ...input?.staleAfterMs } };
  const numeric: Array<keyof GoldConfig> = ["atrPeriod", "swingLeft", "swingRight", "minStopUsd", "maxStopUsd", "stopAtrBuffer", "minBufferUsd", "minFvgAtr", "equalLevelAtr", "minRewardRisk", "maxEntryDriftAtr", "planLifetimeMs", "newsBufferMs", "newsMaxAgeMs"];
  if (!cfg.version || numeric.some(k => typeof cfg[k] !== "number" || !Number.isFinite(cfg[k]) || Number(cfg[k]) <= 0)
    || [cfg.atrPeriod, cfg.swingLeft, cfg.swingRight].some(v => !Number.isInteger(v))
    || cfg.maxStopUsd < cfg.minStopUsd || cfg.minRewardRisk < 2
    || GOLD_TIMEFRAMES.some(tf => !Number.isInteger(cfg.minBars[tf]) || cfg.minBars[tf] < cfg.atrPeriod + 2
      || !Number.isFinite(cfg.staleAfterMs[tf]) || cfg.staleAfterMs[tf] <= 0)) {
    throw new Error("Invalid Gold research configuration.");
  }
  return cfg;
}
