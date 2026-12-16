import { streamVisitor } from "@/app/stream/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getLiveStreamSession } from "@/lib/stream-session";
import { savedStreamIdeaSource, streamIdeaFromRow, streamIdeaSource, STREAM_SOURCE_ID, STREAM_UUID } from "@/lib/stream-ideas";
import { snapshotStreamDraft, snapshotStreamSource, StreamIdeaSourceError, type StreamIdeaSnapshot } from "@/lib/stream-idea-source";
import { respond, smallJson } from "../http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 20;

export async function GET(request: Request) {
  try {
    const capabilities = new URL(request.url).searchParams.get("capabilities") === "1";
    const [session, visitor] = await Promise.all([getLiveStreamSession(), capabilities ? streamVisitor() : null]);
    if (visitor) return respond({ canShare: Boolean(visitor.adminId), canSendManual: visitor.manualAccess === "send", ...session });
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
    const body = await smallJson(request, 8192);
    if (!body) return respond({ error: "Invalid live idea request." }, 400);
    const { adminId, manualAccess } = await streamVisitor();
    // Only a new manual draft uses the delegated permission. No other action
    // (including withdrawal with an extra source field) may use that grant.
    if (body.source === "manual" && !Object.hasOwn(body, "action")) {
      if (manualAccess !== "send") return respond({ error: "You cannot send personal calls from this account." }, 403);
      if (!Object.hasOwn(body, "draft")) return respond({ error: "Include your personal call details." }, 400);
    } else if (!adminId) {
      return respond({ error: "Only an administrator can perform this stream action." }, 403);
    } else if (Object.hasOwn(body, "action") && body.action !== "withdraw") {
      return respond({ error: "Unknown stream action." }, 400);
    }
    const db = createAdminClient();
    if (!db) return respond({ error: "Live ideas are temporarily unavailable." }, 503);
    const session = await getLiveStreamSession({ fresh: true });
    if (!session.live || !session.sessionId) return respond({ error: "Wait for the stream to go live before sending an idea." }, 409);
    if (body.action === "withdraw") {
      if (typeof body.id !== "string" || !STREAM_UUID.test(body.id)) return respond({ error: "Invalid idea." }, 400);
      const { data, error } = await db.from("stream_trade_ideas").update({ revoked_at: new Date().toISOString() })
        .eq("id", body.id).eq("session_id", session.sessionId).is("revoked_at", null).select("id").maybeSingle();
      if (error) return respond({ error: "Could not withdraw the idea. Try again." }, 503);
      return respond({ withdrawn: Boolean(data) });
    }
    if (!streamIdeaSource(body.source) || typeof body.sourceId !== "string" || !STREAM_SOURCE_ID.test(body.sourceId)) {
      return respond({ error: "Choose a generated idea or create a personal call to share." }, 400);
    }
    const source = body.source, sourceId = body.sourceId;
    const isDraft = Object.hasOwn(body, "draft");
    let snapshot: StreamIdeaSnapshot;
    if (isDraft) {
      snapshot = snapshotStreamDraft(source, sourceId, body.draft);
    } else {
      if (!adminId || !savedStreamIdeaSource(source) || source !== "plays" && !STREAM_UUID.test(sourceId)) {
        return respond({ error: "Choose a saved generated idea or include the complete call to share." }, 400);
      }
      const table = source === "atlas" ? "cc_ideas" : source === "genx" ? "genx_signals" : source === "genfx" ? "genfx_signals" : "user_signals";
      const columns = source === "atlas" ? "id,created_at,idea,status,result,graded_at,expires_at"
        : source === "genx" || source === "genfx" ? "id,created_at,symbol,action,entry,stop_loss,tp1,tp2,tp3,status,market_snapshot,sl_hit,tp1_hit,resolved_at"
          : "client_id,payload,status,hit_tp,created_at";
      const { data: row, error: readError } = await db.from(table).select(columns)
        .eq("user_id", adminId).eq(source === "plays" ? "client_id" : "id", sourceId).maybeSingle();
      if (readError) return respond({ error: "Could not load the saved idea. Try again." }, 503);
      if (!row) return respond({ error: "Save this idea to your account before sending it live." }, 404);
      snapshot = snapshotStreamSource(source, sourceId, row);
    }
    const existingDraft = async () => {
      const { data: existing, error } = await db.from("stream_trade_ideas").select("*")
        .eq("session_id", session.sessionId).eq("source", source).eq("source_id", sourceId).maybeSingle();
      if (error) return respond({ error: "Could not check whether this call was already sent. Try again." }, 503);
      if (!existing) return null;
      const idea = streamIdeaFromRow(existing);
      if (!idea) return respond({ error: "This call was already saved but could not be confirmed. Check the stream." }, 409);
      // A retry reuses the original publication, timestamps and expiry; it can never rewrite a call.
      const same = idea.symbol === snapshot.symbol && idea.side === snapshot.side && idea.entry === snapshot.entry
        && idea.stop === snapshot.stop && idea.targets.length === snapshot.targets.length
        && idea.targets.every((target, index) => target.label === snapshot.targets[index].label && target.price === snapshot.targets[index].price)
        && idea.orderType === snapshot.order_type && idea.entryCondition === snapshot.entry_condition
        && idea.headline === snapshot.headline && Date.parse(idea.generatedAt) === Date.parse(snapshot.generated_at) && !idea.executionAllowed;
      if (!same) return respond({ error: "This call was already sent with different details. Create a new call to share changes." }, 409);
      if (idea.revokedAt || Date.parse(idea.expiresAt) <= Date.now()) {
        return respond({ error: "This shared call has ended. Generate a fresh idea or create a new personal call." }, 409);
      }
      return respond({ sent: true, alreadySent: true, idea });
    };
    if (isDraft) {
      const previous = await existingDraft();
      if (previous) return previous;
    }
    const { data, error } = await db.from("stream_trade_ideas").insert({ ...snapshot, session_id: session.sessionId }).select("*").single();
    if (error?.code === "23505") {
      if (isDraft) {
        const previous = await existingDraft();
        if (previous) return previous;
      }
      return respond({ error: "This idea was already sent to this session. Generate a new idea to send again." }, 409);
    }
    if (error) return respond({ error: "The idea could not be sent. Try again." }, 503);
    const idea = streamIdeaFromRow(data);
    if (!idea) return respond({ error: "The idea was saved but could not be confirmed. Check the live stream before retrying." }, 503);
    return respond({ sent: true, idea });
  } catch (error) {
    return respond({ error: error instanceof StreamIdeaSourceError ? error.message : "The live session could not be confirmed. Try again shortly." }, error instanceof StreamIdeaSourceError ? 400 : 503);
  }
}
