import test from "node:test";
import assert from "node:assert/strict";
import type Stripe from "stripe";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  AutoRefillBillingError, runAutoRefillMember, runAutoRefillSweep, settleAutoRefillPayment,
  type AutoRefillAttempt,
} from "../src/lib/autorefill/billing";

const USER = "11111111-1111-4111-8111-111111111111";
const ATTEMPT = "22222222-2222-4222-8222-222222222222";
const REVISION = "33333333-3333-4333-8333-333333333333";
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

/** RPC eligibility/transaction correctness is exercised separately against real PostgreSQL.
 * This fixture controls those boundaries so the worker's Stripe retries and grants are observable. */
function harness() {
  const h = {
    attempt: {
      id: ATTEMPT, user_id: USER, state: "created", idempotency_key: `autorefill-v1-${ATTEMPT}`,
      stripe_payment_intent_id: null, amount_cents: 1999, credits: 50, currency: "usd",
      customer_id: "cus_member", payment_method_id: "pm_member", consent_at: ago(86_400_000),
      consent_source: "setup_intent", consent_reference: "seti_consent", settings_revision: REVISION,
      created_at: ago(60_000), submitted_at: null, credited_at: null, closed_at: null,
      lease_owner: null, lease_expires_at: null, next_retry_at: null, error_code: null, error_detail: null,
    } as AutoRefillAttempt,
    calls: [] as { name: string; data?: Record<string, unknown> }[],
    payments: new Map<string, Stripe.PaymentIntent>(), deliveries: new Set<string>(),
    revision: REVISION, balance: 0, claimReason: "", authorizeReason: "", grantError: false,
    listHasMore: false, listOverride: null as Stripe.PaymentIntent[] | null,
    card: { id: "pm_member", type: "card", customer: "cus_member", card: { exp_year: 2099, exp_month: 12 } } as Stripe.PaymentMethod,
    cardError: null as unknown,
    onCard: null as (() => Promise<void>) | null,
    onCreate: null as ((params: Stripe.PaymentIntentCreateParams) => Promise<Stripe.PaymentIntent>) | null,
  };
  const response = (data: unknown, error: unknown = null) => ({ data, error });
  const db = {
    from(table: string) {
      const query = { select() { return query; }, eq() { return query; },
        async maybeSingle() {
          h.calls.push({ name: `read:${table}` });
          if (table === "autorefill_attempts") return response({ ...h.attempt });
          if (table === "user_autorefill") return response({ settings_revision: h.revision });
          throw new Error(`Unexpected table ${table}`);
        } };
      return query;
    },
    async rpc(name: string, params: Record<string, unknown>) {
      h.calls.push({ name, data: params });
      if (name === "autorefill_due_members") return response([{ user_id: USER }]);
      if (name === "autorefill_claim_attempt") {
        if (h.claimReason) return response({ ok: false, reason: h.claimReason });
        if (h.attempt.lease_owner) return response({ ok: false, reason: "busy" });
        h.attempt.lease_owner = String(params.p_owner);
        return response({ ok: true, attempt: { ...h.attempt } });
      }
      if (name === "autorefill_authorize_attempt") {
        if (h.authorizeReason) return response({ ok: false, reason: h.authorizeReason });
        h.attempt.submitted_at ??= new Date().toISOString(); h.attempt.state = "submitting";
        return response({ ok: true, attempt: { ...h.attempt } });
      }
      if (name === "autorefill_record_attempt") {
        if (h.attempt.closed_at) return response({ ok: true, attempt: { ...h.attempt } });
        h.attempt.state = String(params.p_state);
        h.attempt.stripe_payment_intent_id = params.p_payment_intent as string | null;
        h.attempt.error_code = params.p_error_code as string | null;
        if (params.p_close) h.attempt.closed_at = new Date().toISOString();
        return response({ ok: true, attempt: { ...h.attempt } });
      }
      if (name === "autorefill_credit_attempt") {
        if (h.grantError) return response(null, { message: "synthetic delivery outage" });
        const id = String(params.p_payment_intent), already = h.deliveries.has(id);
        if (!already) { h.deliveries.add(id); h.balance += h.attempt.credits; }
        h.attempt.state = "credited"; h.attempt.credited_at = new Date().toISOString();
        h.attempt.closed_at = h.attempt.credited_at;
        h.attempt.stripe_payment_intent_id = id;
        return response({ ok: true, already, balance: h.balance });
      }
      if (name === "autorefill_release_attempt") {
        if (params.p_owner === h.attempt.lease_owner) h.attempt.lease_owner = null;
        return response(null);
      }
      throw new Error(`Unexpected RPC ${name}`);
    },
  } as unknown as SupabaseClient;
  const payment = (patch: Partial<Stripe.PaymentIntent> = {}) => ({
    id: "pi_refill", status: "succeeded", amount: 1999, amount_received: 1999, currency: "usd",
    customer: "cus_member", payment_method: "pm_member",
    metadata: { kind: "autorefill", user_id: USER, credits: "50", autorefill_attempt_id: ATTEMPT },
    created: Math.floor(Date.now() / 1000), ...patch,
  } as Stripe.PaymentIntent);
  const stripe = {
    paymentMethods: { async retrieve() {
      h.calls.push({ name: "card" }); if (h.onCard) await h.onCard(); if (h.cardError) throw h.cardError; return h.card;
    } },
    paymentIntents: {
      async create(params: Stripe.PaymentIntentCreateParams, opts: Record<string, unknown>) {
        h.calls.push({ name: "create", data: { params, opts } });
        if (h.onCreate) return h.onCreate(params);
        const p = payment(); h.payments.set(p.id, p); return p;
      },
      async retrieve(id: string) { h.calls.push({ name: "retrieve", data: { id } }); const p = h.payments.get(id); if (!p) throw new Error("missing payment"); return p; },
      async list(params: Record<string, unknown>) { h.calls.push({ name: "list", data: params }); return { data: h.listOverride ?? [...h.payments.values()], has_more: h.listHasMore }; },
      async cancel(id: string) { h.calls.push({ name: "cancel", data: { id } }); const p = payment({ ...h.payments.get(id), status: "canceled" }); h.payments.set(id, p); return p; },
    },
  } as unknown as Stripe;
  return { h, db, stripe, payment, calls: (name: string) => h.calls.filter(c => c.name === name) };
}

