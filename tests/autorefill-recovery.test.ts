import test from "node:test";
import assert from "node:assert/strict";
import {
  auditAutoRefillMember, evaluateRecoveryEvidence, executeAutoRefillRecovery,
  importHistoricalRecoveryConsent, type RecoveryEvidence, type PaymentFact,
} from "../src/lib/autorefill/recovery";
import {
  authorizeRecoveryRequest, parseRecoveryPage, parseRecoveryRequest, validRecoveryCredential,
} from "../src/lib/autorefill/recoveryAuth";

const USER = "11111111-1111-4111-8111-111111111111";
const NOW = Date.parse("2026-11-29T12:00:00Z");
const BEFORE = Math.floor(NOW / 1000) - 86400;
const ENV = {
  BILLING_RECOVERY_AUTH: "test-scoped-recovery-token-with-32-characters",
  BILLING_RECOVERY_AUTH_ISSUED_AT: "2026-11-29T11:00:00Z",
  BILLING_RECOVERY_AUTH_EXPIRES_AT: "2026-11-29T13:00:00Z",
};
const headers = () => new Headers({ authorization: `Bearer ${ENV.BILLING_RECOVERY_AUTH}` });

function evidence(): RecoveryEvidence {
  return {
    settings: { user_id: USER, enabled: true, status: "paused", threshold: 3, refill_credits: 50,
      refill_price_cents: 1999, stripe_customer_id: "cus_member", stripe_payment_method_id: "pm_exact",
      last_refill_at: null, consent_at: null, consent_source: null, consent_reference: null,
      settings_revision: "22222222-2222-4222-8222-222222222222", setup_session_id: null, setup_requested_at: null },
    profile: { status: "active", access_expires_at: "2027-01-01T00:00:00Z" },
    balance: 0, toppedUpOn: "2026-11-23", weeklyFreeFloor: 5,
    card: { id: "pm_exact", customerId: "cus_member", type: "card", expMonth: 12, expYear: 2028 },
    setups: [{ id: "seti_consent", status: "succeeded", usage: "off_session", customerId: "cus_member",
      paymentMethodId: "pm_exact", userId: USER, kind: "autorefill", created: BEFORE }],
    payments: [], grants: [], attempts: [], problems: [], now: NOW,
  };
}
function payment(overrides: Partial<PaymentFact> = {}): PaymentFact {
  return { id: "pi_refill", status: "succeeded", customerId: "cus_member", paymentMethodId: "pm_exact", userId: USER,
    kind: "autorefill", created: BEFORE, amount: 1999, amountReceived: 1999, currency: "usd", credits: 50, ...overrides };
}
function blocked(e: RecoveryEvidence, reason: string) {
  const audit = evaluateRecoveryEvidence(e);
  assert.equal(audit.report.eligible, false);
  assert.ok(audit.report.reasons.includes(reason), audit.report.reasons.join(","));
  return audit;
}

test("maintenance authentication requires the correct header secret and a lifetime no longer than 24 hours", () => {
  assert.equal(validRecoveryCredential(headers(), ENV, NOW), true);
  assert.equal(validRecoveryCredential(new Headers({ "x-billing-recovery-auth": ENV.BILLING_RECOVERY_AUTH }), ENV, NOW), true);
  assert.equal(validRecoveryCredential(new Headers(), ENV, NOW), false);
  assert.equal(validRecoveryCredential(new Headers({ authorization: "Bearer wrong" }), ENV, NOW), false);
  assert.equal(validRecoveryCredential(headers(), {}, NOW), false);
  assert.equal(validRecoveryCredential(headers(), { ...ENV, BILLING_RECOVERY_AUTH_EXPIRES_AT: undefined }, NOW), false);
  assert.equal(validRecoveryCredential(headers(), { ...ENV, BILLING_RECOVERY_AUTH_ISSUED_AT: undefined }, NOW), false);
  assert.equal(validRecoveryCredential(headers(), ENV, Date.parse(ENV.BILLING_RECOVERY_AUTH_EXPIRES_AT)), false);
  assert.equal(validRecoveryCredential(headers(), ENV, Date.parse("2026-11-29T10:00:00Z")), false);
  assert.equal(validRecoveryCredential(headers(), { ...ENV, BILLING_RECOVERY_AUTH_EXPIRES_AT: "2026-12-01T13:00:00Z" }, NOW), false);
  const conflicting = headers(); conflicting.set("x-billing-recovery-auth", "different");
  assert.equal(validRecoveryCredential(conflicting, ENV, NOW), false);
});

