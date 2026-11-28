import { createAdminClient } from "@/lib/supabase/admin";
import { digest, respond, smallJson } from "../config";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Bound work before looking up a credential. Vercel sets the forwarded client IP.
const buckets = new Map<string, number>();
let windowEnds = 0;

function withinBudget(request: Request) {
  const now = Date.now();
  if (now >= windowEnds) {
    buckets.clear();
    windowEnds = now + 60_000;
  }
  const ip = (request.headers.get("x-vercel-forwarded-for") || request.headers.get("x-forwarded-for") || "direct").split(",")[0].trim().slice(0, 64);
  const used = buckets.get(ip) ?? 0;
  if (used >= 45 || (!used && buckets.size >= 2048)) return false;
  buckets.set(ip, used + 1);
  return true;
}

export async function POST(request: Request) {
  if (!withinBudget(request)) return respond({ valid: false }, 429);
  const token = (await smallJson(request))?.token;
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(token)) return respond({ valid: false }, 400);
  const db = createAdminClient();
  if (!db) return respond({ valid: false }, 503);
  const { data, error } = await db.from("stream_zoom_source").select("singleton")
    .eq("singleton", true).eq("key_hash", digest(token)).maybeSingle();
  if (error) return respond({ valid: false }, 503);
  return data ? respond({ valid: true }) : respond({ valid: false }, 403);
}
