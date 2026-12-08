import { respond, smallJson } from "@/app/api/stream/http";
import { billingError, compactScan, isRequestId, scanMember, watchResponse, type BillingReply, type Receipt } from "@/lib/cashtrap/purchase";
import { scanMarket } from "@/lib/cashtrap/scan";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(request: Request) {
  try {
    const origin = request.headers.get("origin");
    if (origin && origin !== new URL(request.url).origin) return respond({ error: "forbidden" }, 403);
    const ctx = await scanMember(request);
    if (ctx.denied) return ctx.denied;
    const body = await smallJson(request, 16_384);
    if (!body || !isRequestId(body.requestId) || Object.keys(body).some(k => k !== "requestId" && k !== "broker")) {
      return respond({ error: "invalid_scan_request" }, 400);
    }
    const { db, userId } = ctx;
    const ids = { p_user: userId, p_request: body.requestId };
    const begin = await db.rpc("cashtrap_begin_paid_scan", ids);
    if (begin.error || !begin.data) return respond({ error: "billing_unavailable" }, 503);
    const claim = begin.data as BillingReply;
    if (claim.status === "complete") return watchResponse(claim as Receipt);
    if (claim.status !== "claimed" || !claim.leaseId) return billingError(claim);

    let complete = false;
    let finalizing = false;
    try {
      const scan = await scanMarket({ broker: body.broker });
      if (!scan.records.length || !scan.freshCount) return billingError({ status: "no_market" });
      finalizing = true;
      const finish = await db.rpc("cashtrap_finish_paid_scan", {
        ...ids, p_lease: claim.leaseId, p_snapshot: compactScan(scan),
      });
      if (finish.error || !finish.data) return respond({ error: "billing_unavailable" }, 503);
      const receipt = finish.data as BillingReply;
      if (receipt.status !== "complete") return billingError(receipt);
      complete = true;
      return await watchResponse(receipt as Receipt, scan);
    } catch (error) {
      if (finalizing) return respond({ error: "billing_unavailable" }, 503);
      if (error instanceof RangeError) return respond({ error: "invalid_broker_snapshot", charged: false }, 400);
      return billingError({ status: "no_market" });
    } finally {
      if (!complete) {
        // Scope cleanup to this worker's still-unpaid claim. An ambiguous network
        // response from a committed debit must leave its receipt available for retry.
        await db.from("cashtrap_scan_receipts").delete().eq("user_id",userId).eq("request_id",body.requestId)
          .eq("lease_id",claim.leaseId).is("completed_at",null);
      }
    }
  } catch {
    return respond({ error: "billing_unavailable" }, 503);
  }
}