test("verified admin is an alternative, while missing/expired maintenance auth plus denied admin fails closed", async () => {
  assert.deepEqual(await authorizeRecoveryRequest(new Headers(), {}, async () => ({ ok: true }), NOW), { ok: true, mode: "admin" });
  assert.deepEqual(await authorizeRecoveryRequest(headers(), ENV, async () => ({ ok: false }), NOW), { ok: true, mode: "maintenance" });
  assert.deepEqual(await authorizeRecoveryRequest(headers(), ENV, async () => ({ ok: false }), NOW + 86400000), { ok: false });
  assert.deepEqual(await authorizeRecoveryRequest(new Headers(), {}, async () => { throw new Error("auth down"); }, NOW), { ok: false });
});

test("requests default to dry run and cannot supply payment parameters or unbounded member batches", () => {
  assert.deepEqual(parseRecoveryRequest({ action: "recover", userIds: [USER] }), { action: "recover", userIds: [USER], dryRun: true });
  assert.equal(parseRecoveryRequest({ action: "recover", userIds: [USER], amount: 1 }), null);
  assert.equal(parseRecoveryRequest({ action: "recover", userIds: [USER], paymentMethodId: "pm_other" }), null);
  assert.equal(parseRecoveryRequest({ action: "recover", userIds: [USER], customerId: "cus_other" }), null);
  assert.equal(parseRecoveryRequest({ action: "recover", userIds: [USER], dryRun: "false" }), null);
  assert.equal(parseRecoveryRequest({ action: "recover", userIds: [USER, USER] }), null);
  assert.equal(parseRecoveryRequest({ action: "recover", userIds: Array(6).fill(USER) }), null);
  assert.equal(parseRecoveryRequest({ action: "charge", userIds: [USER], dryRun: false }), null);
  assert.deepEqual(parseRecoveryPage(new URLSearchParams()), { limit: 10, after: null });
  assert.equal(parseRecoveryPage(new URLSearchParams("limit=26")), null);
  assert.equal(parseRecoveryPage(new URLSearchParams("limit=2x")), null);
  assert.equal(parseRecoveryPage(new URLSearchParams("key=secret")), null);
  assert.equal(parseRecoveryPage(new URLSearchParams("after=not-a-uuid")), null);
});

test("active opted-in member below threshold with exact off-session consent is eligible", () => {
  const audit = evaluateRecoveryEvidence(evidence());
  assert.equal(audit.report.eligible, true);
  assert.equal(audit.report.amountCents, 1999);
  assert.equal(audit.report.consent.importNeeded, true);
  assert.equal(audit.report.consent.setupIntentId, "seti_consent");
  assert.equal(JSON.stringify(audit.report).includes("pm_exact"), false);
  assert.equal(JSON.stringify(audit.report).includes("cus_member"), false);
});

test("inactive, expired, absent, or malformed membership cannot be recovered", () => {
  for (const status of ["pending", "rejected", "inactive", "suspended", null]) {
    const e = evidence(); e.profile!.status = status; blocked(e, "membership_inactive");
  }
  const missing = evidence(); missing.profile = null; blocked(missing, "membership_inactive");
  const expired = evidence(); expired.profile!.access_expires_at = "2026-11-29T12:00:00Z"; blocked(expired, "membership_expired");
  const invalid = evidence(); invalid.profile!.access_expires_at = "invalid"; blocked(invalid, "membership_expired");
});

test("missing balances never become zero and balances at threshold never trigger", () => {
  for (const balance of [null, NaN, -1]) { const e = evidence(); e.balance = balance; blocked(e, "balance_unavailable"); }
  for (const balance of [3, 50]) { const e = evidence(); e.balance = balance; blocked(e, "balance_not_below_threshold"); }
  const disabled = evidence(); disabled.settings.enabled = false; blocked(disabled, "not_enabled");
  const invalid = evidence(); invalid.settings.refill_price_cents = 1; blocked(invalid, "invalid_refill_plan");
});

