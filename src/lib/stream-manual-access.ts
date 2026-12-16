import type { SupabaseClient, User } from "@supabase/supabase-js";

export type ManualAccess = "none" | "verify" | "send";

/**
 * Private deployment configuration maps exact lowercase email addresses to
 * existing auth IDs. "email-link" requires an inbox login for a future account. Trial
 * and partner signups can pre-confirm addresses without opening the inbox.
 */
export async function manualDelegateAccess(
  user: Pick<User, "id" | "email" | "email_confirmed_at" | "phone" | "is_anonymous">,
  auth: Pick<SupabaseClient["auth"], "getClaims">,
): Promise<ManualAccess> {
  const email = user.email?.toLowerCase();
  if (!user.id || !email || !user.email_confirmed_at || user.is_anonymous) return "none";
  try {
    const roster = JSON.parse(process.env.STREAM_MANUAL_SENDERS || "{}");
    if (!roster || typeof roster !== "object" || Array.isArray(roster)
        || Object.keys(roster).length > 3 || !Object.hasOwn(roster, email)) return "none";
    const binding = roster[email];
    if (binding === user.id) return "send";
    if (binding !== "email-link") return "none";
  } catch {
    return "none";
  }

  try {
    // Check the signed login method for THIS user and address. A password
    // session or an SMS code cannot establish ownership of an email inbox.
    const { data, error } = await auth.getClaims();
    const claims = data?.claims;
    if (error || !claims || claims.sub !== user.id || claims.email?.toLowerCase() !== email) return "verify";
    const throughEmail = claims.amr?.some(entry => {
      const method = typeof entry === "string" ? entry : entry.method;
      return method === "magiclink" || (method === "otp" && !user.phone && !claims.phone);
    });
    return throughEmail ? "send" : "verify";
  } catch {
    return "verify";
  }
}
