import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type Stripe from "stripe";
import { AUTOREFILL, AUTOREFILL_OPTIONS } from "@/lib/creditConfig";

type Db = Pick<SupabaseClient, "from">;
type StripeReader = Pick<Stripe, "paymentMethods" | "setupIntents" | "paymentIntents">;
const HISTORY_LIMIT = 200;
const COOLDOWN_MS = 15 * 60 * 1000;
const HISTORY_MS = 90 * 24 * 60 * 60 * 1000;
const READ_REQUEST = { timeout: 5_000, maxNetworkRetries: 0 };
const READ_TIMEOUT_MS = 7_000;
const CONSENT_SOURCES = new Set(["setup_intent", "historical_setup_intent", "member_toggle", "member_plan"]);
const SETTINGS_COLUMNS = "user_id,enabled,status,threshold,refill_credits,refill_price_cents,stripe_customer_id,stripe_payment_method_id,last_refill_at,consent_at,consent_source,consent_reference,settings_revision,setup_session_id,setup_requested_at";

export type RecoverySettings = {
  user_id: string; enabled: boolean; status: string | null;
  threshold: number | null; refill_credits: number | null; refill_price_cents: number | null;
  stripe_customer_id: string | null; stripe_payment_method_id: string | null;
  last_refill_at: string | null; consent_at: string | null; consent_source: string | null;
  consent_reference: string | null; settings_revision: string | null;
  setup_session_id: string | null; setup_requested_at: string | null;
};
export type SetupFact = {
  id: string; status: string; usage: string | null; customerId: string | null;
  paymentMethodId: string | null; userId: string | null; kind: string | null; created: number;
};
export type PaymentFact = {
  id: string; status: string; customerId: string | null; paymentMethodId: string | null;
  userId: string | null; kind: string | null; created: number; amount: number;
  amountReceived: number; currency: string; credits: number | null;
};
export type GrantFact = { id: string; amount: number; created_at: string };
export type AttemptFact = {
  id: string; state: string; stripe_payment_intent_id: string | null; amount_cents: number;
  credits: number; currency: string; customer_id: string; payment_method_id: string;
  created_at: string; closed_at: string | null; credited_at: string | null;
};
type CardFact = { id: string; customerId: string | null; type: string; expMonth: number | null; expYear: number | null };
export type RecoveryEvidence = {
  settings: RecoverySettings;
  profile: { status: string | null; access_expires_at: string | null } | null;
  balance: number | null; toppedUpOn: string | null; weeklyFreeFloor: number | null; card: CardFact | null;
  setups: SetupFact[]; payments: PaymentFact[]; grants: GrantFact[]; attempts: AttemptFact[];
  problems: string[]; now: number;
};
export type RecoveryReport = {
  userId: string; auditedAt: string; eligible: boolean; reasons: string[];
  balance: number | null; effectiveBalance: number | null; weeklyFreeFloor: number | null; weeklyFloorPending: boolean | null;
  threshold: number | null; refillCredits: number | null; amountCents: number | null;
  refillStatus: string | null; memberStatus: string | null; accessExpiresAt: string | null; lastRefillAt: string | null;
  cardLinked: boolean;
  consent: { verified: boolean; setupIntentId: string | null; consentedAt: string | null; importNeeded: boolean };
  history: { setupIntentsScanned: number; paymentsScanned: number; refillPayments: number; creditGrants: number;
    openAttemptIds: string[]; payments: { id: string; status: string; amountCents: number; credits: number | null;
      createdAt: string; creditEvidence: "attempt" | "legacy_time_amount" | "none" }[] };
};
export type AuditedRecoveryMember = { report: RecoveryReport; settings: RecoverySettings | null; proof: SetupFact | null };

