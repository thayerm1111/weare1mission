import { randomUUID } from "node:crypto";
import type Stripe from "stripe";
import type { SupabaseClient } from "@supabase/supabase-js";
import { AUTOREFILL } from "../creditConfig";

type Admin = SupabaseClient;
export type AutoRefillStatus = "credited" | "already_credited" | "pending" | "requires_action" | "requires_setup"
  | "retryable" | "reconciliation_required" | "paid_uncredited" | "skipped" | "busy";
export type AutoRefillResult = {
  userId: string; status: AutoRefillStatus; reason?: string; attemptId?: string; paymentIntentId?: string;
  credits?: number; amountCents?: number; balance?: number;
};
export type AutoRefillAttempt = {
  id: string; user_id: string; state: string; idempotency_key: string; stripe_payment_intent_id: string | null;
  amount_cents: number; credits: number; currency: string; customer_id: string; payment_method_id: string;
  consent_at: string; consent_source: string; consent_reference: string; settings_revision: string;
  created_at: string; submitted_at: string | null; credited_at: string | null; closed_at: string | null;
  lease_owner: string | null; lease_expires_at: string | null; next_retry_at: string | null;
  error_code: string | null; error_detail: string | null;
};

/** A verified payment with failed fulfillment must make the webhook retry. The runner exposes its result. */
export class AutoRefillBillingError extends Error {
  constructor(public result: AutoRefillResult) { super(result.reason ?? result.status); }
}

const REQUEST = { timeout: 15_000, maxNetworkRetries: 0 };
const SAFE_REPLAY_MS = 23 * 60 * 60_000; // Stripe keys are retained at least 24h; never rely on an expired key.
const COOLDOWN_MS = 15 * 60_000;
const UUID = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;
const idOf = (v: string | { id: string } | null | undefined) => typeof v === "string" ? v : v?.id ?? null;
const resultOf = (a: AutoRefillAttempt, status: AutoRefillStatus, reason?: string): AutoRefillResult => ({
  userId: a.user_id, status, ...(reason ? { reason } : {}), attemptId: a.id,
  ...(a.stripe_payment_intent_id ? { paymentIntentId: a.stripe_payment_intent_id } : {}),
  credits: a.credits, amountCents: a.amount_cents,
});
const fail = (a: AutoRefillAttempt, status: AutoRefillStatus, reason: string): never => { throw new AutoRefillBillingError(resultOf(a, status, reason)); };

async function readAttempt(admin: Admin, id: string): Promise<AutoRefillAttempt> {
  const r = await admin.from("autorefill_attempts").select("*").eq("id", id).maybeSingle();
  if (r.error || !r.data) throw new AutoRefillBillingError({ userId: "", status: "reconciliation_required", attemptId: id, reason: "attempt_unavailable" });
  return r.data as AutoRefillAttempt;
}

async function recordAttempt(admin: Admin, a: AutoRefillAttempt, state: string, options: {
  owner?: string; paymentId?: string; reason?: string; detail?: string; close?: boolean; retrySeconds?: number;
} = {}): Promise<AutoRefillAttempt> {
  const r = await admin.rpc("autorefill_record_attempt", {
    p_attempt: a.id, p_owner: options.owner ?? null, p_payment_intent: options.paymentId ?? a.stripe_payment_intent_id,
    p_state: state, p_error_code: options.reason ?? null, p_error_detail: options.detail ?? null,
    p_close: options.close ?? false, p_retry_seconds: options.retrySeconds ?? 0,
  });
  if (r.error || !r.data?.ok || !r.data.attempt) fail(a, "retryable", "attempt_update_failed");
  return r.data.attempt as AutoRefillAttempt;
}

