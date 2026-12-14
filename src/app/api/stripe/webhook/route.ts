import { type NextRequest } from "next/server";
import Stripe from "stripe";
import { fulfillCreditPack } from "@/lib/fulfillCreditPack";
import { createAdminClient } from "@/lib/supabase/admin";
import { syncSubscription, grantSuiteMonth, subscriptionIdOfInvoice } from "@/lib/subscriptionSync";
import { planById, VOICE_PRODUCT_TAG } from "@/lib/voicePlan";
import { handleNitrousStripeEvent } from "@/lib/nitrous/addon";
import { AUTOREFILL_CONSENT_VERSION, completeRefillCardSetup } from "@/lib/autorefill/cardSetup";
import { settleAutoRefillPayment } from "@/lib/autorefill/billing";

type Admin = NonNullable<ReturnType<typeof createAdminClient>>;

/** The Stripe subscription id currently on file for this member, read BEFORE it gets overwritten. */
async function priorSubscriptionId(admin: Admin, userId: string): Promise<string | null> {
  try {
    const { data } = await admin.from("user_subscriptions").select("stripe_subscription_id").eq("user_id", userId).maybeSingle();
    return (data as { stripe_subscription_id?: string | null } | null)?.stripe_subscription_id ?? null;
  } catch { return null; }
}

/**
 * COMMAND CENTER VOICE — a second subscription, and it must never be mistaken for the first.
 *
 * `syncSubscription` above writes `plan: "trading_suite"` for ANY subscription it is handed, and the
 * caller then grants a month of trading credits. Route a voice subscription through it and a member
 * paying for minutes silently receives a month of Suite credits as well. So voice is detected FIRST,
 * by the marker set on the subscription at checkout, and written to its own table.
 *
 * The billing period is stored, not the calendar month: the meter windows on it, so a member
 * subscribing mid-month gets one allowance rather than the tail of one and then a fresh one.
 */
async function syncVoiceSubscription(admin: Admin, stripe: Stripe, subscriptionId: string, userIdHint?: string | null) {
  const s = await stripe.subscriptions.retrieve(subscriptionId) as unknown as {
    id: string; status: string; customer: string | { id: string };
    current_period_start?: number; current_period_end?: number;
    cancel_at_period_end?: boolean; canceled_at?: number | null;
    metadata?: Record<string, string>;
  };
  const userId = userIdHint || s.metadata?.user_id || null;
  if (!userId) return null;
  const iso = (sec?: number | null) => (sec ? new Date(sec * 1000).toISOString() : null);

  await admin.from("cc_voice_subscriptions").upsert({
    user_id: userId,
    status: s.status,
    stripe_customer_id: typeof s.customer === "string" ? s.customer : s.customer?.id ?? null,
    stripe_subscription_id: s.id,
    current_period_start: iso(s.current_period_start),
    current_period_end: iso(s.current_period_end),
    cancel_at_period_end: !!s.cancel_at_period_end,
    canceled_at: iso(s.canceled_at),
    // The plan rides on the subscription's own metadata, so renewals keep the allowance that was bought.
    included_minutes: planById(s.metadata?.plan).includedMinutes,
    updated_at: new Date().toISOString(),
  }, { onConflict: "user_id" });

  return { userId, status: s.status };
}

/** Is this Stripe subscription the voice product rather than the Trading Suite? */
const isVoiceSub = (meta?: Record<string, string> | null) => meta?.product === VOICE_PRODUCT_TAG;

/**
 * Extra minutes, granted once per checkout session.
 *
 * Idempotency comes from the unique constraint on stripe_session_id rather than a separate claim table:
 * Stripe delivers at least once, and a redelivery must not hand out the minutes twice.
 */
async function grantVoiceTopup(admin: Admin, userId: string, sessionId: string, minutes: number, amountUsd: number | null) {
  const { error } = await admin.from("cc_voice_topups").insert({
    user_id: userId, minutes, amount_usd: amountUsd, stripe_session_id: sessionId,
  });
  // 23505 = unique_violation → already granted on an earlier delivery. Anything else, let Stripe retry.
  if (error && (error as { code?: string }).code !== "23505") throw new Error(error.message);
}

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Stripe webhook — the ONLY place credits get added from a purchase. Verifies
 * the signature, and on a completed checkout reads the member id + credit
 * amount from the session metadata and tops up their balance via the
 * service-role RPC. Requires STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET and
 * SUPABASE_SERVICE_ROLE_KEY. Point Stripe at /api/stripe/webhook.
 */
