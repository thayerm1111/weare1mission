import { respond, smallJson } from "@/app/api/stream/http";
import { activePass, compactScan, isRequestId, readWatch, sameOrigin, scanMember, watchResponse } from "@/lib/cashtrap/purchase";
import { scanMarket } from "@/lib/cashtrap/scan";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(request: Request) {
  try {
    if (!sameOrigin(request)) return respond({ error: "forbidden" }, 403);
    const ctx = await scanMember(request);
    if (ctx.denied) return ctx.denied;
    const body = await smallJson(request, 16_384);
    if (!body || !isRequestId(body.requestId) || Object.keys(body).some(k => k !== "requestId" && k !== "broker")) {
      return respond({ error: "invalid_scan_request" }, 400);
    }
    const { db, userId } = ctx;
    const [previous, pass] = await Promise.all([readWatch(db, userId, body.requestId), activePass(db, userId)]);
    if (previous) return await watchResponse(previous);
    const locked = () => respond({ error: "pass_required", charged: false }, 403);
    if (!pass) return locked();

    let scan;
    try {
      scan = await scanMarket({ broker: body.broker });
    } catch (error) {
      if (error instanceof RangeError) return respond({ error: "invalid_broker_snapshot", charged: false }, 400);
      return respond({ error: "market_unavailable", charged: false }, 503);
    }
    if (!scan.records.length || !scan.freshCount) return respond({ error: "market_unavailable", charged: false }, 503);
    const scanArgs = { p_user: userId, p_request: body.requestId, p_snapshot: compactScan(scan) };
    const { data, error } = pass.included
      ? await db.rpc("cashtrap_save_subscription_scan", scanArgs)
      : await db.rpc("cashtrap_save_pass_scan", { ...scanArgs, p_pass: pass.id });
    if (error || !data) return respond({ error: "scan_unavailable" }, 503);
    switch (data.status) {
      case "complete":
        return await watchResponse({ requestId: data.requestId, watchExpiresAt: data.watchExpiresAt, snapshot: data.snapshot,
          accessType: pass.included ? "flow_pass" : "pass" }, data.replayed === false ? scan : undefined);
      case "pass_expired": return locked();
      case "subscription_expired": return locked();
      case "expired": return respond({ error: "watch_expired", requestId: body.requestId }, 410);
      case "forbidden": return respond({ error: "active_membership_required", charged: false }, 403);
      case "no_market": return respond({ error: "market_unavailable", charged: false }, 503);
      default: return respond({ error: "scan_unavailable" }, 503);
    }
  } catch {
    return respond({ error: "scan_unavailable" }, 503);
  }
}
