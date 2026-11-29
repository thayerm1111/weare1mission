import { createClient } from "@supabase/supabase-js";
import { SUPABASE_URL } from "@/lib/supabase/config";

/** Server-only overview signer. Expiring signatures must never enter Next's persistent fetch cache. */
export function createOverviewStorage() {
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!SUPABASE_URL || !serviceKey) return null;
  const uncachedFetch: typeof fetch = (input, init) => fetch(input, { ...init, cache: "no-store" });
  return createClient(SUPABASE_URL, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
    global: { fetch: uncachedFetch },
  }).storage.from("member-tutorials");
}
