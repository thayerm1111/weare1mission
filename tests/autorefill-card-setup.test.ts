import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as crypto from "node:crypto";
import ts from "typescript";
import type Stripe from "stripe";
import type { SupabaseClient } from "@supabase/supabase-js";
import * as cardSetup from "../src/lib/autorefill/cardSetup";

const USER = "11111111-1111-4111-8111-111111111111";
const ORIGIN = "https://weare1mission.com";
const TERMS = { credits: 50, priceCents: 1999, threshold: 10 };
type Row = Record<string, any>;

/** A small persisted-row model: reads are snapshots and updates honor all CAS filters. */
function database(patch: Row = {}) {
  const state = {
    row: {
      user_id: USER, enabled: false, status: "active", threshold: TERMS.threshold,
      refill_credits: TERMS.credits, refill_price_cents: TERMS.priceCents,
      stripe_customer_id: "cus_member", stripe_payment_method_id: null,
      consent_at: null, consent_source: null, consent_reference: null,
      setup_session_id: "cs_current", settings_revision: "revision_initial", ...patch,
    } as Row | null,
    failRead: false, failWrite: false, writes: [] as Row[],
  };
  const admin = {
    from(table: string) {
      assert.equal(table, "user_autorefill");
      let operation = "read";
      let payload: Row = {};
      let ignoreDuplicates = false;
      const filters: [string, unknown][] = [];
      const execute = async () => {
        if ((operation === "read" && state.failRead) || (operation !== "read" && state.failWrite)) {
          return { data: null, error: { message: "private database failure" } };
        }
        const matches = !!state.row && filters.every(([key, value]) => state.row![key] === value);
        if (operation === "update") {
          if (!matches) return { data: null, error: null };
          state.row = { ...state.row, ...payload };
          state.writes.push(structuredClone(payload));
        } else if (operation === "upsert") {
          if (state.row && ignoreDuplicates) return { data: null, error: null };
          state.row = { settings_revision: "revision_default", ...state.row, ...payload };
          state.writes.push(structuredClone(payload));
        } else if (!matches) {
          return { data: null, error: null };
        }
        return { data: structuredClone(state.row), error: null };
      };
      const query = {
        select(_columns?: string) { return query; },
        eq(key: string, value: unknown) { filters.push([key, value]); return query; },
        update(next: Row) { operation = "update"; payload = next; return query; },
        upsert(next: Row, options?: { ignoreDuplicates?: boolean }) {
          operation = "upsert"; payload = next; ignoreDuplicates = !!options?.ignoreDuplicates; return query;
        },
        maybeSingle: execute,
        then(resolve: (value: Awaited<ReturnType<typeof execute>>) => unknown, reject: (error: unknown) => unknown) {
          return execute().then(resolve, reject);
        },
      };
      return query;
    },
  } as unknown as SupabaseClient;
  return { state, admin };
}

function fixture(patch: Row = {}) {
  const db = database(patch);
  const metadata = {
    user_id: USER, kind: "autorefill_setup", autorefill_consent: cardSetup.AUTOREFILL_CONSENT_VERSION,
    refill_credits: String(TERMS.credits), refill_price_cents: String(TERMS.priceCents), threshold: String(TERMS.threshold),
  };
  const session = {
    id: "cs_current", mode: "setup", status: "complete", customer: "cus_member", setup_intent: "seti_current", metadata,
  } as unknown as Stripe.Checkout.Session;
  const setup = {
    id: "seti_current", status: "succeeded", usage: "off_session", customer: "cus_member", payment_method: "pm_member",
    metadata: { ...metadata, kind: "autorefill" },
  } as unknown as Stripe.SetupIntent;
  const pm = {
    id: "pm_member", type: "card", customer: "cus_member", card: { brand: "visa", last4: "4242" },
  } as unknown as Stripe.PaymentMethod;
  const calls = { setupReads: 0, cardReads: 0, checkout: [] as Row[], expired: [] as string[], customerCreates: 0 };
  const hooks = { onCard: null as null | (() => Promise<void>), onCheckout: null as null | (() => Promise<void>), customerOwner: USER };
  const stripe = {
    setupIntents: { async retrieve() { calls.setupReads++; return structuredClone(setup); } },
    paymentMethods: { async retrieve() { calls.cardReads++; await hooks.onCard?.(); return structuredClone(pm); } },
    customers: {
      async retrieve() { return { id: "cus_member", metadata: { user_id: hooks.customerOwner } }; },
      async create() { calls.customerCreates++; return { id: "cus_new", metadata: { user_id: USER } }; },
    },
    checkout: { sessions: {
      async create(params: Row) {
        calls.checkout.push(structuredClone(params)); await hooks.onCheckout?.();
        return { id: "cs_created", url: "https://checkout.stripe.test/setup", ...params };
      },
      async expire(id: string) { calls.expired.push(id); },
      async retrieve() { return structuredClone(session); },
    } },
  } as unknown as Stripe;
  return { ...db, session, setup, pm, stripe, calls, hooks };
}

