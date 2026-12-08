import { respond } from "@/app/api/stream/http";
import { CREDIT_COST } from "@/lib/creditConfig";
import { memberAccessDenied } from "@/lib/memberAccess";
import { createAdminClient } from "@/lib/supabase/admin";
import { authedContext } from "@/lib/supabase/bearer";
import { refreshMarketWatch, type CashtrapScan } from "./scan";

export const cost = CREDIT_COST.cashtrap_scan;
export const isRequestId = (s: unknown): s is string =>
  typeof s === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);

export async function scanMember(request: Request) {
  const ctx = await authedContext(request);
  const db = createAdminClient();
  if (!ctx.configured || !db) return { denied: respond({ error: "billing_unavailable" }, 503) };
  if (!ctx.user) return { denied: respond({ error: "unauthorized" }, 401) };
  const denied = await memberAccessDenied(db, ctx.user.id);
  if (denied) return { denied };
  return { db, userId: ctx.user.id };
}

// Only the immutable symbol order, payouts and timing are needed for subsequent
// windows. Server-side market caches hold the larger candle and indicator arrays.
export function compactScan(scan: CashtrapScan) {
  return {
    window: scan.window, purchaseWindow: scan.purchaseWindow, expiresAt: scan.expiresAt,
    watchExpiresAt: scan.watchExpiresAt, freshCount: scan.freshCount, broker: scan.broker,
    records: scan.records.map(({ pair, payout }) => ({ pair, payout })),
  };
}

export type Receipt = { requestId: string; watchExpiresAt: number; snapshot: unknown; balance?: number };
export async function watchResponse(receipt: Receipt, firstScan?: CashtrapScan) {
  const expired = () => Math.floor(Date.now() / 1000) >= receipt.watchExpiresAt;
  if (expired()) return respond({ error: "watch_expired", requestId: receipt.requestId }, 410);
  try {
    // A commit can straddle a five-minute close. Rehydrate the purchased basket
    // for the new window before sending any signal in that case.
    const scan = firstScan && firstScan.expiresAt * 1000 > Date.now()
      ? firstScan : await refreshMarketWatch(receipt.snapshot);
    if (expired()) return respond({ error: "watch_expired", requestId: receipt.requestId }, 410);
    if (scan.expiresAt * 1000 <= Date.now()) return respond({ error: "watch_refresh_pending", requestId: receipt.requestId }, 503);
    return respond({ scan, requestId: receipt.requestId, watchExpiresAt: receipt.watchExpiresAt, balance: receipt.balance, cost });
  } catch {
    return expired() ? respond({ error: "watch_expired", requestId: receipt.requestId }, 410)
      : respond({ error: "watch_refresh_pending", requestId: receipt.requestId }, 503);
  }
}

export type BillingReply = Partial<Receipt> & { status: string; leaseId?: string };
export function billingError(r: BillingReply) {
  switch (r.status) {
    case "insufficient": return respond({ error: "insufficient", balance: r.balance, cost, charged: false }, 402);
    case "busy": return respond({ error: "scan_in_progress", requestId: r.requestId, retryAfter: 2 }, 409);
    case "expired": return respond({ error: "watch_expired", requestId: r.requestId }, 410);
    case "forbidden": return respond({ error: "active_membership_required", charged: false }, 403);
    case "no_market": return respond({ error: "market_unavailable", charged: false }, 503);
    case "lease_lost": return respond({ error: "retry_same_request" }, 409);
    default: return respond({ error: "billing_unavailable" }, 503);
  }
}
