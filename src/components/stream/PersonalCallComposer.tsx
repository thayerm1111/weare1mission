"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowDownRight, ArrowUpRight, Check, ChevronDown, Loader2, Plus, Radio } from "lucide-react";
import { validStreamLevels, type StreamIdeaDraft } from "@/lib/stream-ideas";
import "./personal-call.css";

const PAIRS = ["XAUUSD", "EURUSD", "GBPJPY", "USDJPY", "GBPUSD", "AUDUSD", "USDCAD", "USDCHF", "NZDUSD", "EURJPY", "BTCUSD", "ETHUSD", "US30", "NAS100", "SPX500"];
type Fields = {
  symbol: string; side: "buy" | "sell"; entry: string; stop: string;
  tp1: string; tp2: string; tp3: string; orderType: "market" | "limit"; note: string;
};
const emptyFields = (): Fields => ({ symbol: "XAUUSD", side: "buy", entry: "", stop: "", tp1: "", tp2: "", tp3: "", orderType: "market", note: "" });
const positivePrice = (value: string) => {
  const text = value.trim();
  const number = /^(?:\d+(?:\.\d*)?|\.\d+)$/.test(text) ? Number(text) : NaN;
  return Number.isFinite(number) && number > 0 && number < 1e15 ? number : null;
};

function readFields(fields: Fields): { draft: Omit<StreamIdeaDraft, "generatedAt">; error?: never } | { error: string; draft?: never } {
  const symbol = fields.symbol.toUpperCase().replace(/\s/g, "");
  if (!/^[A-Z0-9._/-]{2,24}$/.test(symbol)) return { error: "Choose a pair or enter a valid symbol, such as XAUUSD or EUR/USD." };
  const entry = positivePrice(fields.entry), stop = positivePrice(fields.stop), tp1 = positivePrice(fields.tp1);
  if (entry === null || stop === null || tp1 === null) return { error: "Enter a positive price for entry, stop loss, and take profit 1." };
  if (fields.tp3.trim() && !fields.tp2.trim()) return { error: "Add take profit 2 before take profit 3, or leave both optional targets blank." };
  const targets = [{ label: "TP1", price: tp1 }];
  for (const [value, label] of [[fields.tp2, "TP2"], [fields.tp3, "TP3"]] as const) {
    if (!value.trim()) continue;
    const price = positivePrice(value);
    if (price === null) return { error: `${label} must be a positive price, or leave it blank.` };
    targets.push({ label, price });
  }
  if (!validStreamLevels(fields.side, entry, stop, targets)) {
    return { error: fields.side === "buy"
      ? "For a buy call, stop loss must be below entry, and each take profit must be higher than the previous level."
      : "For a sell call, stop loss must be above entry, and each take profit must be lower than the previous level." };
  }
  return { draft: { symbol, side: fields.side, entry, stop, targets, orderType: fields.orderType,
    headline: fields.note.trim() || `Personal ${fields.side} call for ${symbol}`,
    entryCondition: fields.orderType === "limit" ? "Wait for price to reach the shared entry level." : null } };
}

