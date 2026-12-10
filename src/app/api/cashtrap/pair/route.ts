import { respond } from "@/app/api/stream/http";
import { activePass, scanMember } from "@/lib/cashtrap/purchase";
import { normalizeMarketPair, readMarketPair } from "@/lib/cashtrap/scan";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 30;

export async function GET(request: Request) {
  try {
    const ctx = await scanMember(request);
    if (ctx.denied) return ctx.denied;
    const params = new URL(request.url).searchParams;
    const symbol = normalizeMarketPair(params.get("symbol"));
    if (!symbol || Array.from(params.keys()).length !== 1) return respond({ error: "invalid_pair" }, 400);
    const pass = await activePass(ctx.db, ctx.userId);
    const locked = () => respond({ error: "pass_required", charged: false }, 403);
    if (!pass) return locked();

    const scan = await readMarketPair(symbol);
    const serverNow = Math.floor(Date.now() / 1000);
    if (serverNow >= pass.expiresAt) return locked();
    if (!scan || serverNow >= scan.expiresAt) return respond({ error: "market_unavailable" }, 503);
    return respond({
      symbol, scan: { ...scan, watchExpiresAt: Math.min(scan.expiresAt, pass.expiresAt) },
      accessType: pass.included ? "flow_pass" : "pass", passExpiresAt: pass.expiresAt, serverNow, cost: 0,
    });
  } catch {
    return respond({ error: "pair_unavailable" }, 503);
  }
}