test("an eligible refill saves one key, verifies the exact payment, then confirms atomic delivery", async () => {
  const { h, db, stripe, calls } = harness();
  const out = await runAutoRefillMember(db, stripe, USER);
  assert.equal(out.status, "credited"); assert.equal(out.balance, 50); assert.equal(h.balance, 50);
  const create = calls("create")[0].data!;
  assert.equal((create.opts as { idempotencyKey: string }).idempotencyKey, h.attempt.idempotency_key);
  const params = create.params as Stripe.PaymentIntentCreateParams;
  assert.equal(params.amount, 1999); assert.equal(params.off_session, true); assert.equal(params.confirm, true);
  assert.equal(params.metadata!.autorefill_attempt_id, ATTEMPT);
  assert.equal(params.customer, "cus_member"); assert.equal(params.payment_method, "pm_member");
  assert.deepEqual(h.calls.map(c => c.name), ["autorefill_claim_attempt", "card", "list", "autorefill_authorize_attempt",
    "create", "autorefill_record_attempt", "retrieve", "autorefill_credit_attempt", "autorefill_release_attempt"]);
});

test("overlapping workers honor the database lease and never create a second payment", async () => {
  const { h, db, stripe, calls } = harness();
  let unblock!: () => void, entered!: () => void;
  const ready = new Promise<void>(r => { entered = r; });
  h.onCard = async () => { entered(); await new Promise<void>(r => { unblock = r; }); };
  const first = runAutoRefillMember(db, stripe, USER); await ready;
  assert.equal((await runAutoRefillMember(db, stripe, USER)).status, "busy");
  unblock(); assert.equal((await first).status, "credited");
  assert.equal(calls("create").length, 1); assert.equal(h.balance, 50);
});

test("database eligibility failures never read or charge a card", async () => {
  for (const reason of ["disabled", "consent_required", "membership_inactive", "setup_in_progress", "balance_above_threshold", "balance_unavailable", "cooldown"]) {
    const { h, db, stripe } = harness(); h.claimReason = reason;
    const out = await runAutoRefillMember(db, stripe, USER, { recoverPaused: true });
    assert.equal(out.reason, reason); assert.deepEqual(h.calls.map(c => c.name), ["autorefill_claim_attempt"]);
  }
});

