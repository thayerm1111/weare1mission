"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Zap, CreditCard, Loader2, AlertCircle, Check } from "lucide-react";
import { leaveFor } from "@/lib/leave";

type AutoRefillView = {
  ok: boolean; enabled: boolean; status: string; hasCard: boolean;
  needsAuthorization?: boolean; needsCardSetup?: boolean; setupPending?: boolean;
  card?: { brand?: string | null; last4?: string | null } | null;
  threshold: number; refillCredits: number; refillPriceCents: number;
  manualCredits: number; manualPriceCents: number;
  options?: { credits: number; priceCents: number }[];
};
const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`;

export function AutoRefillCard({ managementOnly = false }: { managementOnly?: boolean } = {}) {
  const [d, setD] = useState<AutoRefillView | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [authorized, setAuthorized] = useState(false);
  const [selected, setSelected] = useState<number | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    const response = await fetch("/api/autorefill", { cache: "no-store" });
    const view = await response.json();
    if (!response.ok || !view?.ok) throw new Error("Your refill settings couldn't be loaded. Please refresh.");
    setD(view as AutoRefillView); setSelected(view.refillCredits);
    return view as AutoRefillView;
  }, []);

  useEffect(() => {
    let stopped = false;
    async function initialize() {
      try {
        const params = new URLSearchParams(window.location.search);
        const sessionId = params.get("session_id");
        if (!managementOnly && params.get("autorefill") === "setup" && sessionId) {
          const response = await fetch("/api/autorefill", { method: "POST", headers: { "content-type": "application/json" },
            body: JSON.stringify({ action: "confirm_setup", sessionId }) });
          const result = await response.json();
          if (!stopped) {
            if (response.ok && result.active) setMessage("Your card is authorized and auto-refill is on.");
            else setError(result.detail || "Card setup isn't active. Please review your settings below.");
          }
          params.delete("session_id"); params.delete("autorefill");
          const rest = params.toString();
          window.history.replaceState({}, "", `${window.location.pathname}${rest ? `?${rest}` : ""}#autorefill`);
        }
        if (!stopped) await load();
      } catch (e) { if (!stopped) setError(e instanceof Error ? e.message : "Please refresh to load your refill settings."); }
    }
    void initialize();
    return () => { stopped = true; };
  }, [load, managementOnly]);

  async function post(action: string, extra: Record<string, unknown> = {}, current = d) {
    const approved = d?.options?.find(o => o.credits === selected);
    const response = await fetch("/api/autorefill", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ action, ...extra, authorizedTerms: d ? {
        credits: approved?.credits ?? d.refillCredits, priceCents: approved?.priceCents ?? d.refillPriceCents,
        threshold: d.threshold,
      } : undefined, expectedTerms: current ? {
        credits: current.refillCredits, priceCents: current.refillPriceCents, threshold: current.threshold,
      } : undefined }),
    });
    const result = await response.json();
    if (!response.ok || !result.ok) throw new Error(result.detail || "We couldn't save that change. Please refresh and try again.");
    return result;
  }

  async function act(action: "setup" | "manual" | "off" | "on" | "remove" | "plan") {
    if (busyRef.current || !d) return;
    if (["setup", "on", "plan"].includes(action) && !authorized) {
      setError("Please check the authorization box to confirm the amount and when auto-refill charges."); return;
    }
    busyRef.current = true; setBusy(true); setError(""); setMessage("");
    try {
      let current = d;
      if (["setup", "on", "plan"].includes(action) && selected !== d.refillCredits) {
        await post("plan", { credits: selected, consent: true });
        current = await load();
      }
      if (action === "setup" || (action === "on" && (!current.hasCard || current.needsCardSetup))) {
        const result = await post("setup", { consent: true }, current);
        if (typeof result.url !== "string") throw new Error("Secure card setup isn't available. Please try again.");
        leaveFor(result.url); return;
      }
      if (action === "manual") {
        const result = await post("manual");
        if (typeof result.url !== "string") throw new Error("Checkout isn't available. Please try again.");
        leaveFor(result.url); return;
      }
      if (action === "on") await post("toggle", { enabled: true, consent: true }, current);
      if (action === "off") await post("toggle", { enabled: false });
      if (action === "remove") await post("removecard");
      await load(); setAuthorized(false);
      setMessage(action === "off" ? "Auto-refill is off." : action === "remove" ? "Card removed from auto-refill." : action === "plan" ? "Refill amount saved." : "Auto-refill is on.");
    } catch (e) { setError(e instanceof Error ? e.message : "We couldn't save that change. Please try again."); }
    finally { busyRef.current = false; setBusy(false); }
  }

  useEffect(() => {
    if (d && !managementOnly && (location.hash === "#autorefill" || new URLSearchParams(location.search).has("autorefill"))) {
      document.getElementById("autorefill")?.scrollIntoView();
    }
  }, [!!d, managementOnly]);

  if (!d) return error ? <section className="rounded-2xl border border-red-200 p-6 text-sm text-red-700" role="alert">{error}</section> : null;
  const option = d.options?.find(o => o.credits === selected);
  const credits = option?.credits ?? d.refillCredits;
  const cents = option?.priceCents ?? d.refillPriceCents;
  const needsSetup = !!d.needsCardSetup || d.status === "paused" || !!d.setupPending;
  const active = d.enabled && !needsSetup && d.status === "active";
  const planChanged = credits !== d.refillCredits;

  if (managementOnly) {
    if (!d.enabled && !d.hasCard && !d.setupPending && !message && !error) return null;
    return <section id="autorefill" className="mx-auto mt-6 max-w-2xl rounded-2xl border border-[#E4DCCB] bg-cream p-6 shadow-card">
      <h2 className="text-base font-bold text-navy">Manage automatic credit refills</h2>
      <p className="mt-2 text-sm leading-relaxed text-charcoal/75">Automatic refills are paused while your membership is inactive. You can turn them off or remove your saved refill card here.</p>
      {error && <p role="alert" className="mt-3 text-sm text-red-700">{error}</p>}
      {message && <p role="status" className="mt-3 text-sm text-emerald-700">{message}</p>}
      <div className="mt-4 flex flex-wrap gap-2">
        {(d.enabled || d.setupPending) && <button type="button" onClick={() => void act("off")} disabled={busy}
          className="rounded-xl border border-[#E4DCCB] px-4 py-3 text-sm font-semibold text-navy disabled:opacity-50">{d.setupPending && !d.enabled ? "Cancel pending card setup" : "Turn off auto-refill"}</button>}
        {d.hasCard && <button type="button" onClick={() => void act("remove")} disabled={busy}
          className="rounded-xl border border-[#E4DCCB] px-4 py-3 text-sm font-semibold text-navy disabled:opacity-50">Remove card from auto-refill</button>}
      </div>
    </section>;
  }

  return (
    <section id="autorefill" className="scroll-mt-24 rounded-2xl border border-[#E4DCCB] bg-cream p-6 shadow-card">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-base font-bold text-navy"><Zap className="h-4 w-4 text-emerald-600" aria-hidden="true" /> Auto-refill credits</h2>
          <p className="mt-1 text-sm text-charcoal/65">Keep credits available for the tools you use.</p>
        </div>
        <span className={`rounded-full px-3 py-1 text-sm font-semibold ${active ? "bg-emerald-100 text-emerald-800" : "bg-charcoal/10 text-charcoal/70"}`}>
          {needsSetup && d.enabled ? "Card setup needed" : active ? "On" : "Off"}
        </span>
      </div>

      {needsSetup && (
        <div className="mt-4 flex gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm leading-relaxed text-amber-900">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <p>Automatic refills are paused. Choose an amount, check the authorization box and complete card setup with Stripe. Buying credits once leaves automatic refills off.</p>
        </div>
      )}
      {error && <p role="alert" className="mt-3 rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}
      {message && <p role="status" className="mt-3 flex items-center gap-2 text-sm text-emerald-700"><Check className="h-4 w-4" aria-hidden="true" />{message}</p>}

      <p className="mt-4 text-sm leading-relaxed text-charcoal/75">
        Your current setting is <b className="text-navy">{dollars(d.refillPriceCents)} for {d.refillCredits} credits</b> when your balance falls below <b className="text-navy">{d.threshold} credits</b>.
        {active ? " Charges repeat as you use credits until you turn auto-refill off." : " Automatic charges start only after your card and authorization are confirmed."}
      </p>

      {!!d.options?.length && (
        <fieldset className="mt-4" disabled={busy}>
          <legend className="text-sm font-semibold text-charcoal/70">Choose your refill amount</legend>
          <div className="mt-2 grid grid-cols-2 gap-2">
            {d.options.map(o => <button key={o.credits} type="button" aria-pressed={credits === o.credits}
              onClick={() => { setSelected(o.credits); setAuthorized(false); setMessage(""); }}
              className={`rounded-xl border px-3 py-3 text-sm font-bold disabled:opacity-60 ${credits === o.credits ? "border-emerald-500 bg-emerald-500/10 text-navy ring-1 ring-emerald-500" : "border-[#E4DCCB] bg-offwhite/60 text-charcoal/70"}`}>
              {o.credits} credits<span className="mt-1 block text-sm font-normal">{dollars(o.priceCents)} per refill</span>
            </button>)}
          </div>
        </fieldset>
      )}

      <label className="mt-4 flex cursor-pointer items-start gap-3 rounded-xl border border-[#E4DCCB] bg-offwhite/50 px-4 py-3 text-sm leading-relaxed text-charcoal/80">
        <input type="checkbox" checked={authorized} onChange={e => setAuthorized(e.target.checked)} disabled={busy}
          className="mt-1 h-4 w-4 shrink-0 accent-emerald-600" />
        <span>I authorize One Mission to charge <b>{dollars(cents)} for {credits} credits</b> whenever my balance is below <b>{d.threshold} credits</b>. Charges repeat as I use credits until I turn auto-refill off. If my balance is already below the threshold, the first refill can be charged after setup.</span>
      </label>

      {d.hasCard && <div className="mt-4 flex flex-wrap items-center gap-2 text-sm font-semibold text-navy">
        <CreditCard className="h-4 w-4 text-charcoal/50" aria-hidden="true" />
        {d.card?.brand?.toUpperCase() || "Card"} ···· {d.card?.last4 ?? "••••"}
        <button type="button" onClick={() => void act("remove")} disabled={busy} className="ml-auto px-2 py-1 text-sm font-normal text-charcoal/65 underline underline-offset-4 disabled:opacity-50">Remove from auto-refill</button>
      </div>}

      <div className="mt-4 flex flex-wrap gap-2">
        <button type="button" onClick={() => void act(active && !needsSetup ? "setup" : "on")} disabled={busy || !authorized}
          className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-emerald-500 to-emerald-700 px-4 py-3 text-sm font-bold text-white disabled:opacity-50">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <CreditCard className="h-4 w-4" aria-hidden="true" />}
          {active && !needsSetup ? "Replace authorized card" : needsSetup || !d.hasCard ? "Authorize card & enable refill" : "Enable auto-refill"}
        </button>
        {planChanged && !needsSetup && <button type="button" onClick={() => void act("plan")} disabled={busy || !authorized}
          className="rounded-xl border border-[#E4DCCB] px-4 py-3 text-sm font-semibold text-navy disabled:opacity-50">Save refill amount</button>}
        {(d.enabled || d.setupPending) && <button type="button" onClick={() => void act("off")} disabled={busy}
          className="rounded-xl border border-[#E4DCCB] px-4 py-3 text-sm font-semibold text-navy disabled:opacity-50">{d.enabled ? "Turn off" : "Cancel pending setup"}</button>}
      </div>

      <button type="button" onClick={() => void act("manual")} disabled={busy}
        className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-xl border border-[#E4DCCB] bg-offwhite/60 px-4 py-3 text-sm font-bold text-navy disabled:opacity-50">
        Buy {d.manualCredits} credits once — {dollars(d.manualPriceCents)}
      </button>
      <p className="mt-3 text-center text-sm text-charcoal/55">Secure card setup by Stripe. Turn off future automatic refills here anytime.</p>
    </section>
  );
}