/** Mirror get_credit_balance's Monday-UTC floor without granting credits or changing its date. */
function weeklyBalance(e: Pick<RecoveryEvidence, "balance" | "toppedUpOn" | "weeklyFreeFloor" | "now">) {
  const validBalance = e.balance !== null && Number.isSafeInteger(e.balance) && e.balance >= 0;
  const validFloor = e.weeklyFreeFloor !== null && Number.isSafeInteger(e.weeklyFreeFloor) && e.weeklyFreeFloor >= 0;
  const date = new Date(e.now);
  const weekStart = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() - (date.getUTCDay() + 6) % 7);
  const topped = e.toppedUpOn === null ? null : Date.parse(e.toppedUpOn);
  const validDate = topped === null || Number.isFinite(topped);
  const pending = validDate ? topped === null || topped < weekStart : null;
  return { validFloor, validDate, pending,
    balance: validBalance && validFloor && validDate ? Math.max(e.balance!, pending ? e.weeklyFreeFloor! : e.balance!) : null };
}

function storedConsent(settings: RecoverySettings, now: number): boolean {
  const at = Date.parse(settings.consent_at ?? "");
  return Number.isFinite(at) && at <= now && CONSENT_SOURCES.has(settings.consent_source ?? "") &&
    typeof settings.consent_reference === "string" && settings.consent_reference.length > 0;
}

