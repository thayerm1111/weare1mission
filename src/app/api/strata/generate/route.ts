import { memberAccessDenied } from "@/lib/memberAccess";
import { createClient } from "@/lib/supabase/server";
import { getStrataState, StrataFeedError } from "@/lib/strata/feed";
import { generatePossibleEntry, strataPresentation } from "@/lib/strata/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 25;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { "content-type": "application/json", "cache-control": "no-store" },
});

/**
 * One member-initiated read-only scenario generation.
 * No credit charge, LLM-trade invention, persistence, account arming, or broker
 * execution. The PAPER worker still uses ONLY normal /api/strata readiness.
 */
export async function POST() {
  const client = createClient();
  if (!client) return json({ error: "not_configured" }, 503);
  const { data: { user } } = await client.auth.getUser();
  if (!user) return json({ error: "unauthorized" }, 401);
  const denied = await memberAccessDenied(client, user.id);
  if (denied) return denied;
  try {
    const state = await getStrataState({ refresh: true });
    if (!state) return json({ error: "feed_unavailable",
      detail: "Not enough verified gold candles to generate a responsible scenario." }, 503);
    const idea = generatePossibleEntry({
      analysis: state.analysis,
      bars: state.candles,
      price: state.price,
      generatedAt: Date.now(),
      marketOpen: !state.marketClosed,
      quoteFresh: state.quoteSource === "stream",
      dataStale: state.dataStale,
    });
    return json({ ok: true, idea, state: { ...state, ...strataPresentation(state, idea.generatedAt) } });
  } catch (error) {
    if (error instanceof StrataFeedError) {
      console.warn("[strata/generate] market data unavailable", { code: error.code, timeframe: error.timeframe });
      return json({ error: error.code, detail: error.message }, 503);
    }
    console.warn("[strata/generate] generation unavailable", { code: "generation_unavailable" });
    return json({ error: "generation_unavailable",
      detail: "STRATA could not verify a current price-action scenario." }, 503);
  }
}
