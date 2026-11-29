import { TIERS, type Tier } from "@/lib/access";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MEMBER_COLUMNS = "id, email, full_name, role, tier, status, is_creator, created_at, conectiv_username, conectiv_id, access_expires_at";
const NATIVE_ORIGINS = new Set(["capacitor://localhost", "https://localhost", "http://localhost"]);
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

type MemberPatch = {
  status?: "active" | "suspended";
  tier?: Tier;
  is_creator?: boolean;
  access_expires_at?: string | null;
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

function failure(error: string, detail: string, status: number): Response {
  return json({ ok: false, error, detail }, status);
}

/** Cookie writes are same-origin. Native clients must supply a verified bearer token. */
function allowedOrigin(request: Request, bearer: string | undefined): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return Boolean(bearer);
  if (origin === new URL(request.url).origin) return true;
  return Boolean(bearer) && NATIVE_ORIGINS.has(origin);
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Require a real calendar date and an explicit timezone, not Date.parse's loose input forms. */
function validTimestamp(value: string): boolean {
  const parts = /^(\d{4})-(\d{2})-(\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,6})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(value);
  if (!parts) return false;
  const year = Number(parts[1]);
  const month = Number(parts[2]);
  const day = Number(parts[3]);
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return year > 0 && month >= 1 && month <= 12 && day >= 1 && day <= days[month - 1]
    && Number.isFinite(Date.parse(value));
}

function checkedPatch(value: unknown): MemberPatch | null {
  if (!record(value) || Object.keys(value).length === 0) return null;
  const patch: MemberPatch = {};
  for (const [field, next] of Object.entries(value)) {
    switch (field) {
      case "status":
        if (next !== "active" && next !== "suspended") return null;
        patch.status = next;
        break;
      case "tier":
        if (typeof next !== "string" || !TIERS.includes(next as Tier)) return null;
        patch.tier = next as Tier;
        break;
      case "is_creator":
        if (typeof next !== "boolean") return null;
        patch.is_creator = next;
        break;
      case "access_expires_at":
        if (next !== null && (typeof next !== "string" || !validTimestamp(next))) return null;
        patch.access_expires_at = next;
        break;
      default:
        return null;
    }
  }
  return patch;
}

function matchesPatch(member: Record<string, unknown>, patch: MemberPatch): boolean {
  return Object.entries(patch).every(([field, expected]) => {
    if (field === "access_expires_at" && expected !== null) {
      const saved = member[field];
      return typeof saved === "string" && Date.parse(saved) === Date.parse(expected as string);
    }
    return member[field] === expected;
  });
}

/** Verify the actor server-side and confirm the persisted row before reporting success. */
export async function POST(request: Request): Promise<Response> {
  try {
    const authorization = request.headers.get("authorization");
    // Match server.ts exactly: this form also scopes its database client to the verified token.
    const bearer = /^Bearer (\S+)$/.exec(authorization ?? "")?.[1];
    if (!allowedOrigin(request, bearer)) {
      return failure("origin_not_allowed", "Open the member admin page and try again.", 403);
    }
    if (authorization && !bearer) {
      return failure("unauthorized", "Your sign-in could not be verified. Please sign in again.", 401);
    }

    const supabase = createClient();
    if (!supabase) return failure("service_unavailable", "Member updates are temporarily unavailable. Please try again.", 503);
    const authenticated = bearer ? await supabase.auth.getUser(bearer) : await supabase.auth.getUser();
    if (authenticated.error || !authenticated.data.user) {
      return failure("unauthorized", "Your sign-in could not be verified. Please refresh and try again.", 401);
    }

    const admin = createAdminClient();
    if (!admin) return failure("service_unavailable", "Member updates are temporarily unavailable. Please try again.", 503);
    const actor = await admin.from("profiles").select("role").eq("id", authenticated.data.user.id).maybeSingle();
    if (actor.error) return failure("authorization_unavailable", "Your admin access could not be verified. Please try again.", 503);
    if (!actor.data || actor.data.role !== "admin") {
      return failure("forbidden", "An administrator account is required to update members.", 403);
    }

    let body: unknown;
    try { body = await request.json(); }
    catch { return failure("bad_request", "The member update was invalid. Please refresh and try again.", 400); }
    if (!record(body) || Object.keys(body).length !== 2 || !Object.hasOwn(body, "id") || !Object.hasOwn(body, "patch")
      || typeof body.id !== "string" || !UUID.test(body.id)) {
      return failure("bad_request", "Choose a valid member and update before trying again.", 400);
    }
    const patch = checkedPatch(body.patch);
    if (!patch) return failure("invalid_patch", "Choose a valid status, tier, creator setting, or access expiration.", 400);

    const id = body.id.toLowerCase();
    // Preserve the caller's auth.uid() for the admin RLS policy and profile-protection triggers.
    const updated = await supabase.from("profiles").update(patch).eq("id", id).select(MEMBER_COLUMNS).maybeSingle();
    if (updated.error) return failure("update_failed", "The member update could not be saved. Please refresh and try again.", 503);
    if (!updated.data) return failure("member_not_found", "This member could not be found. Please refresh the member list.", 404);
    if (updated.data.id !== id) return failure("update_failed", "The member update could not be confirmed. Please refresh and try again.", 503);
    if (!matchesPatch(updated.data, patch)) {
      return failure("update_not_applied", "The saved member does not match the requested changes. Please refresh and try again.", 409);
    }
    return json({ ok: true, member: updated.data });
  } catch {
    return failure("service_unavailable", "The member update could not be confirmed. Please refresh and try again.", 503);
  }
}