/** Pure audit decision. Financial grants are not inferred from a saved card or a normal pack purchase. */
export function evaluateRecoveryEvidence(e: RecoveryEvidence): AuditedRecoveryMember {
  const r = e.settings;
  const problems = new Set(e.problems);
  const threshold = r.threshold ?? AUTOREFILL.threshold;
  const credits = r.refill_credits ?? AUTOREFILL.credits;
  const amount = r.refill_price_cents ?? AUTOREFILL.priceCents;
  const weekly = weeklyBalance(e);
  if (!r.enabled) problems.add("not_enabled");
  if (!r.settings_revision) problems.add("settings_revision_missing");
  if (r.setup_session_id != null || r.setup_requested_at != null) problems.add("setup_in_progress");
  if (!["active", "paused"].includes(r.status ?? "")) problems.add("invalid_refill_status");
  if (!Number.isSafeInteger(threshold) || threshold <= 0 ||
      !AUTOREFILL_OPTIONS.some((option) => option.credits === credits && option.priceCents === amount)) problems.add("invalid_refill_plan");
  if (!e.profile || e.profile.status !== "active") problems.add("membership_inactive");
  if (e.profile?.access_expires_at != null && !(Date.parse(e.profile.access_expires_at) > e.now)) problems.add("membership_expired");
  if (e.balance === null || !Number.isSafeInteger(e.balance) || e.balance < 0) problems.add("balance_unavailable");
  else if (e.balance >= threshold) problems.add("balance_not_below_threshold");
  else if (weekly.balance !== null && weekly.balance >= threshold) problems.add("weekly_free_floor_due");
  if (!weekly.validFloor) problems.add("weekly_free_floor_unavailable");
  if (!weekly.validDate) problems.add("weekly_floor_date_unavailable");
  if (r.last_refill_at) {
    const last = Date.parse(r.last_refill_at);
    if (!Number.isFinite(last)) problems.add("invalid_refill_timestamp");
    else if (e.now - last < COOLDOWN_MS) problems.add("recent_refill");
  }
  if (!r.stripe_customer_id) problems.add("missing_customer");
  if (!r.stripe_payment_method_id) problems.add("missing_payment_method");
  const cardLinked = !!e.card && e.card.id === r.stripe_payment_method_id &&
    !!r.stripe_customer_id && e.card.customerId === r.stripe_customer_id;
  if (r.stripe_payment_method_id && !e.card) problems.add("payment_method_unavailable");
  else if (e.card && !cardLinked) problems.add("payment_method_customer_mismatch");
  if (e.card) {
    if (e.card.type !== "card") problems.add("payment_method_unsupported");
    else if (!Number.isInteger(e.card.expMonth) || !Number.isInteger(e.card.expYear) ||
      (e.card.expMonth ?? 0) < 1 || (e.card.expMonth ?? 0) > 12 ||
      Date.UTC(e.card.expYear ?? 0, e.card.expMonth ?? 0, 1) <= e.now) problems.add("payment_method_expired");
  }
  const proof = e.setups.filter((s) => s.status === "succeeded" && s.usage === "off_session" &&
    ["autorefill", "autorefill_setup"].includes(s.kind ?? "") && s.userId === r.user_id &&
    s.customerId === r.stripe_customer_id && s.paymentMethodId === r.stripe_payment_method_id &&
    Number.isFinite(s.created) && s.created > 0 && s.created * 1000 <= e.now)
    .sort((a, b) => b.created - a.created)[0] ?? null;
  if (!proof) problems.add("verified_autorefill_consent_missing");

  const open = e.attempts.filter((a) => a.closed_at === null);
  if (open.length) problems.add("open_refill_attempt");
  if (e.payments.some((p) => p.kind === "autorefill" && p.userId !== r.user_id)) problems.add("payment_member_mismatch");
  const refills = e.payments.filter((p) => p.kind === "autorefill" && p.userId === r.user_id)
    .sort((a, b) => a.created - b.created);
  const usedGrants = new Set<string>();
  let previousPaidAt: number | null = null;
  const payments: RecoveryReport["history"]["payments"] = [];
  for (const p of refills) {
    let evidence: "attempt" | "legacy_time_amount" | "none" = "none";
    if (p.customerId !== r.stripe_customer_id || !Number.isFinite(p.created) || p.created <= 0) {
      problems.add("payment_history_mismatch");
      continue;
    }
    if (["processing", "requires_confirmation", "requires_capture"].includes(p.status)) problems.add("pending_payment");
    else if (p.status === "requires_action") problems.add("reauthentication_required");
    else if (p.status === "requires_payment_method" && p.paymentMethodId === r.stripe_payment_method_id &&
        (!proof || proof.created <= p.created)) problems.add("reauthentication_required");
    else if (!["succeeded", "canceled", "requires_payment_method"].includes(p.status)) problems.add("unknown_payment_status");
    if (p.status === "succeeded") {
      const validAmount = p.currency === "usd" && p.amountReceived === p.amount &&
        AUTOREFILL_OPTIONS.some((option) => option.credits === p.credits && option.priceCents === p.amount);
      if (!validAmount) problems.add("payment_amount_mismatch");
      if (previousPaidAt !== null && (p.created - previousPaidAt) * 1000 < COOLDOWN_MS) problems.add("possible_duplicate_refills");
      previousPaidAt = p.created;
      if (e.now - p.created * 1000 < COOLDOWN_MS) problems.add("recent_paid_refill");
      const settled = e.attempts.find((a) => a.stripe_payment_intent_id === p.id && a.state === "credited" &&
        a.credited_at !== null && a.customer_id === p.customerId && a.payment_method_id === p.paymentMethodId &&
        a.amount_cents === p.amount && a.credits === p.credits && a.currency === p.currency);
      if (settled) evidence = "attempt";
      else {
        // The legacy grant had no PI identifier. A unique time+amount match is evidence only;
        // ambiguous or absent matches never authorize another automatic charge.
        const matches = e.grants.filter((g) => !usedGrants.has(g.id) && g.amount === p.credits &&
          Date.parse(g.created_at) >= p.created * 1000 - 60_000 && Date.parse(g.created_at) <= p.created * 1000 + COOLDOWN_MS);
        if (matches.length === 1) { usedGrants.add(matches[0].id); evidence = "legacy_time_amount"; }
        else problems.add(matches.length ? "ambiguous_credit_history" : "paid_refill_without_credit_evidence");
      }
    }
    payments.push({ id: p.id, status: p.status, amountCents: p.amount, credits: p.credits,
      createdAt: new Date(p.created * 1000).toISOString(), creditEvidence: evidence });
  }
  const report: RecoveryReport = {
    userId: r.user_id, auditedAt: new Date(e.now).toISOString(), eligible: problems.size === 0, reasons: [...problems],
    balance: e.balance, effectiveBalance: weekly.balance, weeklyFreeFloor: e.weeklyFreeFloor, weeklyFloorPending: weekly.pending,
    threshold, refillCredits: credits, amountCents: amount,
    refillStatus: r.status, memberStatus: e.profile?.status ?? null, accessExpiresAt: e.profile?.access_expires_at ?? null,
    lastRefillAt: r.last_refill_at, cardLinked,
    consent: { verified: !!proof, setupIntentId: proof?.id ?? null,
      consentedAt: proof ? new Date(proof.created * 1000).toISOString() : null,
      importNeeded: !!proof && !storedConsent(r, e.now) },
    history: { setupIntentsScanned: e.setups.length, paymentsScanned: e.payments.length, refillPayments: refills.length,
      creditGrants: e.grants.length, openAttemptIds: open.map((a) => a.id), payments: payments.reverse().slice(0, 20) },
  };
  return { report, settings: r, proof };
}