/** The host prepares a call here; only submitting the form publishes it. */
export function PersonalCallComposer({ live }: { live: boolean }) {
  const [open, setOpen] = useState(false);
  const [fields, setFields] = useState<Fields>(emptyFields);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const mounted = useRef(true);
  const pending = useRef(false);
  const request = useRef<AbortController | null>(null);
  const submission = useRef<{ fingerprint: string; sourceId: string; draft: StreamIdeaDraft } | null>(null);
  const preview = readFields(fields).draft;

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; request.current?.abort(); };
  }, []);

  const update = <K extends keyof Fields>(name: K, value: Fields[K]) => {
    if (pending.current || sent) return;
    setFields(previous => ({ ...previous, [name]: value }));
    setError("");
    setNotice("");
  };
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending.current || sent) return;
    if (!live) { setError("Go live before sending your personal call. Your draft is ready to keep editing."); return; }
    const result = readFields(fields);
    if (!result.draft) { setError(result.error); return; }
    const fingerprint = JSON.stringify(result.draft);
    if (!submission.current || submission.current.fingerprint !== fingerprint) {
      submission.current = { fingerprint, sourceId: crypto.randomUUID(), draft: { ...result.draft, generatedAt: new Date().toISOString() } };
    }
    const payload = submission.current;
    pending.current = true; setBusy(true); setError(""); setNotice("");
    const controller = new AbortController(); request.current = controller;
    const timeout = setTimeout(() => controller.abort(), 15_000);
    try {
      const response = await fetch("/api/stream/ideas", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ source: "manual", sourceId: payload.sourceId, draft: payload.draft }), signal: controller.signal,
      });
      const data = await response.json().catch(() => null);
      if (!mounted.current) return;
      if (!response.ok || data?.sent !== true || typeof data?.idea?.id !== "string") {
        setError(typeof data?.error === "string" ? data.error.slice(0, 300) : "Your call could not be confirmed. Check the stream before trying again.");
        return;
      }
      setSent(true);
    } catch {
      if (mounted.current) setError("Could not confirm whether this call was sent. Check the stream, then retry the same call if needed.");
    } finally {
      clearTimeout(timeout); pending.current = false;
      if (mounted.current) setBusy(false);
    }
  };
  const another = () => {
    if (pending.current) return;
    submission.current = null; setSent(false); setError(""); setNotice("");
    setFields(previous => ({ ...emptyFields(), symbol: previous.symbol, side: previous.side }));
  };
  const startFresh = () => {
    if (pending.current) return;
    submission.current = null; setError("");
    setNotice("New call prepared with your current levels. Review them, then send when ready.");
  };

  return <section className="personal-call" aria-labelledby="personal-call-title">
    <div className="personal-call-heading">
      <div><span className="personal-call-eyebrow">HOST CONTROLS</span><h2 id="personal-call-title">Your personal call</h2></div>
      <button type="button" className="personal-call-toggle" aria-expanded={open} aria-controls="personal-call-form"
        disabled={busy} onClick={() => setOpen(value => !value)}>
        {open ? <ChevronDown size={16} aria-hidden="true" /> : <Plus size={16} aria-hidden="true" />}{open ? "Close form" : "Create personal call"}
      </button>
    </div>
    {!open && <p className="personal-call-description">Choose the pair and levels, then share with everyone watching.</p>}
    {open && <form id="personal-call-form" className="personal-call-form" onSubmit={event => void submit(event)} noValidate>
      <fieldset disabled={busy || sent}>
        <legend className="personal-call-sr-only">Personal trade call details</legend>
        <div className="personal-call-top-fields">
          <label htmlFor="personal-call-pair">Pair
            <input id="personal-call-pair" name="symbol" list="personal-call-pairs" value={fields.symbol}
              onChange={event => update("symbol", event.target.value.toUpperCase())} maxLength={24} autoComplete="off" autoCapitalize="characters" spellCheck={false}
              placeholder="XAUUSD" required />
            <datalist id="personal-call-pairs">{PAIRS.map(pair => <option key={pair} value={pair} />)}</datalist>
          </label>
          <div className="personal-call-side-field"><span id="personal-call-side-label">Direction</span>
            <div className="personal-call-side" role="group" aria-labelledby="personal-call-side-label">
              <button type="button" data-side="buy" aria-pressed={fields.side === "buy"} onClick={() => update("side", "buy")}><ArrowUpRight size={16} aria-hidden="true" />Buy</button>
              <button type="button" data-side="sell" aria-pressed={fields.side === "sell"} onClick={() => update("side", "sell")}><ArrowDownRight size={16} aria-hidden="true" />Sell</button>
            </div>
          </div>
          <label htmlFor="personal-call-type">Entry type<select id="personal-call-type" name="orderType" value={fields.orderType}
            onChange={event => update("orderType", event.target.value === "limit" ? "limit" : "market")}><option value="market">Market idea</option><option value="limit">Limit entry</option></select></label>
        </div>
        <div className="personal-call-level-fields">
          <label htmlFor="personal-call-entry">Entry price<input id="personal-call-entry" name="entry" type="text" inputMode="decimal" autoComplete="off" value={fields.entry} onChange={event => update("entry", event.target.value)} placeholder="0.00" maxLength={24} required /></label>
          <label htmlFor="personal-call-stop" data-tone="stop">Stop loss<input id="personal-call-stop" name="stop" type="text" inputMode="decimal" autoComplete="off" value={fields.stop} onChange={event => update("stop", event.target.value)} placeholder="0.00" maxLength={24} required /></label>
          <label htmlFor="personal-call-tp1" data-tone="target">Take profit 1<input id="personal-call-tp1" name="tp1" type="text" inputMode="decimal" autoComplete="off" value={fields.tp1} onChange={event => update("tp1", event.target.value)} placeholder="0.00" maxLength={24} required /></label>
          <label htmlFor="personal-call-tp2" data-tone="target">Take profit 2 <span>optional</span><input id="personal-call-tp2" name="tp2" type="text" inputMode="decimal" autoComplete="off" value={fields.tp2} onChange={event => update("tp2", event.target.value)} placeholder="Optional" maxLength={24} /></label>
          <label htmlFor="personal-call-tp3" data-tone="target">Take profit 3 <span>optional</span><input id="personal-call-tp3" name="tp3" type="text" inputMode="decimal" autoComplete="off" value={fields.tp3} onChange={event => update("tp3", event.target.value)} placeholder="Optional" maxLength={24} /></label>
        </div>
        <label htmlFor="personal-call-note" className="personal-call-note-label">Note <span>optional</span><textarea id="personal-call-note" name="note" rows={2} maxLength={200} value={fields.note} onChange={event => update("note", event.target.value)} placeholder="Add a short explanation for your viewers…" /></label>
      </fieldset>
      {preview && <div className="personal-call-preview" aria-label="Personal call preview" data-side={preview.side}>
        <div><span>PREVIEW</span><strong>{preview.side.toUpperCase()} {preview.symbol}</strong><small>{preview.orderType === "limit" ? "Limit entry" : "Market idea"}</small></div>
        <dl><div><dt>Entry</dt><dd>{preview.entry}</dd></div><div data-tone="stop"><dt>Stop loss</dt><dd>{preview.stop}</dd></div>
          {preview.targets.map(target => <div key={target.label} data-tone="target"><dt>{target.label}</dt><dd>{target.price}</dd></div>)}</dl>
      </div>}
      {error && <div className="personal-call-recovery"><p className="personal-call-error" role="alert">{error}</p>
        {submission.current && <><p>Check the live stream before starting a new call. Your previous send may already be visible.</p>
          <button type="button" className="personal-call-another" onClick={startFresh} disabled={busy}>Start a new call</button></>}
      </div>}
      {notice && <p className="personal-call-notice" role="status">{notice}</p>}
      {sent ? <div className="personal-call-success"><p role="status"><Check size={17} aria-hidden="true" /><span>Personal call sent to live. Everyone watching can see and copy your levels.</span></p><button type="button" className="personal-call-another" onClick={another}><Plus size={15} aria-hidden="true" />Create another call</button></div>
        : <div className="personal-call-submit-row"><p>{live ? "Viewers can copy your entry, stop loss, and targets." : "You can prepare your call now. Go live to send it."}</p>
          <button type="submit" className="personal-call-submit" disabled={busy || !live} aria-busy={busy}>{busy ? <Loader2 size={16} className="personal-call-spinner" aria-hidden="true" /> : <Radio size={16} aria-hidden="true" />}{busy ? "Sending…" : "Send personal call to live"}</button></div>}
    </form>}
  </section>;
}
