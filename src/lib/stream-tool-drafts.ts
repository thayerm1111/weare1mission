import { validStreamLevels, type StreamIdeaDraft } from "./stream-ideas";

type ToolDraftInput = {
  symbol: unknown;
  side: unknown;
  entry: unknown;
  stop: unknown;
  targets: unknown;
  generatedAt: unknown;
  expiresAt?: unknown;
  orderType?: unknown;
  entryCondition?: unknown;
  headline?: unknown;
};

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown, max: number) => typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max) : "";
const iso = (value: unknown): string | null => {
  const at = typeof value === "number" ? value : typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(at) && at > 100_000_000_000 && Number.isFinite(new Date(at).getTime()) ? new Date(at).toISOString() : null;
};

/** A faithful copy of displayed tool levels. Missing values are never invented and publication never grants execution. */
export function toolStreamDraft(input: ToolDraftInput): StreamIdeaDraft | null {
  const symbol = text(input.symbol, 24).replace(/\s/g, "").toUpperCase();
  const rawSide = typeof input.side === "string" ? input.side.toLowerCase() : "";
  const side = ["buy", "long"].includes(rawSide) ? "buy" : ["sell", "short"].includes(rawSide) ? "sell" : null;
  const generatedAt = iso(input.generatedAt);
  if (!side || !generatedAt || !/^[A-Z0-9._/-]{2,24}$/.test(symbol) || !Array.isArray(input.targets)) return null;
  const prices = [...input.targets];
  // Optional trailing targets are absent; a missing target between two prices is malformed.
  while (prices.length && prices.at(-1) == null) prices.pop();
  const targets = prices.slice(0, 3).map((target, index) => ({
    label: object(target) ? text(target.label, 20) || `TP${index + 1}` : `TP${index + 1}`,
    price: object(target) ? target.price : target,
  }));
  if (!validStreamLevels(side, input.entry, input.stop, targets)) return null;
  const expiresAt = input.expiresAt == null ? null : iso(input.expiresAt);
  if (input.expiresAt != null && !expiresAt) return null;
  return {
    symbol, side, entry: input.entry as number, stop: input.stop as number,
    targets: targets as StreamIdeaDraft["targets"], generatedAt,
    orderType: typeof input.orderType === "string" && input.orderType.toLowerCase() === "limit" ? "limit" : "market",
    entryCondition: text(input.entryCondition, 500) || null,
    headline: text(input.headline, 200) || `${side === "buy" ? "Buy" : "Sell"} ${symbol}`,
    ...(expiresAt ? { expiresAt } : {}),
  };
}

export function genxStreamDraft(value: unknown, options: { symbol: string; generatedAt: unknown; scalp?: boolean; label?: string }): StreamIdeaDraft | null {
  if (!object(value)) return null;
  const action = typeof value.action === "string" ? value.action : "";
  const scalp = options.scalp && object(value.scalp) ? value.scalp : null;
  if (options.scalp && !scalp) return null;
  const side = scalp?.side ?? (/(?:^|_)BUY(?:_|$)/.test(action) ? "buy" : /(?:^|_)SELL(?:_|$)/.test(action) ? "sell" : null);
  const label = options.label ?? "GenX";
  return toolStreamDraft({
    symbol: options.symbol, side, generatedAt: options.generatedAt,
    entry: scalp ? scalp.entry : value.entry, stop: scalp ? scalp.stop : value.stop_loss,
    targets: scalp ? [scalp.target] : [value.tp1, value.tp2, value.tp3],
    orderType: !scalp && action.endsWith("_LIMIT") ? "limit" : "market",
    headline: scalp ? `${label} scalp · Reference call` : `${label} · ${action.replaceAll("_", " ")}`,
    entryCondition: scalp ? scalp.reason : [action.includes("WAIT") ? "Conditional setup. " : action.endsWith("_STOP") ? "Stop-entry trigger required. " : "", value.trigger_condition].filter(Boolean).join(""),
  });
}

export function playsStreamDraft(value: unknown): StreamIdeaDraft | null {
  if (!object(value) || !object(value.signal) || value.status !== "open") return null;
  const signal = value.signal;
  const conditional = signal.status === "no_trade" || signal.gate_decision === "NO_TRADE" || signal.chased === true || value.marketClosed === true;
  return toolStreamDraft({
    symbol: value.symbol, side: signal.direction, entry: signal.entry, stop: signal.stopLoss,
    targets: signal.takeProfits, generatedAt: value.as_of ?? signal.as_of ?? value.asOf ?? value.id ?? value.createdAt,
    orderType: value.orderType,
    headline: conditional ? "OM AI Plays · Conditional reference" : signal.setup || "OM AI Plays · Reference call",
    entryCondition: [value.marketClosed === true ? "Market closed. " : "", signal.chased === true ? signal.chase_note || "Price has extended beyond the entry. " : "",
      conditional ? signal.no_trade_reason || "Wait for confirmation before considering this setup." : typeof value.orderType === "string" && value.orderType.toLowerCase() === "limit" ? "Wait for price to reach the limit entry." : "Review the entry conditions and current market before acting."].filter(Boolean).join(" "),
  });
}

export function atlasStreamDraft(value: unknown, generatedAt?: unknown): StreamIdeaDraft | null {
  if (!object(value) || value.kind === "stand_aside" || !object(value.entry) || !object(value.stop)) return null;
  return toolStreamDraft({
    symbol: value.symbol ?? value.instrument ?? "XAUUSD", side: value.side, entry: value.entry.price, stop: value.stop.price,
    targets: value.targets, generatedAt: value.at ?? generatedAt, expiresAt: value.expiresAt,
    orderType: value.entry.type,
    headline: value.headline,
    entryCondition: [value.entry.type === "stop" ? "Stop-entry trigger required. " : "", value.entry.trigger || value.entry.text].filter(Boolean).join(""),
  });
}
