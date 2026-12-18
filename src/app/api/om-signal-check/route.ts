import { memberAccessDenied } from "@/lib/memberAccess";
import { type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { resolveTd } from "@/lib/marketData";

import { checkPrices, checkWindow, type CheckPlan } from "@/lib/plays/entryTracking";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function POST(req: NextRequest) {
  const supabase = createClient();
  if (!supabase) return json({ error: "membership_unavailable" }, 503);
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return json({ error: "unauthorized" }, 401);
  const denied = await memberAccessDenied(supabase, user.id);
  if (denied) return denied;
  const mdKey = process.env.TWELVEDATA_API_KEY;
  if (!mdKey) return json({ status: "open", note: "marketdata not connected" }, 200);

  let plan: CheckPlan & { td: string };
  try { plan = await req.json(); } catch { return json({ error: "bad_request" }, 400); }
  const now = Date.now();
  const window = checkWindow(plan, now);
  if (!window || typeof plan.td !== "string" || !plan.td || plan.td.length > 64)
    return json({ status: "open", note: "A confirmed setup and complete price levels are required." });
  if (window.end <= window.start) return json({ status: "open", note: "Waiting for the first completed candle." });

  const { fetchTd, scale } = resolveTd(plan.td);
  const stamp = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace("T", " ");
  const params = new URLSearchParams({
    symbol: fetchTd, interval: window.step === 60_000 ? "1min" : "5min", timezone: "UTC",
    start_date: stamp(window.start), end_date: stamp(window.end), apikey: mdKey,
  });
  try {
    const res = await fetch("https://api.twelvedata.com/time_series?" + params, { cache: "no-store" });
    const data = await res.json();
    if (!res.ok || !Array.isArray(data?.values)) throw new Error("No price history");
    const bars = data.values.slice().reverse().map((c: { datetime: string; high: string; low: string }) => ({
      at: Date.parse(c.datetime.replace(" ", "T") + "Z"), high: Number(c.high) * scale, low: Number(c.low) * scale,
    }));
    return json(checkPrices(plan, bars, now));
  } catch {
    return json({ status: "open", note: "Price history is unavailable. Please try again later." });
  }
}

function json(obj: unknown, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
}