function verifyPayment(a: AutoRefillAttempt, p: Stripe.PaymentIntent) {
  // A declined PaymentIntent may clear payment_method; its last error still identifies the card.
  // Successful payments always require the actual settled payment_method.
  const paymentMethod = idOf(p.payment_method) ?? (p.status !== "succeeded" ? idOf(p.last_payment_error?.payment_method) : null);
  if (p.metadata?.kind !== "autorefill" || p.metadata?.autorefill_attempt_id !== a.id || p.metadata?.user_id !== a.user_id
    || Number(p.metadata?.credits) !== a.credits || p.amount !== a.amount_cents || p.currency !== a.currency
    || idOf(p.customer) !== a.customer_id || paymentMethod !== a.payment_method_id
    || (a.stripe_payment_intent_id && a.stripe_payment_intent_id !== p.id)) {
    fail({ ...a, stripe_payment_intent_id: p.id }, p.status === "succeeded" ? "paid_uncredited" : "reconciliation_required", "payment_mismatch");
  }
}

async function settleVerifiedPayment(admin: Admin, a: AutoRefillAttempt, p: Stripe.PaymentIntent): Promise<AutoRefillResult> {
  verifyPayment(a, p);
  const paid = { ...a, stripe_payment_intent_id: p.id };
  if (p.status === "succeeded") {
    if (p.amount_received !== a.amount_cents) fail(paid, "paid_uncredited", "payment_amount_not_settled");
    const r = await admin.rpc("autorefill_credit_attempt", {
      p_attempt: a.id, p_payment_intent: p.id, p_amount_received: p.amount_received, p_currency: p.currency,
      p_customer: idOf(p.customer), p_payment_method: idOf(p.payment_method),
    });
    if (r.error || !r.data?.ok) {
      // Preserve an actionable state when the balance/ledger write failed but storage remains available.
      await recordAttempt(admin, paid, "succeeded", { paymentId: p.id, reason: "credit_delivery_failed" }).catch(() => {});
      fail(paid, "paid_uncredited", "credit_delivery_failed");
    }
    return { ...resultOf(paid, r.data.already ? "already_credited" : "credited"), balance: Number(r.data.balance) };
  }
  if (a.credited_at) return resultOf(paid, "already_credited");
  if (p.status === "processing") {
    await recordAttempt(admin, paid, "processing", { paymentId: p.id, retrySeconds: 60 });
    return resultOf(paid, "pending", "payment_processing");
  }
  if (p.status === "requires_action") {
    await recordAttempt(admin, paid, "requires_action", { paymentId: p.id, reason: "requires_action", retrySeconds: 900, detail: "Your bank needs you to authorize this payment." });
    return resultOf(paid, "requires_action", "requires_action");
  }
  if (p.status === "requires_payment_method") {
    await recordAttempt(admin, paid, "requires_setup", { paymentId: p.id, reason: "requires_setup", retrySeconds: 900, detail: "Add and authorize a reusable card to resume auto-refill." });
    return resultOf(paid, "requires_setup", "requires_setup");
  }
  if (p.status === "canceled") {
    await recordAttempt(admin, paid, "canceled", { paymentId: p.id, close: true });
    return resultOf(paid, "skipped", "payment_canceled");
  }
  await recordAttempt(admin, paid, "reconciliation_required", { paymentId: p.id, reason: "unexpected_payment_state", retrySeconds: 900 });
  return resultOf(paid, "reconciliation_required", "unexpected_payment_state");
}

/** Signed webhook and recovery callers both retrieve Stripe's current object; event order grants nothing. */
export async function settleAutoRefillPayment(admin: Admin, stripe: Stripe, paymentIntentId: string): Promise<AutoRefillResult> {
  const p = await stripe.paymentIntents.retrieve(paymentIntentId, {}, REQUEST);
  if (p.metadata?.kind !== "autorefill") return { userId: p.metadata?.user_id ?? "", status: "skipped", reason: "different_product" };
  const attemptId = p.metadata?.autorefill_attempt_id;
  if (!attemptId || !UUID.test(attemptId)) {
    throw new AutoRefillBillingError({ userId: p.metadata?.user_id ?? "", status: "reconciliation_required", paymentIntentId, reason: "legacy_payment_requires_review" });
  }
  return settleVerifiedPayment(admin, await readAttempt(admin, attemptId), p);
}

