import { loadGoldResearchFrames } from "@/lib/gold/data";
import { replayGold, type GoldResearchReport } from "@/lib/gold/research";
import { goldBody, goldJson, goldUnavailable, requireGoldMember } from "../_shared";

export const dynamic = "force-dynamic";
export const maxDuration = 60;
let cached: { at: number; report: GoldResearchReport } | null = null;
let pending: Promise<GoldResearchReport> | null = null;

async function research(): Promise<GoldResearchReport> {
  const now = Date.now();
  if (cached && now - cached.at < 300_000) return cached.report;
  if (pending) return pending;
  pending = (async () => {
    const frames = await loadGoldResearchFrames();
    const report = replayGold({ frames });
    cached = { at: Date.now(), report };
    return report;
  })();
  try { return await pending; } finally { pending = null; }
}

export async function POST(req: Request) {
  try {
    const auth = await requireGoldMember(req);
    if ("error" in auth) return auth.error;
    const body = await goldBody(req);
    if (!body || Object.keys(body).length > 0) return goldJson({ error: "invalid_request", detail: "Research uses the versioned, fixed gold strategy rules." }, 400);
    const previous = await auth.admin.from("gold_research_runs").select("report,created_at").eq("user_id", auth.user.id)
      .order("created_at", { ascending: false }).limit(1).maybeSingle();
    if (previous.error) return goldUnavailable();
    if (previous.data && Date.now() - Date.parse(previous.data.created_at) < 300_000) return goldJson({ report: previous.data.report, cached: true });
    const report = await research();
    const stored = await auth.admin.from("gold_research_runs").insert({ user_id: auth.user.id, report });
    if (stored.error) return goldUnavailable();
    return goldJson({ report, cached: false });
  } catch { return goldUnavailable(); }
}
