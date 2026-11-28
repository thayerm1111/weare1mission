import { digest, respond, smallJson } from "../http";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// The relay trades the opaque ticket for a single admission. DELETE ... RETURNING
// validates the expiry and consumes the ticket atomically, including concurrent calls.
export async function POST(request: Request) {
  const body = await smallJson(request);
  const token = body?.token;
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(token)) return respond({ valid: false }, 400);
  const db = createAdminClient();
  if (!db) return respond({ valid: false }, 503);
  const { data, error } = await db.from("stream_publish_tickets").delete()
    .eq("token_hash", digest(token)).gt("expires_at", new Date().toISOString()).select("token_hash").maybeSingle();
  if (error) return respond({ valid: false }, 503);
  return respond({ valid: Boolean(data) }, data ? 200 : 403);
}