/** Exhaust the bounded history before declaring an uncertain create absent. Never search across customers. */
async function findSubmittedPayment(stripe: Stripe, a: AutoRefillAttempt): Promise<Stripe.PaymentIntent | null> {
  const found: Stripe.PaymentIntent[] = [];
  let cursor: string | undefined;
  const since = Math.floor(Date.parse(a.submitted_at ?? a.created_at) / 1000) - 60;
  for (let page = 0; page < 10; page++) {
    const r = await stripe.paymentIntents.list({ customer: a.customer_id, created: { gte: since }, limit: 100,
      ...(cursor ? { starting_after: cursor } : {}) }, REQUEST);
    found.push(...r.data.filter(p => p.metadata?.autorefill_attempt_id === a.id));
    if (found.length > 1) fail(a, "reconciliation_required", "multiple_matching_payments");
    if (!r.has_more) return found[0] ?? null;
    cursor = r.data.at(-1)?.id;
    if (!cursor) break;
  }
  return fail(a, "reconciliation_required", "payment_history_incomplete");
}

async function settingsChanged(admin: Admin, a: AutoRefillAttempt): Promise<boolean> {
  const r = await admin.from("user_autorefill").select("settings_revision").eq("user_id", a.user_id).maybeSingle();
  if (r.error || !r.data) return fail(a, "retryable", "settings_unavailable");
  return r.data.settings_revision !== a.settings_revision;
}

async function processKnownPayment(admin: Admin, stripe: Stripe, a: AutoRefillAttempt, paymentId: string): Promise<AutoRefillResult> {
  const p = await stripe.paymentIntents.retrieve(paymentId, {}, REQUEST);
  verifyPayment(a, p);
  // A new explicit authorization must not coexist with an old, still-confirmable payment.
  if (["requires_action", "requires_payment_method", "requires_confirmation"].includes(p.status) && await settingsChanged(admin, a)) {
    const canceled = await stripe.paymentIntents.cancel(p.id, {}, { ...REQUEST, idempotencyKey: `autorefill-cancel-${a.id}` });
    if (canceled.status !== "canceled") fail(a, "reconciliation_required", "prior_payment_not_canceled");
    await recordAttempt(admin, a, "canceled", { paymentId: p.id, close: true });
    return resultOf({ ...a, stripe_payment_intent_id: p.id }, "skipped", "previous_attempt_canceled");
  }
  return settleVerifiedPayment(admin, a, p);
}

async function authorizeAttempt(admin: Admin, a: AutoRefillAttempt, owner: string): Promise<{ ok: boolean; reason?: string; attempt?: AutoRefillAttempt }> {
  const r = await admin.rpc("autorefill_authorize_attempt", { p_attempt: a.id, p_owner: owner });
  if (r.error || !r.data) fail(a, "retryable", "authorization_unavailable");
  return r.data;
}