test("an opt-out or setup change during the card read is rechecked immediately before creating a payment", async () => {
  const { h, db, stripe, calls } = harness(); h.onCard = async () => { h.authorizeReason = "authorization_changed"; };
  assert.equal((await runAutoRefillMember(db, stripe, USER)).reason, "authorization_changed");
  assert.equal(calls("create").length, 0); assert.equal(calls("autorefill_release_attempt").length, 1);
});

test("detached, wrong-customer, expired and missing cards require a new setup without attaching or charging", async () => {
  for (const mode of ["detached", "other_customer", "expired", "missing"]) {
    const { h, db, stripe, calls } = harness();
    if (mode === "detached") h.card.customer = null;
    if (mode === "other_customer") h.card.customer = "cus_other";
    if (mode === "expired") h.card.card!.exp_year = 2000;
    if (mode === "missing") h.cardError = { type: "StripeInvalidRequestError", code: "resource_missing" };
    assert.equal((await runAutoRefillMember(db, stripe, USER)).status, "requires_setup", mode);
    assert.equal(calls("create").length, 0); assert.equal(calls("autorefill_credit_attempt").length, 0);
    assert.ok(h.attempt.closed_at); assert.equal(h.attempt.lease_owner, null);
  }
});

test("an unknown create response is reconciled from Stripe history before any further create", async () => {
  const { h, db, stripe, payment, calls } = harness();
  h.onCreate = async () => { const p = payment(); h.payments.set(p.id, p); throw { type: "StripeConnectionError" }; };
  assert.equal((await runAutoRefillMember(db, stripe, USER)).status, "pending");
  assert.equal(h.balance, 0); assert.ok(h.attempt.submitted_at);
  assert.equal((await runAutoRefillMember(db, stripe, USER)).status, "credited");
  assert.equal(calls("create").length, 1); assert.equal(h.balance, 50);
});

test("a safely absent recent submission reuses the exact persisted key and payment parameters", async () => {
  const { h, db, stripe, calls } = harness();
  h.onCreate = async () => { throw { type: "StripeConnectionError" }; };
  await runAutoRefillMember(db, stripe, USER); h.onCreate = null;
  assert.equal((await runAutoRefillMember(db, stripe, USER)).status, "credited");
  assert.equal(calls("create").length, 2);
  assert.deepEqual(calls("create")[0].data, calls("create")[1].data);
});

test("an old unknown attempt or incomplete payment history can never create a fresh charge", async () => {
  for (const mode of ["expired_key", "incomplete_history", "multiple_matches"]) {
    const { h, db, stripe, payment, calls } = harness();
    h.attempt.submitted_at = ago(mode === "expired_key" ? 25 * 3_600_000 : 60_000);
    if (mode === "incomplete_history") { h.listHasMore = true; h.listOverride = [payment({ metadata: {}, id: "pi_unrelated" })]; }
    if (mode === "multiple_matches") h.listOverride = [payment(), payment({ id: "pi_duplicate" })];
    assert.equal((await runAutoRefillMember(db, stripe, USER)).status, "reconciliation_required", mode);
    assert.equal(calls("create").length, 0); assert.equal(h.balance, 0);
    if (mode === "incomplete_history") assert.equal(calls("list").length, 10);
  }
});

test("verified payment delivery proceeds after opt-out, and a repeated webhook does not duplicate credits", async () => {
  const { h, db, stripe, payment, calls } = harness();
  h.claimReason = "disabled"; h.revision = "changed"; h.payments.set("pi_refill", payment());
  assert.equal((await settleAutoRefillPayment(db, stripe, "pi_refill")).status, "credited");
  assert.equal((await settleAutoRefillPayment(db, stripe, "pi_refill")).status, "already_credited");
  assert.equal(h.balance, 50); assert.equal(calls("autorefill_claim_attempt").length, 0); assert.equal(calls("create").length, 0);
});

test("a paid delivery failure throws for webhook retry and never counts as a charged-and-credited success", async () => {
  const { h, db, stripe, payment, calls } = harness();
  h.grantError = true; h.payments.set("pi_refill", payment());
  await assert.rejects(settleAutoRefillPayment(db, stripe, "pi_refill"), (error: unknown) =>
    error instanceof AutoRefillBillingError && error.result.status === "paid_uncredited");
  const out = await runAutoRefillSweep(db, stripe);
  assert.equal(out.charged, 0); assert.equal(out.paidUncredited, 1); assert.equal(h.balance, 0);
  h.grantError = false;
  assert.equal((await settleAutoRefillPayment(db, stripe, "pi_refill")).status, "credited");
  assert.equal(h.balance, 50); assert.equal(calls("create").length, 0);
});

