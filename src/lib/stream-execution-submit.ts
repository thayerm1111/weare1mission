import type { StreamExecutionResult } from "@/lib/stream-execution-types";

type BrokerResult = { ok: true; orderId: string | null; positionId: string | null; qty: number; note: string }
  | { ok: false; error: string; deferred?: boolean };

export type StreamSubmissionPort = {
  /** Atomically insert unique (idea, member, account). Null means already reserved. */
  reserve(): Promise<{ id: string } | null>;
  existing(): Promise<StreamExecutionResult | null>;
  send(receiptId: string): Promise<BrokerResult>;
  finish(receiptId: string, state: "placed" | "pending" | "refused" | "uncertain", result: StreamExecutionResult): Promise<void>;
};

/** A durable reservation is never released after attempting an order. In
 * particular, a timeout is not permission to send the same trade again. */
export async function submitStreamIdeaOnce(port: StreamSubmissionPort, accountKey: string): Promise<StreamExecutionResult> {
  const pending = (message = "This order is being checked. Open your TradeLocker account to verify its status; it will not be sent again."): StreamExecutionResult => ({ ok: false, status: "pending", message, accountKey });
  const reservation = await port.reserve();
  if (!reservation) return await port.existing() ?? pending();
  let body: StreamExecutionResult;
  let state: "placed" | "pending" | "refused" | "uncertain";
  try {
    const result = await port.send(reservation.id);
    if (!result.ok) {
      state = "refused";
      body = { ok: false, status: "refused", accountKey,
        message: result.deferred ? "The broker's market session is closed. No order was accepted." : `The broker did not accept this order: ${result.error}` };
    } else {
      state = result.positionId ? "placed" : "pending";
      body = { ok: true, status: state, accountKey, orderId: result.orderId, lots: result.qty,
        message: result.positionId ? "The broker confirmed your trade. Manage it in FLOW." : "The broker accepted your limit order. It may remain pending until price reaches it. Manage or cancel it in your TradeLocker account." };
      if (result.note) body.message += ` ${result.note}`;
    }
  } catch (error) {
    const definitelyNotSent = !!error && typeof error === "object" && "noOrderSent" in error && error.noOrderSent === true;
    state = definitelyNotSent ? "refused" : "uncertain";
    body = definitelyNotSent
      ? { ok: false, status: "refused", accountKey, message: "userMessage" in error && typeof error.userMessage === "string"
        ? error.userMessage : "The broker connection failed before sending an order. No order was sent." }
      : pending("The broker has not confirmed the outcome. Check your TradeLocker account before taking any further action; this order will not be sent again.");
  }
  try { await port.finish(reservation.id, state, body); } catch {
    // The unique reservation already exists. Keep it even if storing the
    // acknowledgement fails, so a retry cannot accidentally create a second trade.
  }
  return body;
}