function unavailable(userId: string, reason: string, now: number): AuditedRecoveryMember {
  return { settings: null, proof: null, report: { userId, auditedAt: new Date(now).toISOString(), eligible: false,
    reasons: [reason], balance: null, effectiveBalance: null, weeklyFreeFloor: null, weeklyFloorPending: null,
    threshold: null, refillCredits: null, amountCents: null,
    refillStatus: null, memberStatus: null, accessExpiresAt: null, lastRefillAt: null, cardLinked: false,
    consent: { verified: false, setupIntentId: null, consentedAt: null, importNeeded: false },
    history: { setupIntentsScanned: 0, paymentsScanned: 0, refillPayments: 0, creditGrants: 0, openAttemptIds: [], payments: [] } } };
}

const objectId = (value: string | { id: string } | null | undefined): string | null =>
  typeof value === "string" ? value : value?.id ?? null;

async function boundedStripeList<T extends { id: string }>(
  read: (after?: string) => Promise<{ data: T[]; has_more: boolean }>,
): Promise<{ data: T[]; truncated: boolean }> {
  const data: T[] = [];
  let after: string | undefined;
  for (let page = 0; page < 2; page++) {
    const result = await read(after);
    data.push(...result.data);
    if (!result.has_more) return { data, truncated: false };
    const next = result.data[result.data.length - 1]?.id;
    if (!next || next === after) return { data, truncated: true };
    after = next;
  }
  return { data, truncated: true };
}

