import type { User } from "@supabase/supabase-js";

/**
 * Only call with the authenticated user from the server's auth.getUser().
 * Bind each exact email to an existing account ID so a new signup with the
 * same address cannot inherit posting privileges. Never expose the roster.
 */
export function isManualDelegate(user: Pick<User, "id" | "email" | "email_confirmed_at" | "is_anonymous">): boolean {
  const email = user.email?.toLowerCase();
  if (!email || !user.id || !user.email_confirmed_at || user.is_anonymous) return false;
  try {
    const roster = JSON.parse(process.env.STREAM_MANUAL_SENDERS || "{}");
    return roster !== null && typeof roster === "object" && !Array.isArray(roster)
      && Object.keys(roster).length <= 3 && Object.hasOwn(roster, email) && roster[email] === user.id;
  } catch {
    return false;
  }
}
