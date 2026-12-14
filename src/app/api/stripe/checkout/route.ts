import { type NextRequest } from "next/server";
import Stripe from "stripe";
import { createAdminClient } from "@/lib/supabase/admin";
import { fulfillCreditPack } from "@/lib/fulfillCreditPack";
import { createClient } from "@/lib/supabase/server";
import { packById } from "@/lib/creditConfig";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Create a Stripe Checkout Session for a credit pack. Uses inline price_data so
 * you don't have to pre-create products in Stripe — just set STRIPE_SECRET_KEY.
 * The member's id + the credit amount ride in metadata; the webhook reads them
 * to top up the balance after payment succeeds.
 */
export async function POST(req: NextRequest) {
  const supabase = createClient();
  if (!supabase) return json({ error: "not_configured" }, 200);
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return json({ error: "unauthorized" }, 401);

  const secret = process.env.STRIPE_SECRET_KEY;
  if (!secret) return json({ error: "stripe_not_configured", detail: "Payments aren't switched on yet." }, 200);

  let b: { packId?: string; confirmSession?: string } = {};
  try { b = await req.json(); } catch { /* empty */ }
  if (b.confirmSession !== undefined) {
    if (typeof b.confirmSession !== "string" || !/^cs_[a-zA-Z0-9_]{10,240}$/.test(b.confirmSession))
      return json({ error: "invalid_return" }, 400);
    const admin = createAdminClient();
    if (!admin) return json({ error: "billing_unavailable" }, 503);
    try {
      const session = await new Stripe(secret).checkout.sessions.retrieve(b.confirmSession);
      if (session.metadata?.user_id !== user.id || session.client_reference_id !== user.id)
        return json({ error: "invalid_return" }, 403);
      const result = await fulfillCreditPack(admin, session, null);
      return json({ result }, 200);
    } catch { return json({ error: "confirmation_unavailable" }, 503); }
  }
  const pack = packById(String(b.packId || ""));
  if (!pack) return json({ error: "bad_pack" }, 400);

  const origin = new URL(req.url).origin;
  const stripe = new Stripe(secret);

  try {
    const session = await stripe.checkout.sessions.create({
      mode: "payment",
      line_items: [{
        quantity: 1,
        price_data: {
          currency: "usd",
          unit_amount: Math.round(pack.priceUsd * 100),
          product_data: {
            name: `1 Mission — ${pack.label} pack`,
            description: `${pack.credits.toLocaleString()} OM AI credits`,
          },
        },
      }],
      // Idempotency + fulfilment data for the webhook.
      client_reference_id: user.id,
      customer_email: user.email || undefined,
      metadata: { user_id: user.id, credits: String(pack.credits), pack: pack.id },
      success_url: `${origin}/portal/credits?success=1&pack_session={CHECKOUT_SESSION_ID}`,
      cancel_url: `${origin}/portal/credits?canceled=1`,
      // This account has Stripe Managed Payments enabled by default, which rejects
      // line items without an eligible tax_code. Disable it per-request so credit
      // packs charge the exact flat price shown in the UI (no tax added on top).
      managed_payments: { enabled: false },
    } as Stripe.Checkout.SessionCreateParams);
    return json({ url: session.url }, 200);
  } catch (e) {
    const msg = e instanceof Error ? e.message : "checkout_failed";
    return json({ error: "checkout_failed", detail: msg.slice(0, 200) }, 502);
  }
}

function json(obj: unknown, status: number) {
  return new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
}
