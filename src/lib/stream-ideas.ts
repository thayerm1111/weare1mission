/** The public, immutable snapshot of one idea deliberately shared by an administrator. */
export type StreamIdeaSource = "atlas" | "genx" | "plays" | "genfx" | "strata" | "pulse" | "scanner"
  | "ghost" | "xghost" | "market-command" | "nitrous" | "gold" | "flow" | "manual";
export type SavedStreamIdeaSource = "atlas" | "genx" | "plays" | "genfx";

/** An explicit host publication from a tool result or the personal-call composer. */
export type StreamIdeaDraft = {
  symbol: string;
  side: "buy" | "sell";
  entry: number;
  stop: number;
  targets: { label: string; price: number }[];
  orderType?: "market" | "limit";
  entryCondition?: string | null;
  headline?: string;
  generatedAt: string;
  expiresAt?: string;
};
export type StreamTradeIdea = {
  id: string;
  sessionId: string;
  source: StreamIdeaSource;
  sourceId: string;
  symbol: string;
  side: "buy" | "sell";
  entry: number;
  stop: number;
  targets: { label: string; price: number }[];
  orderType: "market" | "limit";
  entryMode: "market" | "conditional";
  entryCondition: string | null;
  headline: string;
  generatedAt: string;
  publishedAt: string;
  expiresAt: string;
  revokedAt: string | null;
  executionAllowed: boolean;
};

export const STREAM_IDEA_LABELS: Record<StreamIdeaSource, string> = {
  atlas: "Atlas", genx: "GenX", plays: "OM AI Plays", genfx: "GenX FX", strata: "Strata",
  pulse: "Market Pulse", scanner: "Strategy Scanner", ghost: "MFX Ghost", xghost: "XGhost",
  "market-command": "Market Command", nitrous: "Nitrous", gold: "Gold Automation", flow: "Flow", manual: "Personal Call",
};
export const STREAM_IDEA_TTL_MS = 15 * 60_000;
export const STREAM_SOURCE_MAX_AGE_MS = 30 * 60_000;
export const STREAM_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const STREAM_SOURCE_ID = /^[a-zA-Z0-9:_.-]{1,100}$/;

const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const positive = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0 && v < 1e15;
const date = (v: unknown): v is string => typeof v === "string" && Number.isFinite(Date.parse(v));
export const streamIdeaSource = (v: unknown): v is StreamIdeaSource => typeof v === "string" && Object.hasOwn(STREAM_IDEA_LABELS, v);
export const savedStreamIdeaSource = (v: unknown): v is SavedStreamIdeaSource => v === "atlas" || v === "genx" || v === "plays" || v === "genfx";

export function validStreamLevels(side: unknown, entry: unknown, stop: unknown, targets: unknown): boolean {
  if ((side !== "buy" && side !== "sell") || !positive(entry) || !positive(stop)
    || !Array.isArray(targets) || targets.length < 1 || targets.length > 3) return false;
  const sign = side === "buy" ? 1 : -1;
  if ((entry - stop) * sign <= 0) return false;
  let previous = entry;
  for (const target of targets) {
    if (!object(target) || !positive(target.price) || typeof target.label !== "string" || target.label.length > 20
      || (target.price - previous) * sign <= 0) return false;
    previous = target.price;
  }
  return true;
}

/** Fail closed on malformed database rows before displaying or executing them. */
export function streamIdeaFromRow(row: unknown): StreamTradeIdea | null {
  if (!object(row) || typeof row.id !== "string" || !STREAM_UUID.test(row.id)
    || typeof row.session_id !== "string" || !STREAM_UUID.test(row.session_id)
    || !streamIdeaSource(row.source) || typeof row.source_id !== "string" || !STREAM_SOURCE_ID.test(row.source_id)
    || typeof row.symbol !== "string" || !/^[A-Z0-9._/-]{2,24}$/.test(row.symbol)
    || !validStreamLevels(row.side, row.entry, row.stop, row.targets)
    || (row.order_type !== "market" && row.order_type !== "limit")
    || (row.entry_mode !== "market" && row.entry_mode !== "conditional")
    || !(row.entry_condition === null || typeof row.entry_condition === "string" && row.entry_condition.length <= 500)
    || typeof row.headline !== "string" || row.headline.length > 200
    || !date(row.generated_at) || !date(row.published_at) || !date(row.expires_at)
    || !(row.revoked_at === null || date(row.revoked_at)) || typeof row.execution_allowed !== "boolean"
    || !savedStreamIdeaSource(row.source) && row.execution_allowed) return null;
  return {
    id: row.id, sessionId: row.session_id, source: row.source, sourceId: row.source_id, symbol: row.symbol,
    side: row.side as StreamTradeIdea["side"], entry: row.entry as number, stop: row.stop as number,
    targets: row.targets as StreamTradeIdea["targets"], orderType: row.order_type, entryMode: row.entry_mode,
    entryCondition: row.entry_condition as string | null, headline: row.headline,
    generatedAt: row.generated_at, publishedAt: row.published_at, expiresAt: row.expires_at,
    revokedAt: row.revoked_at as string | null, executionAllowed: row.execution_allowed,
  };
}

export function streamIdeaIsAvailable(idea: StreamTradeIdea, sessionId: string | null, now = Date.now()): boolean {
  return idea.sessionId === sessionId && !idea.revokedAt && Date.parse(idea.expiresAt) > now;
}

/** Copy raw price digits, without locale separators or rounding the engine's levels. */
export function streamIdeaText(idea: StreamTradeIdea): string {
  return [
    `${STREAM_IDEA_LABELS[idea.source]} · ${idea.symbol} · ${idea.side.toUpperCase()}`,
    `${idea.orderType === "limit" ? "Limit entry" : "Reference entry"}: ${idea.entry}`,
    `Stop loss: ${idea.stop}`,
    ...idea.targets.map(target => `${target.label}: ${target.price}`),
    ...(idea.entryCondition ? [idea.entryCondition] : []),
  ].join("\n");
}
