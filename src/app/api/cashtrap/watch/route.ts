import { respond } from "@/app/api/stream/http";
import { isRequestId, readWatch, scanMember, watchResponse } from "@/lib/cashtrap/purchase";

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
    const receipt = await readWatch(ctx.db, ctx.userId, id);
    if (!receipt) return respond({ error: "watch_not_found" }, 404);
    return await watchResponse(receipt);
  } catch {
    return respond({ error: "watch_unavailable" }, 503);
  }
}
