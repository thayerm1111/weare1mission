import type { createClient } from "@/lib/supabase/server";

type ProfileReader = Pick<NonNullable<ReturnType<typeof createClient>>, "from">;
type AccessProfile = {
  role?: string | null;
  status?: string | null;
  access_expires_at?: string | null;
};

export function memberProfileIsActive(profile: AccessProfile | null | undefined, now = Date.now()): boolean {
  if (profile?.role === "admin") return true;
  if (profile?.status !== "active") return false;
  return profile.access_expires_at == null || Date.parse(profile.access_expires_at) > now;
}

/** Use the already verified caller's id, never an account id supplied by a client. */
export async function memberAccessDenied(client: ProfileReader | null, userId: string | undefined): Promise<Response | null> {
  const reject = (error: string, status: number) => Response.json({ error }, {
    status, headers: { "cache-control": "private, no-store" },
  });
  if (!client) return reject("membership_unavailable", 503);
  if (!userId) return reject("unauthorized", 401);
  try {
    const { data, error } = await client.from("profiles").select("role,status,access_expires_at").eq("id", userId).maybeSingle();
    if (error) return reject("membership_unavailable", 503);
    return memberProfileIsActive(data) ? null : reject("active_membership_required", 403);
  } catch {
    return reject("membership_unavailable", 503);
  }
}
