import { randomUUID } from "node:crypto";
import type Stripe from "stripe";
import type { SupabaseClient } from "@supabase/supabase-js";

export const AUTOREFILL_CONSENT_VERSION = "2026-11-29";

const objectId = (value: string | { id: string } | null | undefined) =>
  typeof value === "string" ? value : value?.id ?? null;

/** A one-time PaymentIntent is never evidence that a card can be reused. */
export async function verifiedRefillCard(stripe: Stripe, customerId: string, paymentMethodId: string) {
  const pm = await stripe.paymentMethods.retrieve(paymentMethodId);
  if (pm.type !== "card" || !pm.card || objectId(pm.customer) !== customerId) {
    throw new Error("card_setup_required");
  }
  return pm;
}

/** Customer creation is separate from consent and never turns auto-refill on. */
export async function refillCustomerFor(admin: SupabaseClient, stripe: Stripe, userId: string, email?: string | null) {
  const { data, error } = await admin.from("user_autorefill")
    .select("stripe_customer_id").eq("user_id", userId).maybeSingle();
  if (error) throw new Error("billing_storage_unavailable");
  const existing = data?.stripe_customer_id as string | null | undefined;
  if (existing) {
    const customer = await stripe.customers.retrieve(existing).catch((error: unknown) => {
      // A stale customer can be replaced during explicit setup. Never treat a
      // network failure or rejected credentials as a missing customer.
      const failure = error as { code?: string; statusCode?: number };
      if (failure?.code === "resource_missing" && failure.statusCode === 404) return null;
      throw error;
    });
    if (customer && !customer.deleted) {
      if (customer.metadata?.user_id && customer.metadata.user_id !== userId) throw new Error("customer_owner_mismatch");
      return existing;
    }
  }
  const customer = await stripe.customers.create(
    { email: email || undefined, metadata: { user_id: userId } },
    { idempotencyKey: `om-refill-customer:${userId}:${existing ?? "first"}` },
  );
  const saved = await admin.from("user_autorefill").upsert({
    user_id: userId, stripe_customer_id: customer.id, updated_at: new Date().toISOString(),
  }, { onConflict: "user_id" });
  if (saved.error) throw new Error("billing_storage_unavailable");
  return customer.id;
}

/**
 * Only the current, explicitly requested Checkout setup may activate this card.
 * Clearing/replacing setup_session_id cancels old setup webhooks, including one
 * arriving after the member switches auto-refill off or removes their card.
 */
export async function completeRefillCardSetup(
  admin: SupabaseClient, stripe: Stripe, session: Stripe.Checkout.Session, expectedUserId?: string,
) {
  const userId = session.metadata?.user_id;
  if (!userId || (expectedUserId && userId !== expectedUserId) || session.mode !== "setup"
    || session.status !== "complete" || session.metadata?.kind !== "autorefill_setup"
    || session.metadata?.autorefill_consent !== AUTOREFILL_CONSENT_VERSION) {
    throw new Error("invalid_card_setup");
  }
  const customerId = objectId(session.customer);
  const setupId = objectId(session.setup_intent);
  if (!customerId || !setupId) throw new Error("incomplete_card_setup");
  const { data: settings, error } = await admin.from("user_autorefill")
    .select("setup_session_id,stripe_customer_id,consent_reference,refill_credits,refill_price_cents,threshold,enabled,status")
    .eq("user_id", userId).maybeSingle();
  if (error) throw new Error("billing_storage_unavailable");
  if (settings?.setup_session_id !== session.id) {
    return { saved: false, alreadySaved: settings?.consent_reference === setupId && settings.enabled === true && settings.status === "active" };
  }
  if (settings.stripe_customer_id !== customerId
    || String(settings.refill_credits) !== session.metadata.refill_credits
    || String(settings.refill_price_cents) !== session.metadata.refill_price_cents
    || String(settings.threshold) !== session.metadata.threshold) throw new Error("card_setup_settings_changed");

  const setup = await stripe.setupIntents.retrieve(setupId);
  const paymentMethodId = objectId(setup.payment_method);
  if (setup.status !== "succeeded" || setup.usage !== "off_session" || !paymentMethodId
    || objectId(setup.customer) !== customerId || setup.metadata?.user_id !== userId
    || setup.metadata?.kind !== "autorefill" || setup.metadata?.autorefill_consent !== AUTOREFILL_CONSENT_VERSION) {
    throw new Error("card_setup_not_authorized");
  }
  const pm = await verifiedRefillCard(stripe, customerId, paymentMethodId);
  const now = new Date().toISOString();
  const result = await admin.from("user_autorefill").update({
    stripe_payment_method_id: paymentMethodId, card_brand: pm.card?.brand ?? null,
    card_last4: pm.card?.last4 ?? null, enabled: true, status: "active", last_error: null,
    consent_at: now, consent_source: "setup_intent", consent_reference: setup.id,
    setup_session_id: null, setup_requested_at: null, settings_revision: randomUUID(), updated_at: now,
  }).eq("user_id", userId).eq("setup_session_id", session.id)
    .eq("refill_credits", settings.refill_credits).eq("refill_price_cents", settings.refill_price_cents)
    .eq("threshold", settings.threshold).select("user_id").maybeSingle();
  if (result.error) throw new Error("billing_storage_unavailable");
  return { saved: !!result.data, alreadySaved: false };
}
