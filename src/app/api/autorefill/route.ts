import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import Stripe from "stripe";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { AUTOREFILL, AUTOREFILL_OPTIONS } from "@/lib/creditConfig";
import { memberAccessDenied } from "@/lib/memberAccess";
import { AUTOREFILL_CONSENT_VERSION, completeRefillCardSetup, refillCustomerFor, verifiedRefillCard } from "@/lib/autorefill/cardSetup";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const json = (o: unknown, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json", "cache-control": "no-store" } });
type Row = {
  enabled?: boolean; status?: string; threshold?: number; refill_credits?: number; refill_price_cents?: number;
  stripe_customer_id?: string | null; stripe_payment_method_id?: string | null; card_brand?: string | null;
  card_last4?: string | null; last_error?: string | null; consent_at?: string | null;
  consent_source?: string | null; consent_reference?: string | null; setup_session_id?: string | null; updated_at?: string; settings_revision?: string;
};
const hasConsent = (r: Row | null) => !!(r?.consent_at && r.consent_source && r.consent_reference);

export async function GET() {
  const supabase = createClient();
  if (!supabase) return json({ error: "unauthorized" }, 401);
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return json({ error: "unauthorized" }, 401);
  const admin = createAdminClient();
  if (!admin) return json({ error: "billing_unavailable" }, 503);
  const { data, error } = await admin.from("user_autorefill").select("*").eq("user_id", user.id).maybeSingle();
  if (error) return json({ error: "billing_unavailable" }, 503);
  const r = data as Row | null;
  const needsAuthorization = !!r?.enabled && !hasConsent(r);
  return json({
    ok: true, enabled: !!r?.enabled, status: r?.status || "active", hasCard: !!r?.stripe_payment_method_id,
    needsAuthorization, setupPending: !!r?.setup_session_id,
    card: r?.stripe_payment_method_id ? { brand: r.card_brand || null, last4: r.card_last4 || null } : null,
    needsCardSetup: (!!r?.stripe_payment_method_id && !hasConsent(r)) || r?.status === "paused" || r?.status === "requires_setup",
    threshold: r?.threshold ?? AUTOREFILL.threshold, refillCredits: r?.refill_credits ?? AUTOREFILL.credits,
    refillPriceCents: r?.refill_price_cents ?? AUTOREFILL.priceCents,
    manualCredits: AUTOREFILL.manualCredits, manualPriceCents: AUTOREFILL.manualPriceCents,
    options: AUTOREFILL_OPTIONS, consentVersion: AUTOREFILL_CONSENT_VERSION,
  });
}

export async function POST(req: NextRequest) {
  const authorization = req.headers.get("authorization");
  const bearerToken = /^Bearer (\S+)$/.exec(authorization ?? "")?.[1];
  if (authorization && !bearerToken) return json({ error: "unauthorized" }, 401);
  const supabase = createClient();
  if (!supabase) return json({ error: "unauthorized" }, 401);
  const { data: { user } } = await supabase.auth.getUser(bearerToken);
  if (!user) return json({ error: "unauthorized" }, 401);
  const origin = new URL(req.url).origin;
  const givenOrigin = req.headers.get("origin");
  const bearer = !!bearerToken;
  const nativeOrigin = givenOrigin && ["capacitor://localhost", "https://localhost", "http://localhost"].includes(givenOrigin);
  if (givenOrigin !== origin && !(bearer && (!givenOrigin || nativeOrigin))) return json({ error: "invalid_origin" }, 403);
  const admin = createAdminClient();
  if (!admin) return json({ error: "billing_unavailable" }, 503);
  let body: { action?: string; enabled?: boolean; credits?: number; consent?: boolean; sessionId?: string;
    expectedTerms?: { credits?: number; priceCents?: number; threshold?: number };
    authorizedTerms?: { credits?: number; priceCents?: number; threshold?: number } };
  try { body = await req.json(); } catch { return json({ error: "invalid_request" }, 400); }
  const action = String(body.action || "");
  const now = new Date().toISOString();

  // Opt-out must work even if Stripe is unavailable or membership has expired.
  if (action === "toggle" && body.enabled === false) {
    const saved = await admin.from("user_autorefill").upsert({
      user_id: user.id, enabled: false, setup_session_id: null, setup_requested_at: null, settings_revision: randomUUID(), updated_at: now,
    }, { onConflict: "user_id" });
    return saved.error ? json({ error: "billing_unavailable" }, 503) : json({ ok: true, enabled: false });
  }
  if (action === "removecard") {
    // Forget this token; do not detach a card a separate subscription may use.
    const saved = await admin.from("user_autorefill").upsert({
      user_id: user.id, enabled: false, stripe_payment_method_id: null, card_brand: null, card_last4: null,
      consent_at: null, consent_source: null, consent_reference: null,
      setup_session_id: null, setup_requested_at: null, settings_revision: randomUUID(), updated_at: now,
    }, { onConflict: "user_id" });
    return saved.error ? json({ error: "billing_unavailable" }, 503) : json({ ok: true });
  }

  const denied = await memberAccessDenied(supabase, user.id);
  if (denied) return denied;
  const secret = process.env.STRIPE_SECRET_KEY;
  if (!secret) return json({ error: "stripe_not_configured", detail: "Payments are temporarily unavailable." }, 503);
  const stripe = new Stripe(secret);
  // Create the settings row without replacing any concurrent existing choices.
  const initialized = await admin.from("user_autorefill").upsert({
    user_id: user.id, enabled: false, threshold: AUTOREFILL.threshold,
    refill_credits: AUTOREFILL.credits, refill_price_cents: AUTOREFILL.priceCents,
  }, { onConflict: "user_id", ignoreDuplicates: true });
  if (initialized.error) return json({ error: "billing_unavailable" }, 503);
  const { data, error } = await admin.from("user_autorefill").select("*").eq("user_id", user.id).maybeSingle();
  if (error || !data) return json({ error: "billing_unavailable" }, 503);
  const settings = data as Row;
  if (["setup", "plan", "toggle"].includes(action)) {
    const terms = body.expectedTerms;
    if (!terms || terms.credits !== settings.refill_credits || terms.priceCents !== settings.refill_price_cents || terms.threshold !== settings.threshold) {
      return json({ error: "terms_changed", detail: "Your refill settings changed. Refresh to review the current amount before continuing." }, 409);
    }
    const approved = body.authorizedTerms;
    if (action !== "plan" && (!approved || approved.credits !== settings.refill_credits
      || approved.priceCents !== settings.refill_price_cents || approved.threshold !== settings.threshold)) {
      return json({ error: "terms_changed", detail: "Review the current refill amount and authorize it again." }, 409);
    }
  }

  if (action === "plan") {
    const option = AUTOREFILL_OPTIONS.find(o => o.credits === Number(body.credits));
    if (!option) return json({ error: "bad_plan", detail: "Choose one of the available refill amounts." }, 400);
    if (body.authorizedTerms?.credits !== option.credits || body.authorizedTerms?.priceCents !== option.priceCents
      || body.authorizedTerms?.threshold !== settings.threshold) {
      return json({ error: "terms_changed", detail: "This refill amount changed. Refresh to review and authorize its current price." }, 409);
    }
    if (settings?.enabled && body.consent !== true) return json({ error: "needs_consent", detail: "Confirm the new automatic refill amount first." }, 400);
    const patch: Record<string, unknown> = {
      user_id: user.id, refill_credits: option.credits, refill_price_cents: option.priceCents,
      setup_session_id: null, setup_requested_at: null, settings_revision: randomUUID(), updated_at: now,
    };
    // An amount change cannot rehabilitate an invalid card or invent past consent.
    if (settings?.enabled && hasConsent(settings) && settings.status === "active") {
      patch.consent_at = now; patch.consent_source = "member_plan"; patch.consent_reference = randomUUID();
    }
    const saved = await admin.from("user_autorefill").update(patch).eq("user_id", user.id)
      .eq("settings_revision", settings.settings_revision!).select("user_id").maybeSingle();
    return saved.error || !saved.data ? json({ error: "settings_changed", detail: "Your settings changed. Refresh and try again." }, 409)
      : json({ ok: true, refillCredits: option.credits, refillPriceCents: option.priceCents });
  }

  if (action === "setup") {
    if (body.consent !== true) return json({ error: "needs_consent", detail: "Please authorize the displayed auto-refill amount and threshold." }, 400);
    const pendingId = `pending:${randomUUID()}`;
    const reserved = await admin.from("user_autorefill").update({
      setup_session_id: pendingId, setup_requested_at: now, settings_revision: randomUUID(), updated_at: now,
    }).eq("user_id", user.id).eq("settings_revision", settings.settings_revision!).select("user_id").maybeSingle();
    if (reserved.error || !reserved.data) return json({ error: "settings_changed", detail: "Your settings changed. Refresh and try again." }, 409);
    try {
      const customerId = await refillCustomerFor(admin, stripe, user.id, user.email);
      const credits = settings?.refill_credits ?? AUTOREFILL.credits;
      const cents = settings?.refill_price_cents ?? AUTOREFILL.priceCents;
      const threshold = settings?.threshold ?? AUTOREFILL.threshold;
      const metadata = {
        user_id: user.id, kind: "autorefill_setup", autorefill_consent: AUTOREFILL_CONSENT_VERSION,
        refill_credits: String(credits), refill_price_cents: String(cents), threshold: String(threshold),
      };
      const session = await stripe.checkout.sessions.create({
        mode: "setup", customer: customerId, payment_method_types: ["card"], client_reference_id: user.id,
        metadata, setup_intent_data: { metadata: { ...metadata, kind: "autorefill" } },
        custom_text: { submit: { message: `Authorize automatic charges of $${(cents / 100).toFixed(2)} for ${credits} credits whenever your balance is below ${threshold}. Repeats as credits are used until you switch it off in your One Mission account. No payment is taken on this card-setup screen.` } },
        success_url: `${origin}/portal/credits?autorefill=setup&session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${origin}/portal/credits?autorefill=cancel`,
      });
      const saved = await admin.from("user_autorefill").update({
        setup_session_id: session.id, setup_requested_at: now, settings_revision: randomUUID(), threshold, refill_credits: credits,
        refill_price_cents: cents, updated_at: now,
      }).eq("user_id", user.id).eq("setup_session_id", pendingId).select("user_id").maybeSingle();
      if (saved.error || !saved.data) {
        await stripe.checkout.sessions.expire(session.id).catch(() => null);
        throw new Error("billing_storage_unavailable");
      }
      return json({ ok: true, url: session.url });
    } catch {
      await admin.from("user_autorefill").update({ setup_session_id: null, setup_requested_at: null })
        .eq("user_id", user.id).eq("setup_session_id", pendingId);
      return json({ error: "checkout_failed", detail: "We couldn't start secure card setup. Please try again." }, 502);
    }
  }

  if (action === "confirm_setup") {
    if (!body.sessionId || !/^cs_[A-Za-z0-9_]+$/.test(body.sessionId)) return json({ error: "invalid_setup" }, 400);
    try {
      const session = await stripe.checkout.sessions.retrieve(body.sessionId);
      const result = await completeRefillCardSetup(admin, stripe, session, user.id);
      return json({ ok: true, active: result.saved || result.alreadySaved });
    } catch { return json({ error: "setup_not_confirmed", detail: "Card setup isn't confirmed yet. Please refresh or try setting up the card again." }, 409); }
  }

  if (action === "toggle") {
    if (body.enabled !== true || body.consent !== true) return json({ error: "needs_consent", detail: "Please authorize the displayed automatic refill terms." }, 400);
    if (!settings?.stripe_customer_id || !settings.stripe_payment_method_id || !hasConsent(settings)
      || settings.status !== "active") return json({ error: "needs_card", detail: "Authorize your card through secure setup to enable auto-refill." }, 409);
    try {
      await verifiedRefillCard(stripe, settings.stripe_customer_id, settings.stripe_payment_method_id);
      const saved = await admin.from("user_autorefill").update({
        enabled: true, last_error: null, consent_at: now, consent_source: "member_toggle", consent_reference: randomUUID(),
        setup_session_id: null, setup_requested_at: null, settings_revision: randomUUID(), updated_at: now,
      }).eq("user_id", user.id).eq("stripe_customer_id", settings.stripe_customer_id)
        .eq("stripe_payment_method_id", settings.stripe_payment_method_id).eq("status", "active").eq("settings_revision", settings.settings_revision!)
        .select("user_id").maybeSingle();
      if (saved.error || !saved.data) return json({ error: "billing_unavailable" }, 503);
      return json({ ok: true, enabled: true });
    } catch { return json({ error: "needs_card", detail: "This card needs to be authorized again through secure setup." }, 409); }
  }

  if (action === "manual") {
    try {
      // A missing or outdated refill customer must not prevent a one-time purchase.
      const session = await stripe.checkout.sessions.create({
        mode: "payment", customer_email: user.email || undefined, payment_method_types: ["card"], client_reference_id: user.id,
        line_items: [{ quantity: 1, price_data: { currency: "usd", unit_amount: AUTOREFILL.manualPriceCents,
          product_data: { name: `1 Mission — ${AUTOREFILL.manualCredits} credits`, description: "One-time credit top-up. Does not enable auto-refill." } } }],
        payment_intent_data: { metadata: { user_id: user.id, credits: String(AUTOREFILL.manualCredits), pack: "refill" } },
        metadata: { user_id: user.id, credits: String(AUTOREFILL.manualCredits), pack: "refill", kind: "manual_topup" },
        success_url: `${origin}/portal/credits?success=1&pack_session={CHECKOUT_SESSION_ID}`, cancel_url: `${origin}/portal/credits?canceled=1`,
        managed_payments: { enabled: false },
      } as Stripe.Checkout.SessionCreateParams);
      return json({ ok: true, url: session.url });
    } catch { return json({ error: "checkout_failed", detail: "We couldn't start checkout. Please try again." }, 502); }
  }
  return json({ error: "bad_action" }, 400);
}