test("an unclaimed weekly floor blocks a refill only when it reaches the member's threshold", () => {
  for (const toppedUpOn of [null, "2026-11-22", "2026-11-16"]) {
    const e = evidence(); e.toppedUpOn = toppedUpOn;
    const audit = blocked(e, "weekly_free_floor_due");
    assert.equal(audit.report.balance, 0);
    assert.equal(audit.report.effectiveBalance, 5);
    assert.equal(audit.report.weeklyFloorPending, true);
    e.settings.threshold = 10;
    assert.equal(evaluateRecoveryEvidence(e).report.eligible, true);
    e.weeklyFreeFloor = 10;
    blocked(e, "weekly_free_floor_due");
  }
});

test("weekly floor checks match Monday UTC, honor zero, and do not stack or create a missing wallet", () => {
  const e = evidence(); e.toppedUpOn = "2026-11-23";
  assert.equal(evaluateRecoveryEvidence(e).report.effectiveBalance, 0, "already claimed this week");
  e.now = Date.parse("2026-11-30T00:00:00Z");
  blocked(e, "weekly_free_floor_due");
  e.weeklyFreeFloor = 0;
  assert.equal(evaluateRecoveryEvidence(e).report.eligible, true, "zero is an authoritative floor");
  e.weeklyFreeFloor = 5; e.balance = 7; e.settings.threshold = 10;
  assert.equal(evaluateRecoveryEvidence(e).report.effectiveBalance, 7, "floor never stacks on balance");
  e.balance = null;
  assert.equal(blocked(e, "balance_unavailable").report.effectiveBalance, null);
  e.balance = 0; e.toppedUpOn = "2026-12-07";
  assert.equal(evaluateRecoveryEvidence(e).report.effectiveBalance, 0, "future date mirrors the database comparison");
});

test("unreadable weekly settings or malformed top-up dates fail closed", () => {
  for (const weeklyFreeFloor of [null, NaN, -1]) {
    const e = evidence(); e.weeklyFreeFloor = weeklyFreeFloor;
    blocked(e, "weekly_free_floor_unavailable");
  }
  const e = evidence(); e.toppedUpOn = "not-a-date";
  blocked(e, "weekly_floor_date_unavailable");
});

test("detached, wrong-customer, wrong-ID, missing and expired cards block recovery", () => {
  for (const customerId of [null, "cus_other"]) { const e = evidence(); e.card!.customerId = customerId; blocked(e, "payment_method_customer_mismatch"); }
  const wrong = evidence(); wrong.card!.id = "pm_different"; blocked(wrong, "payment_method_customer_mismatch");
  const missing = evidence(); missing.card = null; blocked(missing, "payment_method_unavailable");
  const expired = evidence(); expired.card!.expYear = 2026; expired.card!.expMonth = 10; blocked(expired, "payment_method_expired");
});

test("an in-progress card replacement blocks recovery and historical consent import", async () => {
  for (const patch of [{ setup_session_id: "pending:reservation" }, { setup_requested_at: new Date(NOW).toISOString() }]) {
    const e = evidence(); Object.assign(e.settings, patch);
    const audit = blocked(e, "setup_in_progress");
    const db = { from() { throw new Error("must not write while setup is pending"); } } as unknown as Parameters<typeof importHistoricalRecoveryConsent>[0];
    assert.equal(await importHistoricalRecoveryConsent(db, audit), false);
  }
});

test("a succeeded setup must bind this member, exact customer, exact card and off-session auto-refill intent", () => {
  for (const patch of [{ userId: "someone-else" }, { customerId: "cus_other" }, { paymentMethodId: "pm_other" },
    { usage: "on_session" }, { status: "requires_action" }, { kind: "manual_topup" }, { created: NOW / 1000 + 1 }]) {
    const e = evidence(); e.setups[0] = { ...e.setups[0], ...patch }; blocked(e, "verified_autorefill_consent_missing");
  }
  const savedByPurchase = evidence(); savedByPurchase.setups = []; savedByPurchase.payments = [payment({ kind: "manual_topup" })];
  blocked(savedByPurchase, "verified_autorefill_consent_missing");
});

