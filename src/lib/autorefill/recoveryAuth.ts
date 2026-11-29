import { createHash, timingSafeEqual } from "node:crypto";

const MAX_LIFETIME_MS = 24 * 60 * 60 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type RecoveryEnvironment = {
  BILLING_RECOVERY_AUTH?: string;
  BILLING_RECOVERY_AUTH_ISSUED_AT?: string;
  BILLING_RECOVERY_AUTH_EXPIRES_AT?: string;
};

/** This credential is accepted only by the auto-refill recovery route. Never read it from a URL. */
export function validRecoveryCredential(headers: Headers, env: RecoveryEnvironment, now = Date.now()): boolean {
  const expected = env.BILLING_RECOVERY_AUTH ?? "";
  if (!/^[\x21-\x7e]{32,512}$/.test(expected)) return false;
  const issued = Date.parse(env.BILLING_RECOVERY_AUTH_ISSUED_AT ?? "");
  const expires = Date.parse(env.BILLING_RECOVERY_AUTH_EXPIRES_AT ?? "");
  if (!Number.isFinite(now) || !Number.isFinite(issued) || !Number.isFinite(expires) ||
      issued > now || expires <= now || expires <= issued || expires - issued > MAX_LIFETIME_MS) return false;
  const authorization = headers.get("authorization");
  const bearer = authorization?.startsWith("Bearer ") ? authorization.slice(7) : null;
  const dedicated = headers.get("x-billing-recovery-auth");
  if (bearer && dedicated && bearer !== dedicated) return false;
  const given = dedicated ?? bearer ?? "";
  if (!given || given.length > 512) return false;
  // Equal-sized hashes keep secret comparison constant-time, including wrong-length input.
  return timingSafeEqual(createHash("sha256").update(given).digest(), createHash("sha256").update(expected).digest());
}

export type RecoveryAuthorization = { ok: true; mode: "admin" | "maintenance" } | { ok: false };

export async function authorizeRecoveryRequest(
  headers: Headers,
  env: RecoveryEnvironment,
  gate: () => Promise<{ ok: boolean }>,
  now = Date.now(),
): Promise<RecoveryAuthorization> {
  if (validRecoveryCredential(headers, env, now)) return { ok: true, mode: "maintenance" };
  try { if ((await gate()).ok) return { ok: true, mode: "admin" }; } catch { /* fail closed */ }
  return { ok: false };
}

export function parseRecoveryPage(params: URLSearchParams): { limit: number; after: string | null } | null {
  if ([...params.keys()].some((key) => key !== "limit" && key !== "after")) return null;
  if (params.getAll("limit").length > 1 || params.getAll("after").length > 1) return null;
  const raw = params.get("limit") ?? "10";
  const limit = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isInteger(limit) || limit < 1 || limit > 25) return null;
  const after = params.get("after");
  if (after !== null && !UUID.test(after)) return null;
  return { limit, after };
}

export type RecoveryRequest = { action: "recover"; dryRun: boolean; userIds: string[] };

/** Only server-owned refill settings can determine a payment amount, card, or customer. */
export function parseRecoveryRequest(body: unknown): RecoveryRequest | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const value = body as Record<string, unknown>;
  if (Object.keys(value).some((key) => !["action", "dryRun", "userIds"].includes(key))) return null;
  if (value.action !== "recover" || (value.dryRun !== undefined && typeof value.dryRun !== "boolean")) return null;
  if (!Array.isArray(value.userIds) || value.userIds.length < 1 || value.userIds.length > 5) return null;
  if (!value.userIds.every((id): id is string => typeof id === "string" && UUID.test(id))) return null;
  if (new Set(value.userIds).size !== value.userIds.length) return null;
  return { action: "recover", dryRun: value.dryRun !== false, userIds: value.userIds };
}