test("payment identity, amount, currency, metadata and received-amount mismatches cannot grant credits", async () => {
  const patches: Partial<Stripe.PaymentIntent>[] = [
    { amount: 1 }, { amount_received: 1 }, { customer: "cus_other" }, { payment_method: "pm_other" },
    { currency: "eur" }, { metadata: { kind: "autorefill", autorefill_attempt_id: ATTEMPT, user_id: "other", credits: "50" } },
  ];
  for (const patch of patches) {
    const { h, db, stripe, payment, calls } = harness(); h.payments.set("pi_refill", payment(patch));
    await assert.rejects(settleAutoRefillPayment(db, stripe, "pi_refill"), AutoRefillBillingError);
    assert.equal(calls("autorefill_credit_attempt").length, 0); assert.equal(h.balance, 0);
  }
});

test("processing, authentication and declined payment states are distinct and never grant before success", async () => {
  for (const [status, expected] of [["processing", "pending"], ["requires_action", "requires_action"], ["requires_payment_method", "requires_setup"]] as const) {
    const { h, db, stripe, payment, calls } = harness();
    h.attempt.stripe_payment_intent_id = "pi_refill";
    h.payments.set("pi_refill", payment({ status, amount_received: 0,
      ...(status === "requires_payment_method" ? { payment_method: null, last_payment_error: { type: "card_error" as const, payment_method: h.card } } : {}) }));
    assert.equal((await runAutoRefillMember(db, stripe, USER)).status, expected);
    assert.equal(calls("create").length, 0); assert.equal(calls("autorefill_credit_attempt").length, 0);
    assert.equal(h.attempt.closed_at, null);
    const recorded = calls("autorefill_record_attempt")[0].data!;
    assert.equal(recorded.p_retry_seconds, status === "processing" ? 60 : 900);
  }
});

test("changed consent cancels an old unconfirmed payment before any new claim can charge", async () => {
  const { h, db, stripe, payment, calls } = harness();
  h.attempt.stripe_payment_intent_id = "pi_refill"; h.revision = "changed";
  h.payments.set("pi_refill", payment({ status: "requires_action", amount_received: 0 }));
  // Keep the second eligibility decision explicitly disabled after the old payment is canceled.
  const original = stripe.paymentIntents.cancel.bind(stripe.paymentIntents);
  stripe.paymentIntents.cancel = (async (...args: Parameters<typeof stripe.paymentIntents.cancel>) => {
    const result = await original(...args); h.claimReason = "disabled"; return result;
  }) as typeof stripe.paymentIntents.cancel;
  assert.equal((await runAutoRefillMember(db, stripe, USER)).reason, "disabled");
  assert.equal(calls("cancel").length, 1); assert.ok(h.attempt.closed_at); assert.equal(calls("create").length, 0);
});

test("safe provider errors retain their one attempt and key while a rejected card requires setup", async () => {
  for (const [error, expected] of [
    [{ type: "StripeRateLimitError" }, "retryable"],
    [{ type: "StripeAuthenticationError" }, "retryable"],
    [{ type: "StripeCardError" }, "requires_setup"],
    [{ type: "StripeInvalidRequestError", param: "payment_method", statusCode: 400 }, "requires_setup"],
  ] as const) {
    const { h, db, stripe } = harness(); h.onCreate = async () => { throw error; };
    assert.equal((await runAutoRefillMember(db, stripe, USER)).status, expected);
    assert.equal(h.balance, 0); assert.equal(h.attempt.idempotency_key, `autorefill-v1-${ATTEMPT}`);
    assert.equal(!!h.attempt.closed_at, expected === "requires_setup");
  }
});

test("scheduled discovery uses the actual-due RPC instead of a fixed prefix of settings", async () => {
  const { h, db, stripe } = harness(); h.claimReason = "balance_above_threshold";
  const out = await runAutoRefillSweep(db, stripe, { maxMembers: 25 });
  assert.equal(h.calls[0].name, "autorefill_due_members"); assert.equal(h.calls[0].data!.p_limit, 25);
  assert.equal(out.considered, 1); assert.equal(out.charged, 0); assert.equal(out.skipped, 1);
  assert.equal(h.calls.some(c => c.name.startsWith("read:")), false);
});
