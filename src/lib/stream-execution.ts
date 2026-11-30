import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { contractKey, sizeFromRisk } from "@/lib/flow/sizing";
import { INSTRUMENTS } from "@/lib/flow/instruments";
import { placementRisk } from "@/lib/flow/ticketSizing";
import { goldTradeShape, GOLD_MIN_TARGET_R } from "@/lib/flow/goldRules";
import { type StreamTradeIdea, validStreamLevels } from "@/lib/stream-ideas";
import type { StreamExecutionAccount } from "@/lib/stream-execution-types";

export const STREAM_PREVIEW_TTL_MS = 45_000;
const tokenContext = "one-mission-stream-order-preview-v1\0";
const positive = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n > 0;

export class StreamExecutionError extends Error {
  constructor(message: string, readonly status = 409) { super(message); }
}

export type StreamPreviewIntent = {
  v: 1;
  userId: string;
  ideaId: string;
  sessionId: string;
  accountKey: string;
  reservationKey: string;
  fingerprint: string;
  targetIndex: number;
  ticketRiskPct: number;
  effectiveRiskPct: number;
  lots: number;
  estimatedLoss: number;
  limitPrice: number;
  expiresAt: number;
};

export function streamAccountKey(account: { connId: string; env: string; accountId: string }): string {
  return `${account.connId}:${account.env}:${account.accountId}`;
}

/** A saved login is a route to an account, not the account's identity. Two
 * connections to the same broker account must share one order reservation. */
export function streamExecutionReservationKey(account: { env: string; accountId: string }, connection: { broker: string; server: string }): string {
  return `account:${createHash("sha256").update(JSON.stringify([
    connection.broker.trim().toLowerCase(), connection.server.trim().toLowerCase(),
    account.env.toLowerCase(), account.accountId,
  ])).digest("hex")}`;
}

/** No account identity, levels, or risk can be changed after the viewer reviews them. */
export function streamIdeaFingerprint(idea: StreamTradeIdea): string {
  return createHash("sha256").update(JSON.stringify([
    idea.id, idea.sessionId, idea.symbol, idea.side, idea.entry, idea.stop, idea.targets,
    idea.orderType, idea.entryMode, idea.executionAllowed, idea.expiresAt, idea.revokedAt,
  ])).digest("hex");
}

export function signStreamPreview(intent: StreamPreviewIntent, secret: string): string {
  if (!secret) throw new StreamExecutionError("Order review is temporarily unavailable.", 503);
  const body = Buffer.from(JSON.stringify(intent)).toString("base64url");
  const sig = createHmac("sha256", secret).update(tokenContext + body).digest("base64url");
  return `${body}.${sig}`;
}

export function readStreamPreview(token: unknown, secret: string, userId: string, ideaId: string, now = Date.now()): StreamPreviewIntent {
  const fail = () => { throw new StreamExecutionError("Review this trade again before confirming it."); };
  if (typeof token !== "string" || token.length > 2400 || !secret) return fail();
  const [body, sig, extra] = token.split(".");
  if (!body || !sig || extra || !/^[A-Za-z0-9_-]+$/.test(body) || !/^[A-Za-z0-9_-]+$/.test(sig)) return fail();
  const given = Buffer.from(sig, "base64url");
  const wanted = createHmac("sha256", secret).update(tokenContext + body).digest();
  if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) return fail();
  let value: StreamPreviewIntent;
  try { value = JSON.parse(Buffer.from(body, "base64url").toString("utf8")); } catch { return fail(); }
  if (!value || value.v !== 1 || value.userId !== userId || value.ideaId !== ideaId
    || typeof value.sessionId !== "string" || typeof value.accountKey !== "string" || value.accountKey.length > 160
    || typeof value.reservationKey !== "string" || !/^account:[a-f0-9]{64}$/.test(value.reservationKey)
    || typeof value.fingerprint !== "string" || !/^[a-f0-9]{64}$/.test(value.fingerprint)
    || !Number.isInteger(value.targetIndex) || value.targetIndex < 0 || value.targetIndex > 2
    || !positive(value.ticketRiskPct) || value.ticketRiskPct > 5
    || !positive(value.effectiveRiskPct) || value.effectiveRiskPct > 5
    || !positive(value.lots) || value.lots > 100 || !positive(value.estimatedLoss) || !positive(value.limitPrice)
    || !Number.isFinite(value.expiresAt) || value.expiresAt <= now || value.expiresAt > now + STREAM_PREVIEW_TTL_MS + 1000) return fail();
  return value;
}

