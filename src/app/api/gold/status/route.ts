import { OWNER_ID } from "@/lib/sports/gate";
import { createPaperState } from "@/lib/gold/paper";
import { readGoldMarket, readPaper } from "@/lib/gold/store";
import { goldJson, goldUnavailable, requireGoldMember } from "../_shared";

export const dynamic = "force-dynamic";
export async function GET() {
  try {
    const auth = await requireGoldMember();
    if ("error" in auth) return auth.error;
    const [market, stored] = await Promise.all([readGoldMarket(auth.admin), readPaper(auth.admin, auth.user.id)]);
    const now = Date.now();
    const at = market ? Date.parse(market.worker_heartbeat_at) : NaN;
    const stale = !Number.isFinite(at) || at > now + 5_000 || now - at > 90_000;
    let analysis = market?.snapshot ?? null;
    if (analysis && stale) analysis = { ...analysis, status: "blocked", health: { ...analysis.health, fresh: false,
      blockers: [...analysis.health.blockers, "The background scanner needs a fresh update."] },
      candidates: analysis.candidates.map(candidate => ({ ...candidate, status: "blocked", plan: null,
        reasons: [...candidate.reasons, "Scanner update is stale."] })) };
    if (analysis && !stale) {
      const candidates = analysis.candidates.map(candidate => candidate.plan &&
        (candidate.plan.expiresAt <= now || candidate.plan.signalAt > now)
        ? { ...candidate, status: "waiting" as const, plan: null,
            reasons: [...candidate.reasons, "This setup has expired. Waiting for a new confirmation."] }
        : candidate);
      analysis = { ...analysis, candidates, status: analysis.status === "ready" && !candidates.some(c => c.status === "ready") ? "waiting" : analysis.status };
    }
    const quote = market?.quote && now - market.quote.at <= 15_000 && now - market.quote.at >= -2_000 ? market.quote : null;
    const research = await auth.admin.from("gold_research_runs").select("report,created_at").eq("user_id", auth.user.id).order("created_at", { ascending: false }).limit(1).maybeSingle();
    const candlesUnavailable = analysis?.session.marketOpen && !analysis.health.fresh;
    return goldJson({ analysis, frames: market?.frames ?? { m5: [], m15: [], h1: [], h4: [] }, quote,
      paper: stored?.state ?? createPaperState(now), research: research.data?.report ?? null,
      access: { active: true, canManageSignals: auth.isAdmin, canUseAlgo: auth.isAdmin && auth.user.id === OWNER_ID }, worker: { lastHeartbeat: market?.worker_heartbeat_at ?? null, stale },
      health: { status: !analysis ? "waiting" : stale || market?.error || candlesUnavailable ? "degraded" : "ok",
        message: !analysis ? "Waiting for the gold scanner's first update." : stale ? "Scanner update is delayed. New entries are blocked." :
          candlesUnavailable ? "Waiting for complete, current XAUUSD candles. New Gold signals are on hold. The scanner retries automatically." :
          analysis.session.marketOpen ? "Background scanner connected. Paper trades use reference prices." : "Market closed. The scanner is connected and waiting for the next session." } });
  } catch { return goldUnavailable(); }
}
