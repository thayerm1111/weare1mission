import { createAdminClient } from "@/lib/supabase/admin";
import { attendeeId, readPass } from "@/lib/stream-admission";
import { respond, smallJson } from "../http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// The relay revalidates an opaque, broadcast-specific player ticket. No guest details leave the site.
export async function POST(request: Request) {
  const input = await smallJson(request, 512);
  const secret = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const denied = () => respond({ valid: false }, 403);
  if (!secret || typeof input?.session !== "string" || !attendeeId.test(input.session)) return denied();
  const id = readPass(input.pass, "video:" + input.session, secret);
  if (!id) return denied();
  if (id === "host") return respond({ valid: true });
  const db = createAdminClient();
  if (!db) return respond({ valid: false }, 503);
  const { data, error } = await db.from("stream_attendees").select("id")
    .eq("id", id).eq("session_id", input.session).is("removed", null)
    .gt("seen_at", new Date(Date.now() - 120_000).toISOString()).maybeSingle();
  if (error) return respond({ valid: false }, 503);
  return data ? respond({ valid: true }) : denied();
}