export function validateStreamIdeaForExecution(idea: StreamTradeIdea, liveSessionId: string | null, latestIdeaId: string | null, now = Date.now()): void {
  if (!liveSessionId || liveSessionId !== idea.sessionId) throw new StreamExecutionError("This live session has ended. The trade details remain available to copy.");
  if (latestIdeaId !== idea.id || idea.revokedAt) throw new StreamExecutionError("The host has replaced or withdrawn this idea. Open the latest live idea.");
  if (!(Date.parse(idea.expiresAt) > now)) throw new StreamExecutionError("This idea has expired. Wait for a fresh idea from the host.");
  if (!idea.executionAllowed) throw new StreamExecutionError("This idea is for reference until its entry conditions are confirmed.");
  if (!validStreamLevels(idea.side, idea.entry, idea.stop, idea.targets)) throw new StreamExecutionError("This idea does not have valid trade levels.");
}

export type StreamOrderPlan = {
  symbol: string; side: "buy" | "sell"; orderType: "market" | "limit";
  entry: number; stop: number; target: number; targetIndex: number;
  livePrice: number; limitPrice: number; lots: number; riskPct: number;
  estimatedLoss: number; ticketRiskPct: number; ownRisk: boolean;
};

type PlanAccount = { equity: number | null; currency: string | null; riskPct?: number | null };

/** These instruments have established FLOW contract sizing. A cross-currency
 * contract needs an explicit conversion rate; guessing from its own price is
 * unsafe, so unsupported pairs remain copyable rather than silently mis-sized. */
export function streamExecutionSupportsSymbol(symbol: string): boolean {
  const key = contractKey(symbol);
  return Object.hasOwn(INSTRUMENTS, key) && key !== "GBPJPY";
}