test("all incomplete history and read failures block recovery", () => {
  for (const reason of ["setup_history_truncated", "payment_history_truncated", "ledger_history_truncated", "membership_unavailable", "ledger_history_unavailable"]) {
    const e = evidence(); e.problems = [reason]; blocked(e, reason);
  }
});

test("pending, uncredited and ambiguous refill history cannot trigger a second charge", () => {
  const pending = evidence(); pending.payments = [payment({ status: "processing", amountReceived: 0 })]; blocked(pending, "pending_payment");
  const action = evidence(); action.payments = [payment({ status: "requires_action", amountReceived: 0 })]; blocked(action, "reauthentication_required");
  const uncredited = evidence(); uncredited.payments = [payment()]; blocked(uncredited, "paid_refill_without_credit_evidence");
  const ambiguous = evidence(); ambiguous.payments = [payment()]; ambiguous.grants = ["grant1", "grant2"].map((id) => ({ id, amount: 50, created_at: new Date(BEFORE * 1000 + 1000).toISOString() }));
  blocked(ambiguous, "ambiguous_credit_history");
  const duplicate = evidence(); duplicate.payments = [payment(), payment({ id: "pi_second", created: BEFORE + 1 })]; blocked(duplicate, "possible_duplicate_refills");
});

test("an old unique legacy credit grant is recognized but does not prove a new charge should happen until current balance is checked", () => {
  const e = evidence(); e.payments = [payment()];
  e.grants = [{ id: "grant1", amount: 50, created_at: new Date(BEFORE * 1000 + 1000).toISOString() }];
  let audit = evaluateRecoveryEvidence(e);
  assert.equal(audit.report.eligible, true);
  assert.equal(audit.report.history.payments[0].creditEvidence, "legacy_time_amount");
  e.balance = 50; audit = blocked(e, "balance_not_below_threshold");
  assert.equal(audit.report.eligible, false);
});

test("a normal credit-pack PI does not independently block a legitimate refill", () => {
  const e = evidence(); e.payments = [payment({ kind: "manual_topup" }), payment({ id: "pi_pack", kind: null, status: "requires_action" })];
  assert.equal(evaluateRecoveryEvidence(e).report.eligible, true);
});

test("auto-refill payments tagged to a different member fail closed", () => {
  const e = evidence(); e.payments = [payment({ userId: "other-member" })];
  blocked(e, "payment_member_mismatch");
});

test("open attempts and recent refills are surfaced rather than charged again", () => {
  const e = evidence(); e.attempts = [{ id: "attempt1", state: "unknown", stripe_payment_intent_id: null, amount_cents: 1999,
    credits: 50, currency: "usd", customer_id: "cus_member", payment_method_id: "pm_exact", created_at: new Date(NOW - 1000).toISOString(), closed_at: null, credited_at: null }];
  blocked(e, "open_refill_attempt");
  const recent = evidence(); recent.settings.last_refill_at = new Date(NOW - 1000).toISOString(); blocked(recent, "recent_refill");
});

test("dry runs and blocked members perform no consent writes and no engine calls", async () => {
  let writes = 0, runs = 0;
  const deps = { audit: async () => evaluateRecoveryEvidence(evidence()), importConsent: async () => { writes++; return true; },
    run: async () => { runs++; return { userId: USER, status: "credited" }; } };
  const result = await executeAutoRefillRecovery([USER], true, deps);
  assert.equal(result.members[0].outcome.status, "dry_run");
  const e = evidence(); e.balance = 10;
  await executeAutoRefillRecovery([USER], false, { ...deps, audit: async () => evaluateRecoveryEvidence(e) });
  assert.equal(writes, 0); assert.equal(runs, 0);
});

