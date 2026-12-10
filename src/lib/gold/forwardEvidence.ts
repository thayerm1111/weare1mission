import { validatePaperState } from "./paper";

/**
 * Aggregate one forward journal, independent of Telegram delivery. A second
 * charge for recorded costs holds trade selection, sizes and fills constant.
 * This diagnostic never enables broker access or changes the journal.
 */
export function forwardEvidence(raw: unknown) {
  const state = validatePaperState(raw);
  if (!state) return null;
  const {trades, settings, position, consumedPlanIds} = state;
  // A missing or repeated fill would bias both expectancy and drawdown.
  const plans = new Set(consumedPlanIds);
  if (position && !plans.delete(position.planId)) return null;
  let equity = settings.startingEquity, peak = equity, drawdown = 0;
  let gain = 0, loss = 0, totalR = 0, costs = 0, wins = 0, ambiguous = 0;
  let previous = state.createdAt;
  const days = new Set<number>();
  for (const t of trades) {
    if (!plans.delete(t.planId) || t.openedAt < previous || t.outcome === "end_of_data") return null;
    previous = t.closedAt;
    days.add(Math.floor(t.openedAt / 86_400_000));
    if (t.pnl > 0) { gain += t.pnl; wins++; }
    else loss -= t.pnl;
    totalR += t.netR;
    costs += t.costUsd;
    if (t.ambiguousEntryBar) ambiguous++;
    equity += t.pnl;
    peak = Math.max(peak, equity);
    drawdown = Math.max(drawdown, (peak - equity) / peak);
  }
  if (plans.size || (position && position.openedAt < previous) ||
      Math.abs(state.equity - equity) > 0.0001 ||
      ![gain,loss,totalR,costs,equity,drawdown].every(Number.isFinite)) return null;
  const count = trades.length, net = gain - loss;
  return {
    since:state.createdAt, running:state.running, open:position?.side ?? null,
    count, wins, days:days.size, ambiguous,
    netUsd:count ? net : null,
    meanR:count ? totalR / count : null,
    profitFactor:loss > 0 ? gain / loss : null,
    maxDrawdownPct:count ? drawdown * 100 : null,
    doubleCostNetUsd:count ? net - costs : null,
  };
}

export type ForwardEvidence = NonNullable<ReturnType<typeof forwardEvidence>>;
