import type Stripe from "stripe";
import type { SupabaseClient } from "@supabase/supabase-js";
import { AUTOREFILL, packById } from "@/lib/creditConfig";

// Only pass a signed Stripe event or a session retrieved using the server's key.
export async function fulfillCreditPack(admin: SupabaseClient, session: Stripe.Checkout.Session, eventId: string | null) {
  const user = session.metadata?.user_id;
  const id = session.metadata?.pack;
  const pack = id === "refill" ? { credits: AUTOREFILL.manualCredits, priceUsd: AUTOREFILL.manualPriceCents / 100 }
    : packById(id || "");
  if (!user || !pack || session.mode !== "payment" || session.status !== "complete" ||
      session.currency !== "usd" || session.client_reference_id !== user ||
      session.amount_total !== Math.round(pack.priceUsd * 100) ||
      Number(session.metadata?.credits) !== pack.credits) throw new Error("pack_mismatch");
  if (session.payment_status !== "paid") return "pending";
  const { data, error } = await admin.rpc("fulfill_credit_pack", {
    p_session: session.id, p_event: eventId, p_user: user, p_amount: pack.credits, p_kind: "pack_" + id,
  });
  if (error || (data !== "credited" && data !== "duplicate")) throw new Error("grant_failed");
  return data as "credited" | "duplicate";
}
