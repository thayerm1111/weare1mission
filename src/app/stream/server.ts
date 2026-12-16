import { createClient } from "@/lib/supabase/server";
import { manualDelegateAccess, type ManualAccess } from "@/lib/stream-manual-access";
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

type Visitor = { userId: string | null; hostId: string | null; adminId: string | null; member: boolean; manualAccess: ManualAccess };

export async function streamVisitor(): Promise<Visitor> {
  const guest: Visitor = { userId: null, hostId: null, adminId: null, member: false, manualAccess: "none" };
  const client = createClient();
  if (!client) return guest;
  try {
    const { data: { user }, error } = await client.auth.getUser();
    if (error || !user) return guest;
    guest.userId = user.id; // Retain the verified account for moderation if a later profile lookup fails.
    if (user.id === OWNER_ID || (user.email_confirmed_at && user.email?.toLowerCase() === OWNER_EMAIL)) {
      return { userId: user.id, hostId: user.id, adminId: user.id, member: true, manualAccess: "send" };
    }
    const { data } = await client.from("profiles").select("role, status, access_expires_at").eq("id", user.id).maybeSingle();
    return {
      userId: user.id,
      hostId: null,
      adminId: data?.role === "admin" ? user.id : null,
      member: memberProfileIsActive(data),
      manualAccess: await manualDelegateAccess(user, client.auth),
    };
  } catch {
    // Free viewing remains available during a temporary sign-in service outage.
    return guest;
  }
}