export function planStreamOrder(idea: StreamTradeIdea, account: PlanAccount, livePrice: number | null, targetIndex: number, ticketRiskPct: number): StreamOrderPlan {
  const symbol = contractKey(idea.symbol);
  if (!streamExecutionSupportsSymbol(symbol)) throw new StreamExecutionError("This market is available to copy. Direct execution is not configured for its contract sizing.");
  if (account.currency?.toUpperCase() !== "USD") throw new StreamExecutionError("Direct execution currently needs a USD-denominated account. You can copy these levels into your broker.");
  if (!positive(account.equity)) throw new StreamExecutionError("Your broker did not return a current account balance. Refresh your FLOW connection.");
  if (!positive(livePrice)) throw new StreamExecutionError("A live broker quote is unavailable. No order was sent.");
  if (!Number.isInteger(targetIndex) || targetIndex < 0 || targetIndex >= idea.targets.length) throw new StreamExecutionError("Choose one of this idea's take-profit levels.", 400);
  if (!positive(ticketRiskPct) || ticketRiskPct < 0.1 || ticketRiskPct > 5) throw new StreamExecutionError("Choose a risk percentage from 0.1% to 5%.", 400);
  const ownRisk = positive(account.riskPct);
  const wantedRisk = ownRisk ? account.riskPct! : ticketRiskPct;
  if (!(wantedRisk >= 0.1 && wantedRisk <= 5)) throw new StreamExecutionError("Set this account's FLOW risk between 0.1% and 5% before taking a live idea.");
  const riskPct = placementRisk(account.riskPct, ticketRiskPct, account.equity);
  const { entry, stop, side } = idea;
  const target = idea.targets[targetIndex].price;
  if (!validStreamLevels(side, entry, stop, [idea.targets[targetIndex]])) throw new StreamExecutionError("The trade's stop or take profit is invalid.");
  const precision = INSTRUMENTS[symbol].pricePrecision;
  // Shared digits are an immutable contract. Refuse an unrepresentable price
  // rather than invisibly round the host's stop, target, or pending entry.
  for (const level of [entry, stop, target]) {
    if (Math.abs(level - Number(level.toFixed(precision))) > 1e-8) throw new StreamExecutionError("These levels need broker precision adjustment. Copy the idea and review it in your broker.");
  }
  const sign = side === "buy" ? 1 : -1;
  const originalRisk = (entry - stop) * sign;
  const floorRR = symbol === "XAUUSD" ? GOLD_MIN_TARGET_R : 0.8;
  let limitPrice: number;
  if (idea.orderType === "limit") {
    if ((livePrice - entry) * sign <= 0) throw new StreamExecutionError("Price has already reached this limit entry. Wait for the host to share a fresh idea.");
    if ((target - livePrice) * sign <= 0) throw new StreamExecutionError("Price has already reached this target. This idea is no longer available to execute.");
    limitPrice = entry;
  } else {
    if ((livePrice - stop) * sign <= 0 || (target - livePrice) * sign <= 0) throw new StreamExecutionError("Price has already crossed this idea's stop or target. No order was sent.");
    const maxChase = symbol === "XAUUSD" ? 1 : originalRisk * 0.25;
    const chaseCap = entry + sign * maxChase;
    const rrCap = (target + floorRR * stop) / (1 + floorRR);
    const raw = side === "buy" ? Math.min(chaseCap, rrCap) : Math.max(chaseCap, rrCap);
    const grid = 10 ** precision;
    limitPrice = (side === "buy" ? Math.floor(raw * grid) : Math.ceil(raw * grid)) / grid;
    if ((livePrice - limitPrice) * sign > 1e-8) throw new StreamExecutionError("Price has moved beyond this idea's entry range. No order was sent.");
  }
  const riskDistance = (limitPrice - stop) * sign;
  const rewardDistance = (target - limitPrice) * sign;
  if (!(riskDistance > 0) || rewardDistance + 1e-8 < riskDistance * floorRR) throw new StreamExecutionError("The selected target no longer meets FLOW's entry checks.");
  if (symbol === "XAUUSD") {
    const shape = goldTradeShape(side, limitPrice, stop, target);
    if (!shape.ok) throw new StreamExecutionError("This gold entry no longer meets FLOW's stop-distance and target checks.");
  }
  // Size at the WORST approved fill, so a small quote movement cannot increase
  // the risk the viewer has just reviewed. Existing small-account caps apply.
  const size = sizeFromRisk({ canonical: symbol, entry: limitPrice, stop, equity: account.equity, riskPct, floorToMinLot: false });
  if (!size.ok || !positive(size.lots) || size.lots > 100 || !positive(size.estLossAtStop)) throw new StreamExecutionError("The broker's minimum size cannot fit this trade within your account risk. No order was sent.");
  const actualRiskPct = size.estLossAtStop / account.equity * 100;
  if (actualRiskPct > riskPct + 0.01 || actualRiskPct > 5) throw new StreamExecutionError("The broker's minimum size exceeds your reviewed risk. Use a smaller size or a different account.");
  return { symbol, side, orderType: idea.orderType, entry, stop, target, targetIndex, livePrice, limitPrice,
    lots: size.lots, riskPct, estimatedLoss: size.estLossAtStop, ticketRiskPct, ownRisk };
}

export function safeStreamAccount(account: { connId: string; env: "live" | "demo"; accountId: string; name: string | null; currency: string | null; equity: number | null; riskPct?: number | null }, defaultRisk: number): StreamExecutionAccount {
  const wanted = positive(account.riskPct) ? account.riskPct : defaultRisk;
  return {
    key: streamAccountKey(account), name: account.name || "TradeLocker",
    masked: `••••${account.accountId.slice(-4)}`, environment: account.env,
    currency: account.currency || "USD", riskPct: positive(account.equity) ? placementRisk(account.riskPct, defaultRisk, account.equity) : wanted,
    ownRisk: positive(account.riskPct),
  };
}
