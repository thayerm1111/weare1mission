import type { StrataState } from "./feed";
import { generatePossibleEntry, type GeneratedOpportunity } from "./generate";

export type StrataPresentation = {
  liveIdea: GeneratedOpportunity;
  presentationExpiresAt: number;
  readyQuoteWindow: { setupId: string; min: number; max: number } | null;
};

/**
 * Runs only behind the member-authorized STRATA endpoints. The browser receives
 * a computed watch plan and quote bounds, never the scenario-generation rules.
 * Quote bounds let a newer live tick update the display without moving analysis
 * or execution into the browser.
 */
export function strataPresentation(state: StrataState, generatedAt = Date.now()): StrataPresentation {
  const input = {
    analysis: state.analysis, bars: state.candles, price: state.price,
    generatedAt, marketOpen: !state.marketClosed,
    quoteFresh: state.quoteSource === "stream", dataStale: state.dataStale,
  };
  const liveIdea = generatePossibleEntry(input);
  const primary = state.analysis.primary;
  // Ask the unchanged engine whether this setup qualifies at its own entry.
  // Freshness and distance of each later quote are display checks on the client.
  const qualifiesAtEntry = primary?.entry != null &&
    generatePossibleEntry({ ...input, price: primary.entry, quoteFresh: true }).tier === "ready";
  return {
    liveIdea,
    presentationExpiresAt: state.analysis.asOf + 900_000 + 35 * 60_000,
    readyQuoteWindow: qualifiesAtEntry && primary?.entry != null ? {
      setupId: primary.id,
      min: primary.entry - state.analysis.atr * .4,
      max: primary.entry + state.analysis.atr * .4,
    } : null,
  };
}