function endpoint(h = fixture(), options: { stripeOffline?: boolean; denied?: boolean; signedOut?: boolean } = {}) {
  let membershipChecks = 0;
  let stripeConstructed = 0;
  const authTokens: Array<string | undefined> = [];
  const dependencies: Record<string, unknown> = {
    "node:crypto": crypto,
    stripe: function StripeFixture() { stripeConstructed++; return h.stripe; },
    "@/lib/supabase/server": { createClient: () => ({ auth: { getUser: async (token?: string) => {
      authTokens.push(token);
      return { data: { user: options.signedOut ? null : { id: USER, email: "member@example.test" } }, error: null };
    } } }) },
    "@/lib/supabase/admin": { createAdminClient: () => h.admin },
    "@/lib/memberAccess": { memberAccessDenied: async () => {
      membershipChecks++;
      return options.denied ? Response.json({ error: "active_membership_required" }, { status: 403 }) : null;
    } },
    "@/lib/creditConfig": {
      AUTOREFILL: { threshold: 3, credits: 50, priceCents: 1999, manualCredits: 200, manualPriceCents: 3999 },
      AUTOREFILL_OPTIONS: [{ credits: 50, priceCents: 1999 }, { credits: 200, priceCents: 3999 }],
    },
    "@/lib/autorefill/cardSetup": cardSetup,
  };
  const { outputText } = ts.transpileModule(readFileSync("src/app/api/autorefill/route.ts", "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
  });
  const exported: Record<string, unknown> = {};
  new Function("require", "exports", "process", outputText)((name: string) => {
    assert.ok(Object.hasOwn(dependencies, name), `Unexpected dependency: ${name}`);
    return dependencies[name];
  }, exported, { env: options.stripeOffline ? {} : { STRIPE_SECRET_KEY: "sk_test_fixture_only" } });
  function request(body: Row, options: { origin?: string | null; bearer?: boolean } = {}) {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (options.origin !== null) headers.origin = options.origin ?? ORIGIN;
    if (options.bearer) headers.authorization = "Bearer fixture_access_token";
    return new Request(`${ORIGIN}/api/autorefill`, { method: "POST", headers, body: JSON.stringify(body) });
  }
  return {
    ...h, post: exported.POST as (request: Request) => Promise<Response>, request, authTokens,
    counts: () => ({ membershipChecks, stripeConstructed }),
  };
}