/** All calls in this function are read-only. No balance RPC, card attachment, or Stripe mutation. */
export async function auditAutoRefillMember(db: Db, stripe: StripeReader, userId: string, now = Date.now()): Promise<AuditedRecoveryMember> {
  try {
    const settingsRead = await db.from("user_autorefill").select(SETTINGS_COLUMNS)
      .eq("user_id", userId).eq("enabled", true).abortSignal(AbortSignal.timeout(READ_TIMEOUT_MS)).maybeSingle();
    if (settingsRead.error) return unavailable(userId, "settings_unavailable", now);
    if (!settingsRead.data) return unavailable(userId, "not_enabled", now);
    const settings = settingsRead.data as RecoverySettings;
    if (settings.user_id !== userId || settings.enabled !== true) return unavailable(userId, "settings_mismatch", now);
    const lastRefill = Date.parse(settings.last_refill_at ?? "");
    const sinceMs = Math.min(now - HISTORY_MS, Number.isFinite(lastRefill) ? lastRefill - COOLDOWN_MS : now);
    const since = new Date(sinceMs).toISOString();
    const [profile, balance, freeFloor, grants, attempts] = await Promise.all([
      db.from("profiles").select("status,access_expires_at").eq("id", userId).abortSignal(AbortSignal.timeout(READ_TIMEOUT_MS)).maybeSingle(),
      db.from("user_credits").select("balance,topped_up_on").eq("user_id", userId).abortSignal(AbortSignal.timeout(READ_TIMEOUT_MS)).maybeSingle(),
      db.from("credit_settings").select("value").eq("key", "daily_free").abortSignal(AbortSignal.timeout(READ_TIMEOUT_MS)).maybeSingle(),
      db.from("credit_transactions").select("id,amount,created_at").eq("user_id", userId)
        .eq("kind", "purchase").eq("feature", "autorefill").gte("created_at", since)
        .order("created_at", { ascending: false }).limit(HISTORY_LIMIT + 1).abortSignal(AbortSignal.timeout(READ_TIMEOUT_MS)),
      db.from("autorefill_attempts").select("id,state,stripe_payment_intent_id,amount_cents,credits,currency,customer_id,payment_method_id,created_at,closed_at,credited_at")
        .eq("user_id", userId).order("created_at", { ascending: false }).limit(HISTORY_LIMIT + 1).abortSignal(AbortSignal.timeout(READ_TIMEOUT_MS)),
    ]);
    const problems: string[] = [];
    if (profile.error) problems.push("membership_unavailable");
    if (balance.error) problems.push("balance_unavailable");
    if (freeFloor.error) problems.push("weekly_free_floor_unavailable");
    if (grants.error || attempts.error) problems.push("ledger_history_unavailable");
    if ((grants.data?.length ?? 0) > HISTORY_LIMIT || (attempts.data?.length ?? 0) > HISTORY_LIMIT) problems.push("ledger_history_truncated");
    let card: CardFact | null = null;
    let setups: SetupFact[] = [];
    let payments: PaymentFact[] = [];
    if (settings.stripe_customer_id && settings.stripe_payment_method_id) {
      const customer = settings.stripe_customer_id, paymentMethod = settings.stripe_payment_method_id;
      const results = await Promise.allSettled([
        stripe.paymentMethods.retrieve(paymentMethod, {}, READ_REQUEST),
        boundedStripeList((after) => stripe.setupIntents.list({ customer, payment_method: paymentMethod, limit: 100, ...(after ? { starting_after: after } : {}) }, READ_REQUEST)),
        boundedStripeList((after) => stripe.paymentIntents.list({ customer, created: { gte: Math.floor(sinceMs / 1000) }, limit: 100, ...(after ? { starting_after: after } : {}) }, READ_REQUEST)),
      ]);
      const pm = results[0];
      if (pm.status === "fulfilled") card = { id: pm.value.id, customerId: objectId(pm.value.customer), type: pm.value.type,
        expMonth: pm.value.card?.exp_month ?? null, expYear: pm.value.card?.exp_year ?? null };
      else problems.push("payment_method_unavailable");
      const si = results[1];
      if (si.status === "fulfilled") {
        if (si.value.truncated) problems.push("setup_history_truncated");
        setups = si.value.data.map((s) => ({ id: s.id, status: s.status, usage: s.usage, customerId: objectId(s.customer),
          paymentMethodId: objectId(s.payment_method), userId: s.metadata?.user_id ?? null, kind: s.metadata?.kind ?? null, created: s.created }));
      } else problems.push("setup_history_unavailable");
      const pi = results[2];
      if (pi.status === "fulfilled") {
        if (pi.value.truncated) problems.push("payment_history_truncated");
        payments = pi.value.data.map((p) => ({ id: p.id, status: p.status, customerId: objectId(p.customer), paymentMethodId: objectId(p.payment_method),
          userId: p.metadata?.user_id ?? null, kind: p.metadata?.kind ?? null, created: p.created, amount: p.amount,
          amountReceived: p.amount_received, currency: p.currency, credits: /^\d+$/.test(p.metadata?.credits ?? "") ? Number(p.metadata.credits) : null }));
      } else problems.push("payment_history_unavailable");
    }
    const floor = freeFloor.error ? null : freeFloor.data?.value ?? 5;
    return evaluateRecoveryEvidence({ settings, profile: profile.error ? null : profile.data,
      balance: balance.error || typeof balance.data?.balance !== "number" ? null : balance.data.balance,
      toppedUpOn: balance.data?.topped_up_on ?? null, weeklyFreeFloor: typeof floor === "number" ? floor : null,
      grants: (grants.data ?? []) as GrantFact[], attempts: (attempts.data ?? []) as AttemptFact[], card, setups, payments, problems, now });
  } catch { return unavailable(userId, "audit_unavailable", now); }
}

