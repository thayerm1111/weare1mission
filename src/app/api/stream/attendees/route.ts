import { streamVisitor } from "@/app/stream/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getLiveStreamSession } from "@/lib/stream-session";
import { attendeeId } from "@/lib/stream-admission";
import { respond, smallJson } from "../http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const unavailable = () => respond({ error: "Couldn’t refresh attendees. Try again." }, 503);
const forbidden = () => respond({ error: "Only the stream host can manage attendees." }, 403);

export async function POST(request: Request) {
  if (request.headers.get("origin") !== new URL(request.url).origin || !(await streamVisitor()).hostId) return forbidden();
  const input = await smallJson(request, 1024);
  if (!input) return respond({ error: "Invalid request." }, 400);
  const db = createAdminClient();
  if (!db) return unavailable();
  try {
    if (input.action === "list") {
      const tab = input.tab;
      if (!["active", "meeting", "history", "blocked"].includes(String(tab))) return respond({ error: "Invalid list." }, 400);
      const page = typeof input.page === "number" && Number.isSafeInteger(input.page) && input.page >= 0 ? input.page : 0;
      const blocked = tab === "blocked";
      const date = blocked ? "blocked_at" : "joined_at";
      const fields = blocked ? "id,full_name,email,ip,session_id,blocked_at" : "id,full_name,email,ip,session_id,joined_at,seen_at,removed";
      let query = db.from(blocked ? "stream_entry_blocks" : "stream_attendees").select(fields, { count: "exact" });
      const session = tab === "history" ? null : await getLiveStreamSession().catch(() => null);
      if (!session && (tab === "active" || tab === "meeting")) return unavailable();
      const live = session?.sessionId ?? null;
      if (blocked) {
        query = live ? query.or("session_id.is.null,session_id.eq." + live) : query.is("session_id", null);
      } else if (tab !== "history") {
        query = live ? query.eq("session_id", live) : query.is("session_id", null);
        if (tab === "active") query = query.is("removed", null).gt("seen_at", new Date(Date.now() - 45_000).toISOString());
      }
      const term = typeof input.search === "string" ? input.search.trim().slice(0,100).replace(/[^\p{L}\p{M}\p{N} .@'’+\-]/gu, "") : "";
      if (term) query = query.or('full_name.ilike."*' + term + '*",email.ilike."*' + term + '*"');
      const { data, count, error } = await query.order(date, { ascending: false }).order("id").range(page * 50, page * 50 + 49);
      if (error) return unavailable();
      return respond({ rows: data, count, live });
    }
    const action = input.action;
    if ((action !== "remove" && action !== "meeting" && action !== "permanent" && action !== "unblock")
        || typeof input.id !== "string" || !attendeeId.test(input.id)) return respond({ error: "Invalid action." }, 400);
    const sessionId = action === "meeting" || action === "remove" ? (await getLiveStreamSession()).sessionId : null;
    const { data, error } = await db.rpc("stream_moderate_attendee", { p_id: input.id, p_action: action, p_session: sessionId });
    if (error) return respond({ error: "Change failed. Please try again." }, 503);
    return data ? respond({ updated: true }) : respond({ error: "This list has changed. Refresh and try again." }, 409);
  } catch { return unavailable(); }
}