test("only a succeeded off-session setup with the matching saved card activates once", async () => {
  const h = fixture();
  assert.deepEqual(await cardSetup.completeRefillCardSetup(h.admin, h.stripe, h.session, USER), { saved: true, alreadySaved: false });
  assert.equal(h.state.row?.enabled, true);
  assert.equal(h.state.row?.stripe_payment_method_id, "pm_member");
  assert.equal(h.state.row?.consent_reference, "seti_current");
  assert.equal(h.state.row?.setup_session_id, null);
  assert.deepEqual(await cardSetup.completeRefillCardSetup(h.admin, h.stripe, h.session, USER), { saved: false, alreadySaved: true });
  assert.equal(h.state.writes.length, 1);
  h.state.row!.enabled = false;
  assert.deepEqual(await cardSetup.completeRefillCardSetup(h.admin, h.stripe, h.session, USER), { saved: false, alreadySaved: false });
  assert.equal(h.state.row?.enabled, false, "a replay after opt-out never re-enables billing");
});

test("one-time payments, missing consent, unsuccessful setups and wrong owners cannot activate", async () => {
  const cases: Array<(h: ReturnType<typeof fixture>) => void> = [
    h => { h.session.mode = "payment"; },
    h => { h.session.customer = "cus_other"; },
    h => { delete h.session.metadata!.autorefill_consent; },
    h => { h.session.metadata!.user_id = "different_member"; },
    h => { h.setup.status = "requires_payment_method"; },
    h => { h.setup.usage = "on_session"; },
    h => { h.setup.customer = "cus_other"; },
    h => { h.setup.metadata!.user_id = "different_member"; },
    h => { delete h.setup.metadata!.autorefill_consent; },
    h => { h.setup.payment_method = null; },
    h => { h.pm.customer = "cus_other"; },
    h => { h.pm.customer = null; },
    h => { h.pm.type = "sepa_debit"; },
  ];
  for (const change of cases) {
    const h = fixture(); change(h);
    await assert.rejects(cardSetup.completeRefillCardSetup(h.admin, h.stripe, h.session, USER));
    assert.equal(h.state.row?.enabled, false);
    assert.equal(h.state.writes.length, 0);
  }
});

test("replaced or cancelled sessions and changed billing terms never activate", async () => {
  for (const setup_session_id of [null, "cs_replacement"]) {
    const h = fixture({ setup_session_id });
    assert.deepEqual(await cardSetup.completeRefillCardSetup(h.admin, h.stripe, h.session, USER), { saved: false, alreadySaved: false });
    assert.equal(h.calls.cardReads, 0);
    assert.equal(h.state.writes.length, 0);
  }
  for (const patch of [{ refill_price_cents: 2999 }, { refill_credits: 200 }, { threshold: 3 }]) {
    const h = fixture(patch);
    await assert.rejects(cardSetup.completeRefillCardSetup(h.admin, h.stripe, h.session, USER), /card_setup_settings_changed/);
    assert.equal(h.state.writes.length, 0);
  }
});

test("an opt-out while Stripe is verifying a card wins over late completion", async () => {
  const h = fixture();
  h.hooks.onCard = async () => {
    h.state.row = { ...h.state.row, enabled: false, setup_session_id: null, settings_revision: "member_turned_off" };
  };
  assert.deepEqual(await cardSetup.completeRefillCardSetup(h.admin, h.stripe, h.session, USER), { saved: false, alreadySaved: false });
  assert.equal(h.state.row?.enabled, false);
  assert.equal(h.state.writes.length, 0);
});

test("storage failures cannot be mistaken for a successful authorization", async () => {
  for (const failure of ["failRead", "failWrite"] as const) {
    const h = fixture(); h.state[failure] = true;
    await assert.rejects(cardSetup.completeRefillCardSetup(h.admin, h.stripe, h.session, USER), /billing_storage_unavailable/);
    assert.equal(h.state.row?.enabled, false);
  }
});

test("a payment-method token alone is insufficient: it must be a card attached to this customer", async () => {
  for (const customer of [null, "cus_other"]) {
    const h = fixture(); h.pm.customer = customer;
    await assert.rejects(cardSetup.verifiedRefillCard(h.stripe, "cus_member", "pm_member"), /card_setup_required/);
  }
});

