import { respond } from "@/app/api/stream/http";
import { activePass, scanMember } from "@/lib/cashtrap/purchase";
import { readCurrencyStrength } from "@/lib/cashtrap/strength";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 30;

export async function GET(request: Request) {
  try {
    const ctx = await scanMember(request);
    if (ctx.denied) return ctx.denied;
    if (new URL(request.url).search) return respond({ error: "invalid_strength_request" }, 400);
    const pass = await activePass(ctx.db, ctx.userId);
    const locked = () => respond({ error: "pass_required", charged: false }, 403);
    if (!pass) return locked();

    const strength = await readCurrencyStrength();
    const serverNow = Math.floor(Date.now() / 1000);
    if (serverNow >= pass.expiresAt) return locked();
    if (!strength || serverNow >= strength.expiresAt) return respond({ error: "market_unavailable" }, 503);
    return respond({ ...strength, expiresAt: Math.min(strength.expiresAt, pass.expiresAt),
      accessType: pass.included ? "flow_pass" : "pass", passExpiresAt: pass.expiresAt, serverNow, cost: 0 });
  } catch {
    return respond({ error: "strength_unavailable" }, 503);
  }
}