async function processAttempt(admin: Admin, stripe: Stripe, a: AutoRefillAttempt, owner: string): Promise<AutoRefillResult> {
  if (a.stripe_payment_intent_id) return processKnownPayment(admin, stripe, a, a.stripe_payment_intent_id);
  if (a.submitted_at) {
    const existing = await findSubmittedPayment(stripe, a);
    if (existing) return processKnownPayment(admin, stripe, a, existing.id);
    if (Date.now() - Date.parse(a.submitted_at) >= SAFE_REPLAY_MS) {
      await recordAttempt(admin, a, "reconciliation_required", { owner, reason: "idempotency_window_expired", retrySeconds: 3600 });
      return resultOf(a, "reconciliation_required", "idempotency_window_expired");
    }
  }

  let card: Stripe.PaymentMethod | null;
  try { card = await stripe.paymentMethods.retrieve(a.payment_method_id, {}, REQUEST); }
  catch (error) {
    const e = error as { type?: string; code?: string };
    if (e.type !== "StripeInvalidRequestError" || e.code !== "resource_missing") throw error;
    card = null;
  }
  const now = new Date();
  const expired = card?.card && (card.card.exp_year < now.getUTCFullYear()
    || (card.card.exp_year === now.getUTCFullYear() && card.card.exp_month < now.getUTCMonth() + 1));
  if (!card || card.id !== a.payment_method_id || card.type !== "card" || !card.card || expired || idOf(card.customer) !== a.customer_id) {
    // A submitted unknown create cannot be discarded: it might already have paid before a card was detached.
    const uncertain = !!a.submitted_at;
    await recordAttempt(admin, a, uncertain ? "reconciliation_required" : "requires_setup", { owner,
      reason: uncertain ? "unknown_payment_card_changed" : "requires_setup", close: !uncertain,
      retrySeconds: uncertain ? 900 : 0, detail: "Add and authorize a customer-linked card to use auto-refill." });
    return resultOf(a, uncertain ? "reconciliation_required" : "requires_setup", uncertain ? "unknown_payment_card_changed" : "requires_setup");
  }
  // A legacy payment without a durable attempt must be reviewed, never charged again just because its grant is missing.
  if (!a.submitted_at) {
    const recent = await stripe.paymentIntents.list({ customer: a.customer_id, created: { gte: Math.floor((Date.now() - COOLDOWN_MS) / 1000) }, limit: 100 }, REQUEST);
    if (recent.has_more || recent.data.some(p => p.metadata?.kind === "autorefill" && p.metadata?.user_id === a.user_id
      && p.metadata?.autorefill_attempt_id !== a.id && ["succeeded", "processing", "requires_action"].includes(p.status))) {
      await recordAttempt(admin, a, "reconciliation_required", { owner, reason: "recent_payment_requires_review" });
      return resultOf(a, "reconciliation_required", "recent_payment_requires_review");
    }
  }

  // Last authorization point before the external charge: rechecks current consent, revision, setup marker,
  // membership, balance, cooldown, selected card/price, and this attempt's lease in one transaction.
  const permission = await authorizeAttempt(admin, a, owner);
  if (!permission.ok || !permission.attempt) {
    return resultOf(a, "skipped", permission.reason ?? "authorization_changed");
  }
  a = permission.attempt;
  try {
    const payment = await stripe.paymentIntents.create({
      amount: a.amount_cents, currency: a.currency, customer: a.customer_id, payment_method: a.payment_method_id,
      payment_method_types: ["card"], off_session: true, confirm: true,
      metadata: { user_id: a.user_id, credits: String(a.credits), kind: "autorefill", autorefill_attempt_id: a.id },
      description: `1 Mission — auto-refill ${a.credits} credits`,
    }, { ...REQUEST, idempotencyKey: a.idempotency_key });
    // Current Stripe state is authoritative; a successful create response never bypasses settlement verification.
    verifyPayment(a, payment);
    try { a = await recordAttempt(admin, a, "submitting", { owner, paymentId: payment.id }); }
    catch (error) {
      if (payment.status === "succeeded") fail({ ...a, stripe_payment_intent_id: payment.id }, "paid_uncredited", "credit_delivery_unconfirmed");
      throw error;
    }
    return processKnownPayment(admin, stripe, a, payment.id);
  } catch (error) {
    if (error instanceof AutoRefillBillingError) throw error;
    const e = error as { type?: string; code?: string; param?: string; statusCode?: number; payment_intent?: string | { id?: string }; raw?: { payment_intent?: string | { id?: string } } };
    const ref = e.payment_intent ?? e.raw?.payment_intent;
    const paymentId = typeof ref === "string" ? ref : ref?.id;
    if (paymentId) return processKnownPayment(admin, stripe, a, paymentId);
    const rejectedCard = e.type === "StripeCardError" || (e.type === "StripeInvalidRequestError"
      && (["payment_method_unexpected_state", "payment_method_invalid_parameter"].includes(e.code ?? "")
        || (e.param === "payment_method" && e.statusCode === 400)));
    if (rejectedCard) {
      await recordAttempt(admin, a, "requires_setup", { owner, reason: "requires_setup", close: true,
        detail: "Your saved card needs a new authorization before auto-refill can continue." });
      return resultOf(a, "requires_setup", "requires_setup");
    }
    const retryable = e.type === "StripeRateLimitError" || e.type === "StripeAuthenticationError";
    await recordAttempt(admin, a, retryable ? "retryable" : "unknown", { owner,
      reason: retryable ? "provider_retryable" : "payment_result_unknown", retrySeconds: 60 });
    return resultOf(a, retryable ? "retryable" : "pending", retryable ? "provider_retryable" : "payment_result_unknown");
  }
}

