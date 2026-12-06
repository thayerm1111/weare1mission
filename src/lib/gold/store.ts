import { createAdminClient } from "../supabase/admin";
import { validatePaperState, type GoldPaperState } from "./paper";
import type { GoldBar, GoldSnapshot, GoldTimeframe } from "./types";
import type { GoldQuote } from "./data";

export type GoldAdmin = NonNullable<ReturnType<typeof createAdminClient>>;
export type StoredPaper = { revision: number; state: GoldPaperState };
export type StoredGoldMarket = {
  snapshot: GoldSnapshot | null; frames: Record<GoldTimeframe, GoldBar[]>;
  quote: GoldQuote | null;
  worker_heartbeat_at: string; error: string | null;
};
export async function readPaper(admin: GoldAdmin, userId: string): Promise<StoredPaper | null> {
  const result = await admin.from("gold_paper_accounts").select("revision,state").eq("user_id", userId).maybeSingle();
  if (result.error) throw new Error("paper_storage_unavailable");
  if (!result.data) return null;
  const state = validatePaperState(result.data.state);
  if (!state || !Number.isSafeInteger(result.data.revision)) throw new Error("paper_state_invalid");
  return { revision: result.data.revision, state };
}
export async function savePaper(admin: GoldAdmin, userId: string, revision: number, state: GoldPaperState): Promise<boolean> {
  if (!validatePaperState(state)) throw new Error("paper_state_invalid");
  const result = await admin.rpc("gold_paper_compare_and_set", { p_user_id: userId, p_revision: revision, p_state: state });
  if (result.error) throw new Error("paper_storage_unavailable");
  return result.data === true;
}
export async function readGoldMarket(admin: GoldAdmin): Promise<StoredGoldMarket | null> {
  const result = await admin.from("gold_market_state").select("snapshot,frames,quote,worker_heartbeat_at,error").eq("id", "latest").maybeSingle();
  if (result.error) throw new Error("gold_storage_unavailable");
  return result.data as StoredGoldMarket | null;
}
export function activeGoldMember(profile: { role?: unknown; status?: unknown; access_expires_at?: unknown } | null, now: number): boolean {
  if (!profile) return false;
  if (profile.role === "admin") return true;
  if (profile.status !== "active") return false;
  if (profile.access_expires_at == null) return true;
  const expiry = typeof profile.access_expires_at === "string" ? Date.parse(profile.access_expires_at) : NaN;
  return Number.isFinite(expiry) && expiry > now;
}