export function summarizeRecoveryReports(reports: RecoveryReport[]) {
  const reasons: Record<string, number> = {};
  for (const report of reports) for (const reason of report.reasons) reasons[reason] = (reasons[reason] ?? 0) + 1;
  const eligible = reports.filter((r) => r.eligible);
  return { considered: reports.length, eligible: eligible.length, blocked: reports.length - eligible.length,
    eligibleAmountCents: eligible.reduce((sum, r) => sum + (r.amountCents ?? 0), 0),
    consentImportsNeeded: eligible.filter((r) => r.consent.importNeeded).length, reasons };
}

export async function auditAutoRefillPage(db: Db, stripe: StripeReader, page: { limit: number; after: string | null }) {
  const deadline = Date.now() + 45_000;
  let query = db.from("user_autorefill").select("user_id").eq("enabled", true)
    .order("user_id", { ascending: true }).limit(page.limit + 1).abortSignal(AbortSignal.timeout(READ_TIMEOUT_MS));
  if (page.after) query = query.gt("user_id", page.after);
  const { data, error } = await query;
  if (error) throw new Error("settings_unavailable");
  const all = (data ?? []) as { user_id: string }[];
  const ids = all.slice(0, page.limit).map((r) => r.user_id);
  const reports: RecoveryReport[] = [];
  // Complete consecutive batches so a time-limited page never skips a member in its cursor.
  for (let index = 0; index < ids.length; index += 3) {
    if (reports.length && deadline - Date.now() < 25_000) break;
    const batch = await Promise.all(ids.slice(index, index + 3).map((id) => auditAutoRefillMember(db, stripe, id)));
    reports.push(...batch.map((a) => a.report));
  }
  const hasMore = reports.length < ids.length || all.length > page.limit;
  return { ok: true, readOnly: true, aggregate: summarizeRecoveryReports(reports), members: reports,
    budgetLimited: reports.length < ids.length, nextCursor: hasMore ? reports[reports.length - 1]?.userId ?? null : null };
}

/** Import only verified consent, with a compare-and-set against every payment-setting field. */
export async function importHistoricalRecoveryConsent(db: Db, audit: AuditedRecoveryMember): Promise<boolean> {
  const r = audit.settings, proof = audit.proof;
  if (!audit.report.eligible || !audit.report.consent.importNeeded || !r || !proof || !r.settings_revision ||
      r.setup_session_id != null || r.setup_requested_at != null) return false;
  let query = db.from("user_autorefill").update({ consent_at: new Date(proof.created * 1000).toISOString(),
    consent_source: "historical_setup_intent", consent_reference: proof.id,
    settings_revision: randomUUID(), updated_at: new Date().toISOString() })
    .eq("user_id", r.user_id).eq("enabled", true).eq("settings_revision", r.settings_revision)
    .eq("stripe_customer_id", r.stripe_customer_id!).eq("stripe_payment_method_id", r.stripe_payment_method_id!)
    .is("setup_session_id", null).is("setup_requested_at", null);
  for (const column of ["status", "threshold", "refill_credits", "refill_price_cents", "last_refill_at", "consent_at", "consent_source", "consent_reference"] as const) {
    query = r[column] === null ? query.is(column, null) : query.eq(column, r[column]);
  }
  const { data, error } = await query.select("user_id").abortSignal(AbortSignal.timeout(READ_TIMEOUT_MS)).maybeSingle();
  return !error && data?.user_id === r.user_id;
}

