import { respond } from "@/app/api/stream/http";
import { isRequestId, scanMember, watchResponse } from "@/lib/cashtrap/purchase";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

export async function GET(request: Request) {
  try {
    const ctx = await scanMember(request);
    if (ctx.denied) return ctx.denied;
    const params = new URL(request.url).searchParams;
    const id = params.get("requestId");
    if (Array.from(params.keys()).some(k => k !== "requestId") ||
        params.getAll("requestId").length > 1 || (id !== null && !isRequestId(id))) {
      return respond({ error: "invalid_watch_request" }, 400);
    }
    let query = ctx.db.from("cashtrap_scan_receipts").select("request_id,watch_expires_at,snapshot")
      .eq("user_id", ctx.userId).not("completed_at", "is", null);
    query = id ? query.eq("request_id", id) : query.gt("watch_expires_at", new Date().toISOString());
    const { data, error } = await query.order("completed_at", { ascending: false }).limit(1).maybeSingle();
    if (error) return respond({ error: "watch_unavailable" }, 503);
    if (!data) return respond({ error: "watch_not_found" }, 404);
    return await watchResponse({ requestId: data.request_id, watchExpiresAt: Date.parse(data.watch_expires_at)/1000, snapshot: data.snapshot });
  } catch {
    return respond({ error: "watch_unavailable" }, 503);
  }
}