test("consent import is followed by a new audit and a changed member is never charged", async () => {
  let audits = 0, writes = 0, runs = 0;
  const result = await executeAutoRefillRecovery([USER], false, {
    audit: async () => { const e = evidence(); if (++audits > 1) e.profile!.status = "inactive"; return evaluateRecoveryEvidence(e); },
    importConsent: async () => { writes++; return true; },
    run: async () => { runs++; return { userId: USER, status: "credited" }; },
  });
  assert.equal(audits, 2); assert.equal(writes, 1); assert.equal(runs, 0);
  assert.equal(result.members[0].outcome.reason, "fresh_audit_blocked");
});

test("a failed settings compare-and-set stops before the engine", async () => {
  let runs = 0;
  const result = await executeAutoRefillRecovery([USER], false, {
    audit: async () => evaluateRecoveryEvidence(evidence()), importConsent: async () => false,
    run: async () => { runs++; return { userId: USER, status: "credited" }; },
  });
  assert.equal(runs, 0); assert.equal(result.members[0].outcome.reason, "settings_changed");
});

test("verified consent import and a fresh unchanged audit allow exactly one engine invocation", async () => {
  let audits = 0, writes = 0, runs = 0;
  const e = evidence();
  const result = await executeAutoRefillRecovery([USER], false, {
    audit: async () => { audits++; return evaluateRecoveryEvidence(e); },
    importConsent: async () => {
      writes++;
      Object.assign(e.settings, { consent_at: new Date(BEFORE * 1000).toISOString(),
        consent_source: "historical_setup_intent", consent_reference: "seti_consent", settings_revision: "33333333-3333-4333-8333-333333333333" });
      return true;
    },
    run: async () => { runs++; return { userId: USER, status: "credited", credits: 50, amountCents: 1999 }; },
  });
  assert.equal(audits, 2); assert.equal(writes, 1); assert.equal(runs, 1);
  assert.equal(result.ok, true);
  assert.deepEqual(result.outcomes, { credited: 1 });
});

test("an uncertain consent write preserves completed results and never invokes that member's engine", async () => {
  const other = "44444444-4444-4444-8444-444444444444";
  let runs = 0;
  const result = await executeAutoRefillRecovery([USER, other], false, {
    audit: async (userId) => {
      const e = evidence(); e.settings.user_id = userId; e.setups[0].userId = userId;
      if (userId === USER) Object.assign(e.settings, { consent_at: new Date(BEFORE * 1000).toISOString(),
        consent_source: "setup_intent", consent_reference: "seti_consent" });
      return evaluateRecoveryEvidence(e);
    },
    importConsent: async () => { throw new Error("private network error"); },
    run: async (userId) => { runs++; return { userId, status: "credited" }; },
  });
  assert.equal(runs, 1);
  assert.equal(result.ok, false);
  assert.deepEqual(result.outcomes, { credited: 1, not_started: 1 });
  assert.equal(result.members[1].outcome.reason, "consent_import_unavailable");
  assert.equal(JSON.stringify(result).includes("private network error"), false);
});

test("an eligible explicit recovery invokes the engine once and never retries an uncertain outcome", async () => {
  const e = evidence(); e.settings.consent_at = new Date(BEFORE * 1000).toISOString();
  e.settings.consent_source = "setup_intent"; e.settings.consent_reference = "seti_consent";
  let runs = 0;
  const result = await executeAutoRefillRecovery([USER], false, {
    audit: async () => evaluateRecoveryEvidence(e), importConsent: async () => { throw new Error("not needed"); },
    run: async () => { runs++; throw new Error("unknown Stripe response with private data"); },
  });
  assert.equal(runs, 1); assert.equal(result.members[0].outcome.status, "reconciliation_required");
  assert.equal(JSON.stringify(result).includes("private data"), false);
});

