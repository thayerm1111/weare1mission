import { respond, smallJson } from "@/app/api/stream/http";
import { activePass, cost, isRequestId, passState, sameOrigin, scanMember } from "@/lib/cashtrap/purchase";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request) {
  try {
    const ctx = await scanMember(request);
    if (ctx.denied) return ctx.denied;
    return respond(passState(await activePass(ctx.db, ctx.userId)));
  } catch {
    return respond({ error: "pass_unavailable" }, 503);
  }
}

export async function POST(request: Request) {
  try {
    if (!sameOrigin(request)) return respond({ error: "forbidden" }, 403);
    const ctx = await scanMember(request);
    if (ctx.denied) return ctx.denied;
    const body = await smallJson(request);
    if (!body || !isRequestId(body.requestId) || Object.keys(body).length !== 1) {
      return respond({ error: "invalid_unlock_request" }, 400);
    }
    const { data, error } = await ctx.db.rpc("cashtrap_unlock_pass", { p_user: ctx.userId, p_request: body.requestId });
    if (error || !data) return respond({ error: "billing_unavailable" }, 503);
    switch (data.status) {
      case "active":
        if (!Number.isSafeInteger(data.startsAt) || !Number.isSafeInteger(data.expiresAt)) return respond({ error: "billing_unavailable" }, 503);
        return respond({ ...passState(data), charged: data.charged === true, balance: data.charged === true ? data.balance : undefined });
      case "insufficient": return respond({ error: "insufficient", balance: data.balance, cost, charged: false }, 402);
      case "expired": return respond({ error: "pass_expired", charged: false }, 410);
      case "forbidden": return respond({ error: "active_membership_required", charged: false }, 403);
      case "no_market": return respond({ error: "market_closed", charged: false }, 503);
      default: return respond({ error: "billing_unavailable" }, 503);
    }
  } catch {
    // The caller retains its purchase ID on ambiguous billing failures.
    return respond({ error: "billing_unavailable" }, 503);
  }
}
