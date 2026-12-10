import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { allowedWriteOrigin } from "@/lib/nitrous/policy";
import { activeGoldMember } from "@/lib/gold/store";

export const goldJson = (value: unknown, status = 200) => NextResponse.json(value, { status,
  headers: { "Cache-Control": "no-store, private", Vary: "Cookie, Authorization" } });
export async function requireGoldMember(req?: Request) {
  if (req && req.method !== "GET" && !allowedWriteOrigin(req)) return { error: goldJson({ error: "origin_not_allowed" }, 403) } as const;
  const auth = createClient(), admin = createAdminClient();
  if (!auth || !admin) return { error: goldJson({ error: "service_unavailable", detail: "Gold Automation is not configured." }, 503) } as const;
  const result = await auth.auth.getUser();
  if (result.error || !result.data.user) return { error: goldJson({ error: "unauthorized", detail: "Sign in to use Gold Automation." }, 401) } as const;
  const user = result.data.user;
  const profile = await admin.from("profiles").select("role,status,access_expires_at").eq("id", user.id).maybeSingle();
  if (profile.error) return { error: goldJson({ error: "service_unavailable" }, 503) } as const;
  if (!activeGoldMember(profile.data, Date.now())) return { error: goldJson({ error: "access_inactive", detail: "An approved, active One Mission membership is required." }, 403) } as const;
  return { admin, user, isAdmin: profile.data?.role === "admin" && profile.data?.status === "active" } as const;
}
export async function goldBody(req: Request): Promise<Record<string, unknown> | null> {
  if (!req.headers.get("content-type")?.includes("application/json")) return null;
  const raw = await req.text();
  if (raw.length > 4_096) return null;
  try { const body = JSON.parse(raw); return body && typeof body === "object" && !Array.isArray(body) ? body : null; } catch { return null; }
}
export const goldUnavailable = () => goldJson({ error: "service_unavailable", detail: "Gold Automation could not complete that request. Please try again shortly." }, 503);
