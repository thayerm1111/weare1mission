import type { NextRequest } from "next/server";
import Stripe from "stripe";
import { createAdminClient } from "@/lib/supabase/admin";
import { gateAdmin } from "@/lib/sports/gate";
import { runAutoRefillMember } from "@/lib/autorefill/billing";
import { authorizeRecoveryRequest, parseRecoveryPage, parseRecoveryRequest } from "@/lib/autorefill/recoveryAuth";
import { auditAutoRefillMember, auditAutoRefillPage, executeAutoRefillRecovery, importHistoricalRecoveryConsent } from "@/lib/autorefill/recovery";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

const json = (body: unknown, status = 200) => Response.json(body, {
  status, headers: { "cache-control": "private, no-store", "x-content-type-options": "nosniff" },
});
const recoveryEnvironment = () => ({
  BILLING_RECOVERY_AUTH: process.env.BILLING_RECOVERY_AUTH,
  BILLING_RECOVERY_AUTH_ISSUED_AT: process.env.BILLING_RECOVERY_AUTH_ISSUED_AT,
  BILLING_RECOVERY_AUTH_EXPIRES_AT: process.env.BILLING_RECOVERY_AUTH_EXPIRES_AT,
});

/**
 * GET is a paginated audit, with no writes in either Stripe or Supabase.
 * POST defaults to dryRun. Explicit recovery accepts only up to five member IDs;
 * amounts, cards and customers always come from freshly verified stored settings.
 * The temporary credential is route-specific, header-only, and expires within 24h.
 * There is no subscription, card attachment, customer creation, or force-charge path.
 */
export async function GET(req: NextRequest) {
  if (!(await authorizeRecoveryRequest(req.headers, recoveryEnvironment(), gateAdmin)).ok) return json({ error: "not_found" }, 404);
  const page = parseRecoveryPage(new URL(req.url).searchParams);
  if (!page) return json({ error: "invalid_pagination" }, 400);
  const admin = createAdminClient(), secret = process.env.STRIPE_SECRET_KEY;
  if (!admin || !secret) return json({ error: "billing_unavailable" }, 503);
  try { return json(await auditAutoRefillPage(admin, new Stripe(secret), page)); }
  catch { return json({ error: "audit_unavailable" }, 503); }
}

export async function POST(req: NextRequest) {
  const auth = await authorizeRecoveryRequest(req.headers, recoveryEnvironment(), gateAdmin);
  if (!auth.ok) return json({ error: "not_found" }, 404);
  if (new URL(req.url).search.length) return json({ error: "query_parameters_not_allowed" }, 400);
  const origin = req.headers.get("origin");
  if (auth.mode === "admin" && origin && origin !== new URL(req.url).origin) return json({ error: "invalid_origin" }, 403);
  if (!req.headers.get("content-type")?.toLowerCase().startsWith("application/json")) return json({ error: "json_required" }, 415);
  if (Number(req.headers.get("content-length") ?? 0) > 8192) return json({ error: "request_too_large" }, 413);
  let value: unknown;
  try {
    const raw = await req.text();
    if (raw.length > 8192) return json({ error: "request_too_large" }, 413);
    value = JSON.parse(raw);
  } catch { return json({ error: "invalid_request" }, 400); }
  const body = parseRecoveryRequest(value);
  if (!body) return json({ error: "invalid_request" }, 400);
  const admin = createAdminClient(), secret = process.env.STRIPE_SECRET_KEY;
  if (!admin || !secret) return json({ error: "billing_unavailable" }, 503);
  const stripe = new Stripe(secret);
  try {
    return json(await executeAutoRefillRecovery(body.userIds, body.dryRun, {
      audit: (userId) => auditAutoRefillMember(admin, stripe, userId),
      importConsent: (audit) => importHistoricalRecoveryConsent(admin, audit),
      run: (userId) => runAutoRefillMember(admin, stripe, userId, { recoverPaused: true }),
    }));
  } catch { return json({ error: "recovery_outcome_unavailable", retrySafe: false }, 503); }
}
