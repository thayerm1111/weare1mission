import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { OWNER_ID, OWNER_EMAIL } from "@/lib/sports/gate";
import { getLiveStreamSession } from "@/lib/stream-session";
import { streamIdeaFromRow, streamIdeaSource, STREAM_UUID } from "@/lib/stream-ideas";
import { snapshotStreamSource, StreamIdeaSourceError } from "@/lib/stream-idea-source";
import { respond, smallJson } from "../http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 20;

async function administrator() {
  const client = createClient();
  if (!client) return null;
  const { data: { user } } = await client.auth.getUser();
  if (!user) return null;
  if (user.id === OWNER_ID || user.email_confirmed_at && user.email?.toLowerCase() === OWNER_EMAIL) return user.id;
  const { data: profile } = await client.from("profiles").select("role").eq("id", user.id).maybeSingle();
  return profile?.role === "admin" ? user.id : null;
}

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const [session, adminId] = await Promise.all([getLiveStreamSession(), url.searchParams.get("capabilities") === "1" ? administrator() : Promise.resolve(null)]);
    if (url.searchParams.get("capabilities") === "1") return respond({ canShare: Boolean(adminId), ...session });
    if (!session.live || !session.sessionId) return respond({ ...session, idea: null });
    const db = createAdminClient();
    if (!db) return respond({ error: "Live ideas are temporarily unavailable." }, 503);
    const { data, error } = await db.from("stream_trade_ideas").select("*").eq("session_id", session.sessionId)
      .order("published_at", { ascending: false }).order("id", { ascending: false }).limit(1).maybeSingle();
    if (error) return respond({ error: "Live ideas are temporarily unavailable." }, 503);
    return respond({ ...session, idea: data ? streamIdeaFromRow(data) : null });
  } catch {
    return respond({ error: "Checking the live session. Try again shortly." }, 503);
  }
}

export async function POST(request: Request) {
  const origin = request.headers.get("origin");
  if (origin && origin !== new URL(request.url).origin) return respond({ error: "Open One Mission to share a live idea." }, 403);
  try {
    const userId = await administrator();
    if (!userId) return respond({ error: "Only an administrator can send ideas to the live stream." }, 403);
    const body = await smallJson(request, 1024);
    if (!body) return respond({ error: "Invalid live idea request." }, 400);
    const db = createAdminClient();
    if (!db) return respond({ error: "Live ideas are temporarily unavailable." }, 503);
    const session = await getLiveStreamSession({ fresh: true });
    if (!session.live || !session.sessionId) return respond({ error: "Start a live session before sending an idea." }, 409);
    if (body.action === "withdraw") {
      if (typeof body.id !== "string" || !STREAM_UUID.test(body.id)) return respond({ error: "Invalid idea." }, 400);
      const { data, error } = await db.from("stream_trade_ideas").update({ revoked_at: new Date().toISOString() })
        .eq("id", body.id).eq("session_id", session.sessionId).is("revoked_at", null).select("id").maybeSingle();
      if (error) return respond({ error: "Could not withdraw the idea. Try again." }, 503);
      return respond({ withdrawn: Boolean(data) });
    }
    if (!streamIdeaSource(body.source) || typeof body.sourceId !== "string" || !/^[a-zA-Z0-9:_.-]{1,100}$/.test(body.sourceId)
      || body.source !== "plays" && !STREAM_UUID.test(body.sourceId)) return respond({ error: "Choose a saved generated idea to share." }, 400);
    const source = body.source, sourceId = body.sourceId;
    const table = source === "atlas" ? "cc_ideas" : source === "genx" ? "genx_signals" : "user_signals";
    const columns = source === "atlas" ? "id,created_at,idea,status,result,graded_at,expires_at"
      : source === "genx" ? "id,created_at,symbol,action,entry,stop_loss,tp1,tp2,tp3,status,market_snapshot,sl_hit,tp1_hit,resolved_at"
        : "client_id,payload,status,hit_tp,created_at";
    const { data: row, error: readError } = await db.from(table).select(columns)
      .eq("user_id", userId).eq(source === "plays" ? "client_id" : "id", sourceId).maybeSingle();
    if (readError) return respond({ error: "Could not load the saved idea. Try again." }, 503);
    if (!row) return respond({ error: "Save this idea to your account before sending it live." }, 404);
    const snapshot = snapshotStreamSource(source, sourceId, row);
    const { data, error } = await db.from("stream_trade_ideas").insert({ ...snapshot, session_id: session.sessionId }).select("*").single();
    if (error?.code === "23505") return respond({ error: "This idea was already sent to this session. Generate a new idea to send again." }, 409);
    if (error) return respond({ error: "The idea could not be sent. Try again." }, 503);
    const idea = streamIdeaFromRow(data);
    if (!idea) return respond({ error: "The idea was saved but could not be confirmed. Check the live stream before retrying." }, 503);
    return respond({ sent: true, idea });
  } catch (error) {
    return respond({ error: error instanceof StreamIdeaSourceError ? error.message : "The live session could not be confirmed. Try again shortly." }, error instanceof StreamIdeaSourceError ? 400 : 503);
  }
}
