import { STREAM_IDEA_TTL_MS, STREAM_SOURCE_MAX_AGE_MS, validStreamLevels, type StreamIdeaSource } from "./stream-ideas";

const object = (v: unknown): Record<string, unknown> => v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {};
const words = (v: unknown, max: number) => typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max) : "";
const stamp = (v: unknown) => typeof v === "number" ? v : typeof v === "string" ? Date.parse(v) : NaN;
const resolved = /^(?:win|loss|won|lost|closed|resolved|cancelled|canceled|invalidated|expired|missed|stopped|sl|tp[123])$/i;

export class StreamIdeaSourceError extends Error {}

/** Read only the administrator's persisted source row; never accept levels from a publish request. */
export function snapshotStreamSource(source: StreamIdeaSource, sourceId: string, raw: unknown, now = Date.now()) {
  const row = object(raw);
  let generated = stamp(row.created_at);
  if (source === "plays") {
    const payload = object(row.payload), signal = object(payload.signal);
    const generatedAt = stamp(payload.as_of ?? signal.as_of);
    const clientStamp = Number(payload.id ?? row.client_id);
    const original = Number.isFinite(generatedAt) ? generatedAt : Number.isFinite(clientStamp) && clientStamp > 1e12 ? clientStamp : NaN;
    if (Number.isFinite(original)) generated = Math.min(generated, original);
  }
  if (!Number.isFinite(generated) || generated > now + 30_000 || now - generated > STREAM_SOURCE_MAX_AGE_MS) {
    throw new StreamIdeaSourceError("Generate a fresh idea before sending it live.");
  }
  if (resolved.test(String(row.status)) || row.sl_hit === true || row.tp1_hit === true || row.resolved_at || Number(row.hit_tp) > 0) {
    throw new StreamIdeaSourceError("This idea has already finished. Generate a new idea to share.");
  }
  let symbol = "XAUUSD", side = "", entry: unknown, stop: unknown;
  let prices: unknown[] = [], headline = "", condition: string | null = null;
  let orderType: "market" | "limit" = "market", allowed = false, sourceExpiry = Infinity;
  if (source === "atlas") {
    const idea = object(row.idea), e = object(idea.entry), s = object(idea.stop), execute = object(idea.execute), result = object(row.result);
    if (idea.kind === "stand_aside") throw new StreamIdeaSourceError("Atlas has not generated a trade idea yet.");
    if (!["market", "limit", "stop"].includes(String(e.type))) throw new StreamIdeaSourceError("Atlas did not return a supported entry type.");
    if (result.stopped === true || Number(result.reached) > 0 || resolved.test(String(result.state))) throw new StreamIdeaSourceError("This Atlas idea has already finished. Generate a fresh idea.");
    side = String(idea.side); entry = e.price; stop = s.price;
    prices = Array.isArray(idea.targets) ? idea.targets.map(t => object(t).price) : [];
    headline = words(idea.headline, 200);
    condition = words(e.trigger || e.text, 500) || null;
    orderType = e.type === "limit" ? "limit" : "market";
    allowed = execute.now === true && e.type !== "stop" && result.canExecute !== false;
    const expiry = stamp(row.expires_at ?? idea.expiresAt);
    if (Number.isFinite(expiry)) sourceExpiry = expiry;
  } else if (source === "genx") {
    const action = String(row.action).toUpperCase();
    if (!/^(?:BUY|SELL)_(?:NOW|LIMIT)$/.test(action)) throw new StreamIdeaSourceError("GenX is still waiting for a confirmed setup.");
    side = action.startsWith("BUY") ? "buy" : "sell";
    symbol = words(row.symbol, 24).replace(/\s/g, "").toUpperCase() || symbol;
    entry = row.entry; stop = row.stop_loss;
    if (row.tp1 == null || row.tp2 == null && row.tp3 != null) throw new StreamIdeaSourceError("GenX did not return a complete target sequence.");
    prices = [row.tp1, row.tp2, row.tp3].filter(p => p != null);
    orderType = action.endsWith("LIMIT") ? "limit" : "market";
    const snapshot = object(row.market_snapshot);
    allowed = snapshot.data_status === "live";
    headline = `${side === "buy" ? "Buy" : "Sell"} ${symbol}`;
    condition = orderType === "limit" ? "Limit order at the shared entry. Wait for the pullback." : null;
  } else {
    const payload = object(row.payload), signal = object(payload.signal);
    if (signal.direction !== "LONG" && signal.direction !== "SHORT" || signal.status === "no_trade" || signal.gate_decision === "NO_TRADE"
      || signal.chased === true || resolved.test(String(payload.status)) || Number(payload.hitTp) > 0) throw new StreamIdeaSourceError("This play is not an open, confirmed setup.");
    symbol = words(payload.symbol, 24).replace(/\s/g, "").toUpperCase();
    side = signal.direction === "LONG" ? "buy" : "sell";
    entry = signal.entry; stop = signal.stopLoss;
    prices = Array.isArray(signal.takeProfits) ? signal.takeProfits : [];
    const type = String(payload.orderType).toLowerCase();
    if (type !== "market" && type !== "limit") throw new StreamIdeaSourceError("This play does not have a supported order type.");
    orderType = type;
    allowed = payload.marketClosed !== true;
    headline = words(signal.setup, 160) || `${side === "buy" ? "Buy" : "Sell"} ${symbol}`;
    condition = orderType === "limit" ? "Limit order at the shared entry. Wait for price to reach the level." : null;
  }
  const targets = prices.slice(0, 3).map((price, index) => ({ label: `TP${index + 1}`, price }));
  if (!/^[A-Z0-9._/-]{2,24}$/.test(symbol) || !validStreamLevels(side, entry, stop, targets)) {
    throw new StreamIdeaSourceError("This idea does not have a complete entry, stop loss, and correctly ordered targets.");
  }
  const expires = Math.min(now + STREAM_IDEA_TTL_MS, sourceExpiry);
  if (expires <= now) throw new StreamIdeaSourceError("This idea has expired. Generate a fresh idea before sharing.");
  return {
    source, source_id: sourceId, symbol, side, entry, stop, targets,
    order_type: orderType, entry_mode: orderType === "market" && allowed ? "market" : "conditional",
    entry_condition: condition, headline, generated_at: new Date(generated).toISOString(),
    published_at: new Date(now).toISOString(), expires_at: new Date(expires).toISOString(), revoked_at: null,
    execution_allowed: allowed,
  };
}