export async function POST(req: NextRequest) {
  const secret = process.env.STRIPE_SECRET_KEY;
  const whSecret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret || !whSecret) return json({ error: "stripe_not_configured" }, 200);

  const sig = req.headers.get("stripe-signature");
  if (!sig) return json({ error: "no_signature" }, 400);
  const raw = await req.text(); // raw body required for signature verification

  const stripe = new Stripe(secret);
  let event: Stripe.Event;
  try {
    event = stripe.webhooks.constructEvent(raw, sig, whSecret);
  } catch (e) {
    const msg = e instanceof Error ? e.message : "bad_signature";
    return json({ error: "invalid_signature", detail: msg.slice(0, 120) }, 400);
  }

  // A settled refill must deliver its credits even if the initiating request lost
  // its connection. The shared settlement function validates the persisted attempt
  // and grants once; unrelated/legacy PaymentIntents cannot mint credits here.
  if (event.type === "payment_intent.succeeded" || event.type === "payment_intent.processing"
    || event.type === "payment_intent.payment_failed" || event.type === "payment_intent.canceled") {
    const payment = event.data.object as Stripe.PaymentIntent;
    if (payment.metadata?.kind === "autorefill" && payment.metadata?.autorefill_attempt_id) {
      const admin = createAdminClient();
      if (!admin) return json({ error: "billing_unavailable" }, 503);
      try {
        await settleAutoRefillPayment(admin, stripe, payment.id);
        return json({ received: true }, 200);
      } catch { return json({ error: "refill_reconciliation_failed" }, 500); }
    }
  }

  // Nitrous is an independent add-on. Route it before every Suite/Pass/voice branch so a
  // $19.99 purchase can never replace the main subscription, grant credits, or cancel it.
  try {
    const admin = createAdminClient();
    if (!admin) return json({ error: "billing_unavailable" }, 503);
    if (await handleNitrousStripeEvent(admin, stripe, event)) return json({ received: true }, 200);
  } catch {
    // Includes a failed product lookup: unknown subscriptions must not fall through to Suite.
    return json({ error: "nitrous_reconciliation_failed" }, 500);
  }

  if (event.type === "checkout.session.async_payment_succeeded") {
    const delayed = event.data.object as Stripe.Checkout.Session;
    if (delayed.mode === "payment" && delayed.metadata?.pack) return deliverPack(delayed, event.id);
    return json({ received: true }, 200);
  }

  if (event.type === "checkout.session.completed") {
    const session = event.data.object as Stripe.Checkout.Session;
    const userId = session.metadata?.user_id;

    // Subscription checkout. VOICE IS CHECKED FIRST — see syncVoiceSubscription. Falling through to
    // the Suite branch would record the wrong plan and grant a month of trading credits for free.
    if (session.mode === "subscription" && session.subscription) {
      const admin = createAdminClient();
      if (!admin) return json({ error: "no_admin_client" }, 200);
      const subId = typeof session.subscription === "string" ? session.subscription : session.subscription.id;

      if (session.metadata?.product === VOICE_PRODUCT_TAG) {
        await syncVoiceSubscription(admin, stripe, subId, userId);
        return json({ received: true }, 200);
      }

      /*
       * UPGRADE SAFETY. user_subscriptions holds one row per member, so activating a new plan
       * OVERWRITES the old one — taking the old stripe_subscription_id with it. Read it FIRST and
       * cancel the old Stripe subscription, or a member upgrading from the $39 Suite to the $99 Pass
       * keeps paying both forever while the row shows only the Pass. Cancelled immediately (not at
       * period end) because they are paying for the superset from right now.
       * Done here rather than when checkout STARTS, so abandoning checkout costs them nothing.
       */
      const prior = userId ? await priorSubscriptionId(admin, userId) : null;
      const res = await syncSubscription(admin, stripe, subId, userId);
      if (res && prior && prior !== subId && res.plan !== "trading_suite") {
        try { await stripe.subscriptions.cancel(prior); } catch { /* already gone / manual cleanup */ }
      }
      if (res && (res.status === "active" || res.status === "trialing")) await grantSuiteMonth(admin, res.userId, res.periodKey, res.monthly);
      return json({ received: true }, 200);
    }

    // One-off voice minutes. Checked before the credit-pack branch because it carries no `credits`
    // field and would otherwise fall through and be silently ignored.
    if (session.metadata?.product === VOICE_PRODUCT_TAG && session.metadata?.kind === "topup" && userId) {
      const admin = createAdminClient();
      if (!admin) return json({ error: "no_admin_client" }, 200);
      const minutes = Number(session.metadata?.minutes || 0);
      if (!Number.isFinite(minutes) || minutes <= 0) return json({ received: true, ignored: "bad_minutes" }, 200);
      try {
        await grantVoiceTopup(admin, userId, session.id, minutes, session.amount_total != null ? session.amount_total / 100 : null);
      } catch (e) {
        // Let Stripe retry rather than leaving a paying member without their minutes.
        return json({ error: "topup_failed", detail: (e instanceof Error ? e.message : "insert").slice(0, 120) }, 500);
      }
      return json({ received: true }, 200);
    }

    // Only a verified, explicitly authorized, current setup session can enable
    // auto-refill. A plain credit purchase never replaces or enables its card.
    if (session.mode === "setup" && session.metadata?.kind === "autorefill_setup") {
      // Old sessions are considered only by the reviewed historical-recovery flow;
      // they have no pending-session marker that can protect a later opt-out.
      if (session.metadata.autorefill_consent !== AUTOREFILL_CONSENT_VERSION) {
        return json({ received: true, ignored: "legacy_setup_requires_reconciliation" }, 200);
      }
      const admin = createAdminClient();
      if (!admin) return json({ error: "billing_unavailable" }, 503);
      try {
        await completeRefillCardSetup(admin, stripe, session);
      } catch { return json({ error: "card_setup_failed" }, 500); }
      return json({ received: true }, 200);
    }

    // Delayed payment confirmation and the signed-in return use the same session key.
    if (session.mode === "payment" && session.metadata?.pack) {
      return deliverPack(session, event.id);
    }
  }

  // Subscription lifecycle → keep user_subscriptions in sync (status, cancel, renewals).
  if (event.type === "customer.subscription.updated" || event.type === "customer.subscription.created" || event.type === "customer.subscription.deleted") {
    const sub = event.data.object as Stripe.Subscription;
    const admin = createAdminClient();
    if (admin) {
      if (isVoiceSub(sub.metadata)) await syncVoiceSubscription(admin, stripe, sub.id, sub.metadata?.user_id);
      else await syncSubscription(admin, stripe, sub.id, sub.metadata?.user_id);
    }
  }

  // Renewal payment → refresh the monthly credit allowance for the new period.
  // The subscription id is read from wherever this API version puts it (subscriptionSync: renewals were being
  // dropped because newer invoices carry it under parent.subscription_details, not invoice.subscription).
  if (event.type === "invoice.paid") {
    const subId = subscriptionIdOfInvoice(event.data.object);
    if (subId) {
      const admin = createAdminClient();
      if (admin) {
        /*
         * A renewal invoice carries no checkout session, so the product marker has to be read off the
         * subscription itself — which is why it is set via subscription_data.metadata at checkout and
         * not only on the session. A voice renewal rolls the billing window forward, which is what
         * resets the minute allowance; it must not touch trading credits.
         */
        const sub = await stripe.subscriptions.retrieve(subId).catch(() => null);
        if (sub && isVoiceSub(sub.metadata as Record<string, string> | undefined)) {
          await syncVoiceSubscription(admin, stripe, subId, (sub.metadata as Record<string, string>)?.user_id);
        } else {
          const res = await syncSubscription(admin, stripe, subId);
          if (res && !res.paused && (res.status === "active" || res.status === "trialing")) await grantSuiteMonth(admin, res.userId, res.periodKey, res.monthly);
        }
      }
    }
  }

  return json({ received: true }, 200);
}

async function deliverPack(session: Stripe.Checkout.Session, eventId: string) {
  const admin = createAdminClient();
  if (!admin) return json({ error: "billing_unavailable" }, 503);
  try {
    const result = await fulfillCreditPack(admin, session, eventId);
    return json({ received: true, result }, 200);
  } catch {
    console.error("credit_pack_fulfillment_failed");
    return json({ error: "credit_failed" }, 500);
  }
}

function json(obj: unknown, status: number) {
  return new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
}
