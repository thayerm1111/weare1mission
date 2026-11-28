import { createClient } from "@/lib/supabase/server";
import { memberProfileIsActive } from "@/lib/memberAccess";
import { OWNER_EMAIL, OWNER_ID } from "@/lib/sports/gate";

export function relayOrigin() {
  try {
    const origin = new URL(process.env.STREAM_RELAY_URL || "https://om-stream-production.up.railway.app");
    const local = process.env.NODE_ENV !== "production" && ["localhost", "127.0.0.1"].includes(origin.hostname);
    return origin.protocol === "https:" || (local && origin.protocol === "http:") ? origin.origin : null;
  } catch {
    return null;
  }
}

export async function streamVisitor() {
  const guest = { hostId: null as string | null, member: false };
  const client = createClient();
  if (!client) return guest;
  try {
    const { data: { user } } = await client.auth.getUser();
    if (!user) return guest;
    if (user.id === OWNER_ID || (user.email_confirmed_at && user.email?.toLowerCase() === OWNER_EMAIL)) {
      return { hostId: user.id, member: true };
    }
    const { data } = await client.from("profiles").select("role, status, access_expires_at").eq("id", user.id).maybeSingle();
    return { hostId: null, member: memberProfileIsActive(data) };
  } catch {
    // Free viewing remains available during a temporary sign-in service outage.
    return guest;
  }
}
