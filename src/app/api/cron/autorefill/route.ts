import { type NextRequest } from "next/server";
import Stripe from "stripe";
import { createAdminClient } from "@/lib/supabase/admin";
import { runAutoRefillSweep } from "@/lib/autorefill/billing";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const json = (o: unknown, s = 200) => new Response(JSON.stringify(o), {
  status: s, headers: { "content-type": "application/json", "cache-control": "no-store" },
});

function authorized(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  return new URL(req.url).searchParams.get("key") === secret || req.headers.get("authorization") === `Bearer ${secret}`;
}

/** Cron and deliberate recovery use the same persisted claims and payment-keyed fulfillment. */
async function run(): Promise<Response> {
  const admin = createAdminClient();
  const secret = process.env.STRIPE_SECRET_KEY;
  if (!admin || !secret) return json({ ok: false, reason: "not_configured" }, 503);
  try {
    // Leave time for the member already in progress. A terminated worker is resumed using the
    // original attempt and idempotency key; a scheduler retry cannot start a second charge.
    const sweep = await runAutoRefillSweep(admin, new Stripe(secret), { maxMembers: 40, budgetMs: 30_000 });
    const { considered, charged, paidUncredited, requiresSetup, requiresAction, retryable, reconciliationRequired, remaining } = sweep;
    console.info("autorefill_sweep", { considered, charged, paidUncredited, requiresSetup, requiresAction, retryable, reconciliationRequired, remaining });
    return json(sweep);
  } catch {
    console.error("autorefill_sweep_failed");
    return json({ ok: false, reason: "billing_unavailable" }, 503);
  }
}

export async function GET(req: NextRequest) { if (!authorized(req)) return json({ error: "unauthorized" }, 401); return run(); }
export async function POST(req: NextRequest) { if (!authorized(req)) return json({ error: "unauthorized" }, 401); return run(); }