test("customer lookup rejects a conflicting owner and creating a customer never implies consent", async () => {
  const conflicting = fixture();
  conflicting.hooks.customerOwner = "different_member";
  await assert.rejects(cardSetup.refillCustomerFor(conflicting.admin, conflicting.stripe, USER), /customer_owner_mismatch/);
  assert.equal(conflicting.state.writes.length, 0);
  const fresh = fixture({ stripe_customer_id: null, setup_session_id: null });
  assert.equal(await cardSetup.refillCustomerFor(fresh.admin, fresh.stripe, USER, "member@example.test"), "cus_new");
  assert.equal(fresh.state.row?.stripe_customer_id, "cus_new");
  assert.equal(fresh.state.row?.enabled, false);
  assert.equal(fresh.state.row?.consent_reference, null);
});

test("opt-out and forgetting a card work without Stripe or active membership, with no detach", async () => {
  for (const action of ["toggle", "removecard"]) {
    const h = endpoint(fixture({ enabled: true, stripe_payment_method_id: "pm_member" }), { stripeOffline: true, denied: true });
    const response = await h.post(h.request({ action, enabled: false }));
    assert.equal(response.status, 200);
    assert.equal(h.state.row?.enabled, false);
    assert.equal(h.state.row?.setup_session_id, null);
    assert.deepEqual(h.counts(), { membershipChecks: 0, stripeConstructed: 0 });
    if (action === "removecard") assert.equal(h.state.row?.stripe_payment_method_id, null);
  }
});

test("same-origin cookies and authenticated native origins work; cross-origin cookies cannot change billing", async () => {
  for (const origin of ["capacitor://localhost", "https://localhost", "http://localhost", null]) {
    const h = endpoint();
    assert.equal((await h.post(h.request({ action: "toggle", enabled: false }, { origin, bearer: true }))).status, 200);
    assert.deepEqual(h.authTokens, ["fixture_access_token"], "the bearer allowing native origin is the exact credential verified");
    const missingBearer = endpoint();
    assert.equal((await missingBearer.post(missingBearer.request({ action: "toggle", enabled: false }, { origin }))).status, 403);
    assert.equal(missingBearer.state.writes.length, 0);
  }
  const untrusted = endpoint();
  assert.equal((await untrusted.post(untrusted.request({ action: "toggle", enabled: false }, { origin: "https://untrusted.example", bearer: true }))).status, 403);
  const signedOut = endpoint(fixture(), { signedOut: true });
  assert.equal((await signedOut.post(signedOut.request({ action: "toggle", enabled: false }, { origin: "capacitor://localhost", bearer: true }))).status, 401);
});

test("starting setup requires explicit consent and the exact currently displayed billing terms", async () => {
  for (const [body, status] of [
    [{ action: "setup", expectedTerms: TERMS, authorizedTerms: TERMS }, 400],
    [{ action: "setup", consent: true }, 409],
    [{ action: "setup", consent: true, expectedTerms: { ...TERMS, priceCents: 999 } }, 409],
  ] as const) {
    const h = endpoint();
    assert.equal((await h.post(h.request(body))).status, status);
    assert.equal(h.calls.checkout.length, 0);
    assert.equal(h.state.row?.enabled, false);
  }
});

test("new setup captures the consent version and amount but does not enable until completion", async () => {
  const h = endpoint();
  const response = await h.post(h.request({ action: "setup", consent: true, expectedTerms: TERMS, authorizedTerms: TERMS }));
  assert.equal(response.status, 200);
  assert.equal(h.state.row?.enabled, false);
  assert.equal(h.state.row?.setup_session_id, "cs_created");
  assert.equal(h.calls.checkout.length, 1);
  const requested = h.calls.checkout[0];
  assert.equal(requested.mode, "setup");
  assert.equal(requested.customer, "cus_member");
  assert.equal(requested.metadata.autorefill_consent, cardSetup.AUTOREFILL_CONSENT_VERSION);
  assert.equal(requested.metadata.refill_price_cents, "1999");
  assert.equal(requested.metadata.refill_credits, "50");
  assert.equal(requested.metadata.threshold, "10");
  assert.equal(requested.setup_intent_data.metadata.user_id, USER);
  assert.equal(requested.setup_intent_data.metadata.autorefill_consent, cardSetup.AUTOREFILL_CONSENT_VERSION);
  assert.match(requested.custom_text.submit.message, /\$19\.99.*50 credits.*below 10/);
});

