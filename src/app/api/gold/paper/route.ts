import { createPaperState, paperSettings, setPaperRunning, type GoldPaperRisk } from "@/lib/gold/paper";
import { readGoldMarket, readPaper, savePaper } from "@/lib/gold/store";
import { goldBody, goldJson, goldUnavailable, requireGoldMember } from "../_shared";

export const dynamic = "force-dynamic";
export async function POST(req: Request) {
  try {
    const auth = await requireGoldMember(req);
    if ("error" in auth) return auth.error;
    const body = await goldBody(req);
    if (!body || !["start", "pause"].includes(String(body.action)) ||
      Object.keys(body).some(key => !["action", "riskPct"].includes(key)) ||
      (body.riskPct != null && ![.25, .5, 1].includes(body.riskPct as number))) return goldJson({ error: "invalid_request" }, 400);
    if (body.action === "start") {
      const market = await readGoldMarket(auth.admin);
      const age = market ? Date.now() - Date.parse(market.worker_heartbeat_at) : Infinity;
      if (!Number.isFinite(age) || age < -5_000 || age > 90_000) return goldJson({ error: "scanner_unavailable", detail: "The background scanner must be connected before paper automation can start." }, 409);
    }
    for (let attempt = 0; attempt < 3; attempt++) {
      const stored = await readPaper(auth.admin, auth.user.id), now = Date.now();
      let paper = stored?.state ?? createPaperState(now);
      if (body.riskPct != null && body.riskPct !== paper.settings.riskPct) {
        if (paper.position) return goldJson({ error: "position_open", detail: "Change paper risk after the current paper trade closes." }, 409);
        paper = { ...paper, settings: paperSettings({ ...paper.settings, riskPct: body.riskPct as GoldPaperRisk }) };
      }
      paper = setPaperRunning(paper, body.action === "start", now);
      if (await savePaper(auth.admin, auth.user.id, stored?.revision ?? -1, paper)) return goldJson({ paper });
    }
    return goldJson({ error: "settings_changed", detail: "The paper journal updated during this request. Please try again." }, 409);
  } catch { return goldUnavailable(); }
}