test("historical consent writes are guarded by revision, enabled status, exact IDs and plan, and rotate revision", async () => {
  const filters: [string, unknown][] = [];
  let patch: Record<string, unknown> = {};
  const query = { update(value: Record<string, unknown>) { patch = value; return this; },
    eq(key: string, value: unknown) { filters.push([key, value]); return this; },
    is(key: string, value: unknown) { filters.push([key, value]); return this; },
    select() { return this; }, abortSignal() { return this; }, async maybeSingle() { return { data: { user_id: USER }, error: null }; } };
  const db = { from() { return query; } } as unknown as Parameters<typeof importHistoricalRecoveryConsent>[0];
  const audit = evaluateRecoveryEvidence(evidence());
  assert.equal(await importHistoricalRecoveryConsent(db, audit), true);
  for (const pair of [["enabled", true], ["stripe_customer_id", "cus_member"], ["stripe_payment_method_id", "pm_exact"],
    ["refill_credits", 50], ["refill_price_cents", 1999], ["threshold", 3], ["settings_revision", audit.settings!.settings_revision],
    ["setup_session_id", null], ["setup_requested_at", null], ["last_refill_at", null]]) {
    assert.ok(filters.some(([key, value]) => key === pair[0] && value === pair[1]), String(pair));
  }
  assert.equal(patch.consent_source, "historical_setup_intent");
  assert.equal(patch.consent_reference, "seti_consent");
  assert.notEqual(patch.settings_revision, audit.settings!.settings_revision);
  assert.equal("enabled" in patch, false);
  assert.equal("stripe_payment_method_id" in patch, false);
});

test("the audit uses only reads, bounds external scans, and fails closed on truncated Stripe history", async () => {
  const e = evidence();
  let setupCalls = 0, setupTruncated = true, configError = false;
  const data: Record<string, unknown> = { user_autorefill: e.settings, profiles: e.profile,
    user_credits: { balance: 0, topped_up_on: e.toppedUpOn }, credit_settings: { value: 5 }, credit_transactions: [], autorefill_attempts: [] };
  const db = { from(table: string) {
    const q = { select() { return this; }, eq() { return this; }, gte() { return this; }, order() { return this; }, limit() { return this; }, abortSignal() { return this; },
      async maybeSingle() { return { data: data[table], error: table === "credit_settings" && configError ? { code: "read_failed" } : null }; },
      then(resolve: (v: unknown) => unknown) { return Promise.resolve({ data: data[table], error: null }).then(resolve); } };
    return q;
  } } as unknown as Parameters<typeof auditAutoRefillMember>[0];
  const stripe = { paymentMethods: { async retrieve() { return { id: "pm_exact", customer: "cus_member", type: "card", card: { exp_month: 12, exp_year: 2028 }, billing_details: { email: "private@example.com" } }; } },
    setupIntents: { async list() { setupCalls++; return { data: [{ id: `seti_${setupCalls}`, customer: "cus_member", payment_method: "pm_exact", status: "succeeded", usage: "off_session", metadata: { user_id: USER, kind: "autorefill" }, created: BEFORE, client_secret: "never-return-this" }], has_more: setupTruncated }; } },
    paymentIntents: { async list() { return { data: [], has_more: false }; } },
  } as unknown as Parameters<typeof auditAutoRefillMember>[1];
  const result = await auditAutoRefillMember(db, stripe, USER, NOW);
  assert.equal(setupCalls, 2);
  assert.equal(result.report.eligible, false);
  assert.ok(result.report.reasons.includes("setup_history_truncated"));
  assert.equal(JSON.stringify(result.report).includes("private@example.com"), false);
  assert.equal(JSON.stringify(result.report).includes("never-return-this"), false);

  setupTruncated = false;
  data.user_credits = { balance: 0, topped_up_on: null };
  data.credit_settings = null;
  const fallback = await auditAutoRefillMember(db, stripe, USER, NOW);
  assert.equal(fallback.report.weeklyFreeFloor, 5, "missing setting uses the database's fallback");
  assert.ok(fallback.report.reasons.includes("weekly_free_floor_due"));
  data.credit_settings = { value: 0 };
  assert.equal((await auditAutoRefillMember(db, stripe, USER, NOW)).report.eligible, true, "configured zero is not replaced by fallback");
  configError = true;
  assert.ok((await auditAutoRefillMember(db, stripe, USER, NOW)).report.reasons.includes("weekly_free_floor_unavailable"));
  configError = false; data.user_credits = null;
  const missing = await auditAutoRefillMember(db, stripe, USER, NOW);
  assert.ok(missing.report.reasons.includes("balance_unavailable"));
  assert.equal(missing.report.effectiveBalance, null);
});