test("an opt-out during Checkout creation cancels its reservation and expires the unreturned session", async () => {
  const h = endpoint();
  h.hooks.onCheckout = async () => {
    assert.match(h.state.row?.setup_session_id, /^pending:/);
    assert.equal((await h.post(h.request({ action: "toggle", enabled: false }))).status, 200);
  };
  const response = await h.post(h.request({ action: "setup", consent: true, expectedTerms: TERMS, authorizedTerms: TERMS }));
  assert.equal(response.status, 502);
  assert.equal(h.state.row?.enabled, false);
  assert.equal(h.state.row?.setup_session_id, null);
  assert.deepEqual(h.calls.expired, ["cs_created"]);
});

test("a legacy card without consent cannot be toggled on; a concurrent opt-out wins over a verified toggle", async () => {
  const legacy = endpoint(fixture({ stripe_payment_method_id: "pm_member", setup_session_id: null }));
  const body = { action: "toggle", enabled: true, consent: true, expectedTerms: TERMS, authorizedTerms: TERMS };
  assert.equal((await legacy.post(legacy.request(body))).status, 409);
  assert.equal(legacy.calls.cardReads, 0);
  const h = endpoint(fixture({ stripe_payment_method_id: "pm_member", setup_session_id: null,
    consent_at: "2026-11-29T00:00:00Z", consent_source: "setup_intent", consent_reference: "seti_previous" }));
  h.hooks.onCard = async () => {
    assert.equal((await h.post(h.request({ action: "toggle", enabled: false }))).status, 200);
  };
  assert.equal((await h.post(h.request(body))).status, 503);
  assert.equal(h.state.row?.enabled, false);
});

test("one-time checkout never requests recurring authorization or changes the refill card", async () => {
  const h = endpoint(fixture({ setup_session_id: null }));
  const response = await h.post(h.request({ action: "manual" }));
  assert.equal(response.status, 200);
  const requested = h.calls.checkout[0];
  assert.equal(requested.mode, "payment");
  assert.equal(requested.metadata.kind, "manual_topup");
  assert.equal(requested.payment_intent_data.setup_future_usage, undefined);
  assert.equal(h.state.row?.enabled, false);
  assert.equal(h.state.row?.stripe_payment_method_id, null);
  assert.equal(h.calls.cardReads, 0);
});

test("a plan change rejects a stale selected price even when the old persisted terms still match", async () => {
  const h = endpoint();
  const body = { action: "plan", credits: 200, consent: true, expectedTerms: TERMS,
    authorizedTerms: { credits: 200, priceCents: 2999, threshold: TERMS.threshold } };
  const stale = await h.post(h.request(body));
  assert.equal(stale.status, 409);
  assert.equal(h.state.row?.refill_credits, TERMS.credits);
  assert.equal(h.state.row?.refill_price_cents, TERMS.priceCents);
  const accepted = await h.post(h.request({ ...body, authorizedTerms: { ...body.authorizedTerms, priceCents: 3999 } }));
  assert.equal(accepted.status, 200);
  assert.equal(h.state.row?.refill_credits, 200);
  assert.equal(h.state.row?.refill_price_cents, 3999);
  assert.equal(h.state.row?.enabled, false, "selecting a refill size alone cannot enable recurring charges");
});

test("settings write failures return an error instead of a false opt-out success", async () => {
  const h = endpoint(fixture({ enabled: true })); h.state.failWrite = true;
  const response = await h.post(h.request({ action: "toggle", enabled: false }));
  assert.equal(response.status, 503);
  assert.equal(h.state.row?.enabled, true);
  assert.doesNotMatch(await response.text(), /private database failure/);
});