/** Shared by cron and an explicitly selected recovery cohort. It never enables or attaches a card. */
export async function runAutoRefillMember(admin: Admin, stripe: Stripe, userId: string, options: { recoverPaused?: boolean } = {}): Promise<AutoRefillResult> {
  if (!UUID.test(userId)) return { userId, status: "skipped", reason: "invalid_member" };
  // A changed authorization can cancel an old, unpaid intent and then start one fresh attempt.
  for (let turn = 0; turn < 2; turn++) {
    const owner = randomUUID();
    let attempt: AutoRefillAttempt | undefined;
    try {
      const r = await admin.rpc("autorefill_claim_attempt", { p_user: userId, p_owner: owner,
        p_recover_paused: options.recoverPaused === true, p_default_threshold: AUTOREFILL.threshold,
        p_default_credits: AUTOREFILL.credits, p_default_amount_cents: AUTOREFILL.priceCents });
      if (r.error || !r.data) return { userId, status: "retryable", reason: "claim_unavailable" };
      if (!r.data.ok || !r.data.attempt) {
        const reason = r.data.reason ?? "not_eligible";
        const status: AutoRefillStatus = ["busy", "requires_setup", "reconciliation_required"].includes(reason) ? reason : "skipped";
        return { userId, status, reason };
      }
      attempt = r.data.attempt as AutoRefillAttempt;
      const out = await processAttempt(admin, stripe, attempt, owner);
      if (out.reason === "previous_attempt_canceled" && turn === 0) continue;
      return out;
    } catch (error) {
      if (error instanceof AutoRefillBillingError) return { ...error.result, userId: error.result.userId || userId };
      if (attempt) await recordAttempt(admin, attempt, "retryable", { owner, reason: "billing_unavailable", retrySeconds: 60 }).catch(() => {});
      return attempt ? resultOf(attempt, "retryable", "billing_unavailable") : { userId, status: "retryable", reason: "billing_unavailable" };
    } finally {
      if (attempt) await admin.rpc("autorefill_release_attempt", { p_attempt: attempt.id, p_owner: owner }).then(() => {}, () => {});
    }
  }
  return { userId, status: "retryable", reason: "retry_required" };
}

export async function runAutoRefillSweep(admin: Admin, stripe: Stripe, options: {
  userIds?: string[]; maxMembers?: number; budgetMs?: number; recoverPaused?: boolean;
} = {}) {
  const maxMembers = Math.max(1, Math.min(100, options.maxMembers ?? 40));
  let ids: string[];
  if (options.userIds) ids = [...new Set(options.userIds)].slice(0, maxMembers);
  else {
    const due = await admin.rpc("autorefill_due_members", { p_limit: maxMembers,
      p_default_threshold: AUTOREFILL.threshold, p_default_credits: AUTOREFILL.credits,
      p_default_amount_cents: AUTOREFILL.priceCents });
    if (due.error || !Array.isArray(due.data)) throw new Error("autorefill_candidates_unavailable");
    ids = [...new Set(due.data.map(r => String(r.user_id)))].slice(0, maxMembers);
  }
  const started = Date.now();
  const results: AutoRefillResult[] = [];
  for (const id of ids) {
    if (Date.now() - started >= (options.budgetMs ?? 40_000)) break;
    results.push(await runAutoRefillMember(admin, stripe, id, { recoverPaused: options.recoverPaused }));
  }
  return { ok: true, considered: results.length, charged: results.filter(r => r.status === "credited").length,
    alreadyCredited: results.filter(r => r.status === "already_credited").length,
    paidUncredited: results.filter(r => r.status === "paid_uncredited").length,
    pending: results.filter(r => r.status === "pending").length,
    requiresSetup: results.filter(r => r.status === "requires_setup").length,
    requiresAction: results.filter(r => r.status === "requires_action").length,
    retryable: results.filter(r => r.status === "retryable").length,
    reconciliationRequired: results.filter(r => r.status === "reconciliation_required").length,
    skipped: results.filter(r => r.status === "skipped" || r.status === "busy").length,
    remaining: ids.length - results.length, results };
}