type EngineResult = { userId: string; status: string; reason?: string; attemptId?: string; paymentIntentId?: string; credits?: number; amountCents?: number; balance?: number };
export type RecoveryDependencies = {
  audit: (userId: string) => Promise<AuditedRecoveryMember>;
  importConsent: (audit: AuditedRecoveryMember) => Promise<boolean>;
  run: (userId: string) => Promise<EngineResult>;
};

/** Dry runs and rejected audits cannot reach either a database write or the payment engine. */
export async function executeAutoRefillRecovery(userIds: string[], dryRun: boolean, deps: RecoveryDependencies) {
  const readOnly = dryRun !== false;
  const startedAt = Date.now();
  const members: { audit: RecoveryReport; outcome: EngineResult | { userId: string; status: string; reason?: string } }[] = [];
  for (const userId of userIds) {
    if (Date.now() - startedAt > 45_000) {
      members.push({ audit: unavailable(userId, "request_budget_exhausted", Date.now()).report,
        outcome: { userId, status: "not_started", reason: "request_budget_exhausted" } });
      continue;
    }
    let audit = await deps.audit(userId);
    if (readOnly || !audit.report.eligible) {
      members.push({ audit: audit.report, outcome: { userId, status: readOnly ? "dry_run" : "skipped" } });
      continue;
    }
    if (audit.report.consent.importNeeded) {
      let imported: boolean;
      try { imported = await deps.importConsent(audit); }
      catch {
        // No payment was attempted. Retain previous members' outcomes when this write is uncertain.
        members.push({ audit: audit.report, outcome: { userId, status: "not_started", reason: "consent_import_unavailable" } });
        continue;
      }
      if (!imported) {
        members.push({ audit: audit.report, outcome: { userId, status: "skipped", reason: "settings_changed" } });
        continue;
      }
      // Re-read after our own consent write; changes made by the member must still win.
      audit = await deps.audit(userId);
      if (!audit.report.eligible || audit.report.consent.importNeeded) {
        members.push({ audit: audit.report, outcome: { userId, status: "skipped", reason: "fresh_audit_blocked" } });
        continue;
      }
    }
    try {
      const result = await deps.run(userId);
      // Explicit allowlist: no error messages, customer objects, card data, or client secrets.
      const outcome: EngineResult = { userId, status: result.status,
        ...(result.reason && /^[a-z0-9_.:-]{1,100}$/i.test(result.reason) ? { reason: result.reason } : {}),
        ...(result.attemptId ? { attemptId: result.attemptId } : {}),
        ...(result.paymentIntentId ? { paymentIntentId: result.paymentIntentId } : {}),
        ...(typeof result.credits === "number" ? { credits: result.credits } : {}),
        ...(typeof result.amountCents === "number" ? { amountCents: result.amountCents } : {}),
        ...(typeof result.balance === "number" ? { balance: result.balance } : {}) };
      members.push({ audit: audit.report, outcome });
    } catch {
      // Never retry a possibly submitted payment here. The shared engine owns reconciliation.
      members.push({ audit: audit.report, outcome: { userId, status: "reconciliation_required", reason: "engine_outcome_unavailable" } });
    }
  }
  const outcomes: Record<string, number> = {};
  for (const member of members) outcomes[member.outcome.status] = (outcomes[member.outcome.status] ?? 0) + 1;
  return { ok: members.every((m) => ["dry_run", "skipped", "credited", "already_credited"].includes(m.outcome.status)),
    dryRun: readOnly, aggregate: summarizeRecoveryReports(members.map((m) => m.audit)), outcomes, members };
}
