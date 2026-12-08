import { respond } from "@/app/api/stream/http";
import { CREDIT_COST } from "@/lib/creditConfig";
import { memberAccessDenied } from "@/lib/memberAccess";
import { createAdminClient } from "@/lib/supabase/admin";
import { authedContext } from "@/lib/supabase/bearer";
import { refreshMarketWatch, type CashtrapScan } from "./scan";

type Admin = NonNullable<ReturnType<typeof createAdminClient>>;
export const cost = CREDIT_COST.cashtrap_pass;
export const durationSeconds = 30 * 60;
export const isRequestId = (s: unknown): s is string =>
  typeof s === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);

export function sameOrigin(request: Request) {
  const origin = request.headers.get("origin");
  return !origin || origin === new URL(request.url).origin;
}

export async function scanMember(request: Request) {
  const ctx = await authedContext(request);
  const db = createAdminClient();
  if (!ctx.configured || !db) return { denied: respond({ error: "billing_unavailable" }, 503) };
  if (!ctx.user) return { denied: respond({ error: "unauthorized" }, 401) };
  const denied = await memberAccessDenied(db, ctx.user.id);
  if (denied) return { denied };
  return { db, userId: ctx.user.id };
}

type Pass = { id: string; startsAt: number; expiresAt: number };

export async function activePass(db: Admin, userId: string): Promise<Pass | null> {
  const { data, error } = await db.from("cashtrap_time_passes").select("id,starts_at,expires_at")
    .eq("user_id", userId).gt("expires_at", new Date().toISOString()).order("expires_at", { ascending: false })
    .limit(1).maybeSingle();
  if (error) throw new Error("Pass lookup failed");
  if (!data) return null;
  const startsAt = Math.floor(Date.parse(data.starts_at) / 1000);
  const expiresAt = Math.floor(Date.parse(data.expires_at) / 1000);
  if (!Number.isFinite(startsAt) || !Number.isFinite(expiresAt) || startsAt > Date.now() / 1000) throw new Error("Invalid pass");
  return expiresAt * 1000 > Date.now() ? { id: data.id, startsAt, expiresAt } : null;
}

export function passState(pass: Pick<Pass, "startsAt" | "expiresAt"> | null) {
  const serverNow = Math.floor(Date.now() / 1000);
  return { active: !!pass && serverNow < pass.expiresAt, startsAt: pass?.startsAt ?? null,
    expiresAt: pass?.expiresAt ?? null, serverNow, cost, durationSeconds };
}

export function compactScan(scan: CashtrapScan) {
  return {
    window: scan.window, purchaseWindow: scan.purchaseWindow, expiresAt: scan.expiresAt,
    watchExpiresAt: scan.watchExpiresAt, freshCount: scan.freshCount, broker: scan.broker,
    records: scan.records.map(({ pair, payout }) => ({ pair, payout })),
  };
}

export type Receipt = { requestId: string; watchExpiresAt: number; snapshot: unknown; accessType: "pass" | "legacy" };
export async function readWatch(db: Admin, userId: string, requestId: string | null): Promise<Receipt | null> {
  let query = db.from("cashtrap_scan_receipts").select("request_id,watch_expires_at,snapshot,pass_id")
    .eq("user_id", userId).not("completed_at", "is", null);
  query = requestId ? query.eq("request_id", requestId) : query.gt("watch_expires_at", new Date().toISOString());
  const { data, error } = await query.order("completed_at", { ascending: false }).limit(1).maybeSingle();
  if (error) throw new Error("Watch lookup failed");
  if (!data) return null;
  const watchExpiresAt = Math.floor(Date.parse(data.watch_expires_at) / 1000);
  if (!Number.isFinite(watchExpiresAt)) throw new Error("Invalid watch expiry");
  return { requestId: data.request_id, watchExpiresAt, snapshot: data.snapshot, accessType: data.pass_id ? "pass" : "legacy" };
}

export async function watchResponse(receipt: Receipt, firstScan?: CashtrapScan) {
  const expired = () => Date.now() >= receipt.watchExpiresAt * 1000;
  const ended = () => respond({ error: "watch_expired", requestId: receipt.requestId }, 410);
  if (expired()) return ended();
  try {
    const scan = firstScan && firstScan.expiresAt * 1000 > Date.now()
      ? firstScan : await refreshMarketWatch(receipt.snapshot);
    if (expired()) return ended();
    if (scan.expiresAt * 1000 <= Date.now()) return respond({ error: "watch_refresh_pending", requestId: receipt.requestId }, 503);
    // Stored strategy input uses whole candle windows; the client receives the actual access deadline.
    return respond({ scan: { ...scan, watchExpiresAt: receipt.watchExpiresAt }, requestId: receipt.requestId,
      watchExpiresAt: receipt.watchExpiresAt, accessType: receipt.accessType, cost: 0 });
  } catch {
    return expired() ? ended() : respond({ error: "watch_refresh_pending", requestId: receipt.requestId }, 503);
  }
}
