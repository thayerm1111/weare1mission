import { createAdminClient } from "@/lib/supabase/admin";
import { audienceRequest, audienceSessionQuery, audienceViewer, audienceViewerHash, STREAM_AUDIENCE_COOKIE } from "@/lib/stream-audience";
import { getLiveStreamSession } from "@/lib/stream-session";
import { respond, smallJson } from "../http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const requested = new URL(request.url).searchParams.get("sessionId");
  const sessionId = audienceSessionQuery(requested);
  if (requested !== null && !sessionId) return respond({ error: "Invalid stream session." }, 400);
  const db = createAdminClient();
  if (!db) return respond({ error: "View totals are temporarily unavailable." }, 503);
  let query = db.from("stream_audience_sessions").select("session_id,total_views");
  if (sessionId) query = query.eq("session_id", sessionId);
  const { data, error } = await query.order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (error) return respond({ error: "View totals are temporarily unavailable." }, 503);
  return respond({ sessionId: data?.session_id ?? sessionId, total: Number(data?.total_views ?? 0) });
}

export async function POST(request: Request) {
  if (request.headers.get("origin") !== new URL(request.url).origin
    || request.headers.get("sec-fetch-site") === "cross-site") return respond({ error: "Open the stream on One Mission." }, 403);
  const input = audienceRequest(await smallJson(request, 256));
  if (!input) return respond({ error: "Invalid stream visit." }, 400);
  const db = createAdminClient();
  const secret = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!db || !secret) return respond({ error: "View totals are temporarily unavailable." }, 503);
  try {
    const session = await getLiveStreamSession({ fresh: true });
    if (!session.live || session.sessionId !== input.sessionId) return respond({ error: "This broadcast is no longer live." }, 409);
    const viewer = audienceViewer(request.headers.get("cookie"), input.viewerKey, secret);
    const { data, error } = await db.rpc("record_stream_view", {
      p_session_id: input.sessionId,
      p_viewer_hash: audienceViewerHash(input.sessionId, viewer.id, secret),
    });
    if (error || !Number.isSafeInteger(Number(data)) || Number(data) < 1) return respond({ error: "Your view could not be confirmed." }, 503);
    const response = respond({ sessionId: input.sessionId, total: Number(data) });
    response.cookies.set(STREAM_AUDIENCE_COOKIE, viewer.cookie, {
      httpOnly: true,
      secure: new URL(request.url).protocol === "https:",
      sameSite: "lax",
      path: "/api/stream/audience",
      maxAge: 60 * 60 * 24 * 365,
    });
    return response;
  } catch {
    return respond({ error: "View totals are temporarily unavailable." }, 503);
  }
}
