"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowDownLeft, ArrowUpRight, Check, ChevronRight, Copy, Link2, Loader2, Radio, ShieldCheck, X } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { streamClientId, streamSessionId } from "@/lib/stream-viewers";
import { STREAM_IDEA_LABELS, streamIdeaIsAvailable, streamIdeaText, type StreamTradeIdea } from "@/lib/stream-ideas";
import type { StreamExecutionAccount, StreamExecutionResult, StreamTradePreview } from "@/lib/stream-execution-types";
import { pairName, priceFor } from "@/lib/flow/display";
import "./stream-ideas.css";

const time = (value: string) => new Date(value).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
const money = (value: number, currency: string) => new Intl.NumberFormat("en-US", { style: "currency", currency }).format(value);
const errorMessage = (body: { error?: unknown; message?: unknown } | null, fallback: string) =>
  typeof body?.message === "string" ? body.message : typeof body?.error === "string" ? body.error : fallback;

/** Every viewer, including the host, receives the same saved publication. */
export function StreamLiveIdeas({ playbackUrl, live, host }: { playbackUrl?: string; live: boolean; host: boolean }) {
  const sessionId = playbackUrl ? streamSessionId(playbackUrl) : null;
  const [idea, setIdea] = useState<StreamTradeIdea | null>(null);
  const [open, setOpen] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [latestId, setLatestId] = useState<string | null>(null);
  const [executionState, setExecutionState] = useState<"idle" | "pending" | "result">("idle");
  const [now, setNow] = useState(Date.now());
  const [withdrawError, setWithdrawError] = useState("");
  const [withdrawing, setWithdrawing] = useState(false);
  const current = useRef<string | null>(null);
  const dismissed = useRef(new Set<string>());
  const dialog = useRef<HTMLDialogElement>(null);
  const refreshRef = useRef<() => void>(() => {});
  const mounted = useRef(true);
  const held = useRef(false);
  const displayed = useRef(idea); displayed.current = idea;
  const withdrawPending = useRef(false);
  const queued = useRef<StreamTradeIdea | null>(null);
  const executionChanged = useCallback((state: "pending" | "result") => {
    held.current = true; setExecutionState(state);
  }, []);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  useEffect(() => {
    setConfirmed(false); setLatestId(null); queued.current = null;
    if (!live || !sessionId) { if (!held.current) { setOpen(false); setIdea(null); } return; }
    let stopped = false, busy = false, requested = false;
    let poll = 0;
    const controller = new AbortController();
    async function refresh() {
      if (stopped) return;
      if (busy) { requested = true; return; }
      busy = true;
      window.clearTimeout(poll);
      const request = new AbortController();
      const abort = () => request.abort();
      controller.signal.addEventListener("abort", abort, { once: true });
      const deadline = window.setTimeout(abort, 8000);
      try {
        const response = await fetch("/api/stream/ideas", { cache: "no-store", signal: request.signal });
        const data = await response.json();
        if (stopped) return;
        if (!response.ok) throw new Error();
        const sameSession = data.live === true && data.sessionId === sessionId;
        setConfirmed(sameSession); setNow(Date.now());
        const next = data.idea?.sessionId === sessionId ? data.idea as StreamTradeIdea : null;
        setLatestId(next?.id ?? null);
        // A later alert must never erase an order being confirmed or its unread result.
        // The displayed idea remains non-executable once the server has moved on.
        if (held.current && next?.id !== displayed.current?.id) { queued.current = next; return; }
        if (!next) { setIdea(null); setOpen(false); return; }
        setIdea(next);
        if (current.current !== next.id) {
          const mayOpen = sameSession && streamIdeaIsAvailable(next, sessionId);
          if (mayOpen) current.current = next.id;
          let hidden = dismissed.current.has(next.id);
          try { hidden ||= sessionStorage.getItem(`om-live-idea:${next.id}`) === "dismissed"; } catch { /* In-memory dismissal still works. */ }
          setOpen(!hidden && mayOpen);
        }
      } catch { if (!stopped) setConfirmed(false); }
      finally {
        busy = false;
        window.clearTimeout(deadline);
        controller.signal.removeEventListener("abort", abort);
        if (!stopped) {
          if (requested) { requested = false; void refresh(); }
          else poll = window.setTimeout(() => void refresh(), document.hidden ? 30000 : 12000);
        }
      }
    }
    refreshRef.current = () => void refresh();
    const visible = () => { if (!document.hidden) void refresh(); };
    document.addEventListener("visibilitychange", visible);
    const client = createClient();
    const channel = client?.channel(`stream-ideas:${sessionId}:${streamClientId()}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "stream_trade_ideas", filter: `session_id=eq.${sessionId}` }, () => void refresh())
      .subscribe(status => { if (status === "SUBSCRIBED") void refresh(); });
    void refresh();
    return () => {
      stopped = true; controller.abort(); window.clearTimeout(poll);
      document.removeEventListener("visibilitychange", visible);
      refreshRef.current = () => {};
      if (client && channel) void client.removeChannel(channel);
    };
  }, [live, sessionId]);

  useEffect(() => {
    if (!idea) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [idea?.id]);

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (typeof element.showModal !== "function") {
      element.toggleAttribute("open", open);
      return;
    }
    if (open && !element.open) element.showModal();
    else if (!open && element.open) element.close();
  }, [open, idea?.id]);

  const close = () => {
    if (executionState === "pending") return;
    setOpen(false);
    if (idea) {
      dismissed.current.add(idea.id);
      try { sessionStorage.setItem(`om-live-idea:${idea.id}`, "dismissed"); } catch { /* Optional session preference. */ }
    }
    if (held.current) {
      held.current = false; setExecutionState("idle");
      // Acknowledge the old result before presenting any newer trade card.
      if (!live || !sessionId || idea?.sessionId !== sessionId) setIdea(null);
      if (queued.current) { current.current = idea?.id ?? null; queued.current = null; }
      refreshRef.current();
    }
  };
  const available = Boolean(idea && idea.id === latestId && live && confirmed && streamIdeaIsAvailable(idea, sessionId, now));
  const withdraw = async () => {
    if (!host || !idea || withdrawPending.current) return;
    const withdrawingId = idea.id;
    withdrawPending.current = true;
    setWithdrawing(true); setWithdrawError("");
    try {
      const response = await fetch("/api/stream/ideas", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "withdraw", id: idea.id }), signal: AbortSignal.timeout(10000),
      });
      const data = await response.json();
      if (!mounted.current) return;
      if (!response.ok) throw new Error(errorMessage(data, "Could not withdraw the idea."));
      setIdea(previous => previous?.id === idea.id ? { ...previous, revokedAt: new Date().toISOString() } : previous);
      refreshRef.current();
    } catch (error) { if (mounted.current && displayed.current?.id === withdrawingId) setWithdrawError(error instanceof Error ? error.message : "Could not withdraw the idea."); }
    finally { withdrawPending.current = false; if (mounted.current) setWithdrawing(false); }
  };

  if (!idea || ((idea.sessionId !== sessionId || !live) && executionState === "idle")) return null;
  const status = idea.revokedAt ? "Withdrawn by host" : Date.parse(idea.expiresAt) <= now ? "Idea expired"
    : !live || idea.sessionId !== sessionId ? "Session ended" : latestId && latestId !== idea.id ? "A newer idea was shared" : !confirmed ? "Checking live session" : "Shared live";
  return <div className="stream-live-idea">
    <button type="button" className="stream-idea-reopen" onClick={() => setOpen(true)}>
      <Radio size={16} aria-hidden="true" /><span>{available ? "Live trade idea" : "Last shared idea"}</span>
      <strong>{pairName(idea.symbol)} · {idea.side.toUpperCase()}</strong><ChevronRight size={16} aria-hidden="true" />
    </button>
    <dialog ref={dialog} className="stream-idea-dialog" aria-labelledby="stream-idea-title"
      onCancel={event => { event.preventDefault(); close(); }} onClose={() => { if (executionState !== "pending") setOpen(false); }}>
      <div className="stream-idea-card" data-side={idea.side}>
        <header className="stream-idea-header">
          <span><Radio size={15} aria-hidden="true" />ONE MISSION LIVE</span>
          <button type="button" className="stream-idea-close" aria-label="Dismiss live trade idea" disabled={executionState === "pending"} onClick={close} autoFocus><X size={19} /></button>
        </header>
        <div className="stream-idea-intro">
          <div className="stream-idea-source">{STREAM_IDEA_LABELS[idea.source]} <span>· {status} at {time(idea.publishedAt)}</span></div>
          <div className="stream-idea-direction">
            <div><span className="stream-idea-side">{idea.side === "buy" ? <ArrowUpRight size={20} /> : <ArrowDownLeft size={20} />}{idea.side.toUpperCase()}</span><h2 id="stream-idea-title">{pairName(idea.symbol)}</h2></div>
            <span className="stream-idea-order">{idea.orderType === "limit" ? "LIMIT ENTRY" : "MARKET IDEA"}</span>
          </div>
          <p>{idea.headline}</p>
        </div>
        <div className="stream-idea-levels" aria-label="Shared trade prices">
          <CopyLevel symbol={idea.symbol} label={idea.orderType === "limit" ? "Limit entry" : "Reference entry"} value={idea.entry} tone="entry" />
          <CopyLevel symbol={idea.symbol} label="Stop loss" value={idea.stop} tone="stop" />
          {idea.targets.map(target => <CopyLevel key={target.label} symbol={idea.symbol} label={target.label} value={target.price} tone="target" />)}
        </div>
        <div className="stream-idea-copy-row"><span>Tap any price to copy</span><CopyIdea idea={idea} /></div>
        {idea.entryCondition && <p className="stream-idea-condition">{idea.entryCondition}</p>}
        {!available && <p className="stream-idea-status" role="status">{status}. These are the saved reference levels; execution is unavailable.</p>}
        {available && !idea.executionAllowed && <p className="stream-idea-status">{idea.source === "manual" ? "Personal call." : "Shared reference call."} Copy the prices and review the entry conditions. Direct execution is unavailable for this card.</p>}
        <StreamIdeaTicket key={idea.id} idea={idea} available={available && idea.executionAllowed} onExecutionState={executionChanged} />
        {executionState === "pending" && <p className="stream-idea-ticket-note" role="status">Keep this ticket open while your order is confirmed.</p>}
        {executionState === "result" && latestId && latestId !== idea.id && <p className="stream-idea-ticket-note">A new idea is waiting. Dismiss this result to view the latest card.</p>}
        <footer className="stream-idea-footer"><ShieldCheck size={14} aria-hidden="true" /><span>Your account, your choice. Orders are placed only after you confirm.</span></footer>
        {host && <div className="stream-idea-host-controls">
          <button type="button" disabled={withdrawing || Boolean(idea.revokedAt)} onClick={() => void withdraw()}>{withdrawing ? "Withdrawing…" : idea.revokedAt ? "Withdrawn from live" : "Withdraw from live"}</button>
          <span>Stops new orders from this card. Existing orders remain on your trading account.</span>
          {withdrawError && <p role="alert">{withdrawError}</p>}
        </div>}
      </div>
    </dialog>
  </div>;
}

function CopyLevel({ symbol, label, value, tone }: { symbol: string; label: string; value: number; tone: string }) {
  const [copied, setCopied] = useState(false), [failed, setFailed] = useState(false);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = async () => {
    try { await navigator.clipboard.writeText(String(value)); setCopied(true); setFailed(false); window.clearTimeout(timer.current); timer.current = window.setTimeout(() => setCopied(false), 1800); }
    catch { setFailed(true); }
  };
  return <button type="button" className={`stream-idea-level stream-idea-level--${tone}`} onClick={() => void copy()} aria-label={`Copy ${label}: ${value}`}>
    <span>{label}</span><strong>{String(value)}</strong>{copied ? <Check size={15} /> : <Copy size={14} />}
    {(copied || failed) && <small role="status">{copied ? "Copied" : "Select the price to copy"}</small>}
  </button>;
}

function CopyIdea({ idea }: { idea: StreamTradeIdea }) {
  const [state, setState] = useState("");
  return <button type="button" onClick={() => { void navigator.clipboard.writeText(streamIdeaText(idea)).then(() => setState("Copied"), () => setState("Copy a price above")); }}>
    {state === "Copied" ? <Check size={14} /> : <Copy size={14} />}{state || "Copy all levels"}
  </button>;
}

function StreamIdeaTicket({ idea, available, onExecutionState }: {
  idea: StreamTradeIdea; available: boolean; onExecutionState: (state: "pending" | "result") => void;
}) {
  const [stage, setStage] = useState<"closed" | "accounts" | "preview" | "result">("closed");
  const [accounts, setAccounts] = useState<StreamExecutionAccount[]>([]);
  const [accountKey, setAccountKey] = useState("");
  const [risk, setRisk] = useState("0.5");
  const [target, setTarget] = useState(0);
  const [preview, setPreview] = useState<StreamTradePreview | null>(null);
  const [result, setResult] = useState<StreamExecutionResult | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [needsSignIn, setNeedsSignIn] = useState(false), [hasLoadedAccounts, setHasLoadedAccounts] = useState(false);
  const [now, setNow] = useState(Date.now());
  const inflight = useRef(false), mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    if (!preview) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [preview]);
  const account = accounts.find(a => a.key === accountKey);
  const url = `/api/stream/ideas/${idea.id}/execute`;
  const request = async (body?: object) => {
    const response = await fetch(url, body ? {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(55000),
    } : { cache: "no-store", signal: AbortSignal.timeout(15000) });
    const data = await response.json().catch(() => null);
    if (response.status === 401 && mounted.current) setNeedsSignIn(true);
    if (!response.ok) throw new Error(errorMessage(data, "This trade could not be reviewed. Try again shortly."));
    return data;
  };
  const begin = async () => {
    if (inflight.current || !available) return;
    inflight.current = true; setBusy(true); setError(""); setNeedsSignIn(false); setStage("accounts");
    try {
      const data = await request();
      if (!mounted.current) return;
      const list = Array.isArray(data?.accounts) ? data.accounts as StreamExecutionAccount[] : [];
      setAccounts(list); setHasLoadedAccounts(true);
      if (list[0]) { setAccountKey(list[0].key); setRisk(String(list[0].riskPct)); }
    } catch (reason) { if (mounted.current) setError(reason instanceof Error ? reason.message : "Could not load your accounts."); }
    finally { inflight.current = false; if (mounted.current) setBusy(false); }
  };
  const review = async () => {
    if (inflight.current || !available || !account || !Number.isFinite(Number(risk)) || Number(risk) < 0.1 || Number(risk) > 5) return;
    inflight.current = true; setBusy(true); setError("");
    try {
      const data = await request({ action: "preview", accountKey, targetIndex: target, riskPct: Number(risk) });
      if (!mounted.current) return;
      const candidate = data?.preview;
      if (typeof candidate?.token !== "string" || !candidate.token || !Number.isFinite(Date.parse(candidate.expiresAt))
        || !candidate.account || !["live", "demo"].includes(candidate.account.environment)
        || typeof candidate.account.currency !== "string" || !/^[A-Z]{3}$/.test(candidate.account.currency)
        || !["buy", "sell"].includes(candidate.side) || !["market", "limit"].includes(candidate.orderType)
        || ![candidate.entry, candidate.stop, candidate.target, candidate.lots, candidate.livePrice, candidate.estimatedLoss, candidate.actualRiskPct].every(value => typeof value === "number" && Number.isFinite(value) && value >= 0)) {
        throw new Error("Your order preview could not be confirmed. Please try Preview order again.");
      }
      setPreview(data.preview); setNow(Date.now()); setStage("preview");
    } catch (reason) { if (mounted.current) setError(reason instanceof Error ? reason.message : "Could not preview this trade."); }
    finally { inflight.current = false; if (mounted.current) setBusy(false); }
  };
  const execute = async () => {
    if (inflight.current || !available || !preview || Date.parse(preview.expiresAt) <= Date.now()) return;
    inflight.current = true; setBusy(true); setError(""); onExecutionState("pending");
    try {
      const data = await request({ action: "execute", previewToken: preview.token, confirm: true });
      if (!mounted.current) return;
      setResult(data as StreamExecutionResult); setStage("result"); onExecutionState("result");
    } catch (reason) {
      if (mounted.current) { setError(reason instanceof Error ? reason.message : "Order confirmation was interrupted. Check FLOW before trying again."); setStage("result"); onExecutionState("result"); }
    } finally { inflight.current = false; if (mounted.current) setBusy(false); }
  };
  const previewExpired = Boolean(preview && Date.parse(preview.expiresAt) <= now);
  return <section className="stream-idea-ticket" aria-label="Review this trade on your account">
    {stage === "closed" && <button type="button" className="stream-idea-primary" disabled={!available} onClick={() => void begin()}><Link2 size={17} />Review & execute<ChevronRight size={17} /></button>}
    {stage === "accounts" && <>
      <h3>Your trade ticket</h3>
      {busy && !hasLoadedAccounts && <p className="stream-idea-loading"><Loader2 size={16} />Loading your connected accounts…</p>}
      {accounts.length > 0 && <>
        <label>Account<select value={accountKey} disabled={busy} onChange={event => {
          setAccountKey(event.target.value); const chosen = accounts.find(a => a.key === event.target.value); if (chosen) setRisk(String(chosen.riskPct));
        }}>{accounts.map(a => <option key={a.key} value={a.key}>{a.name} · {a.masked} · {a.environment.toUpperCase()}</option>)}</select></label>
        <div className="stream-idea-ticket-fields"><label>Risk %<input type="number" min="0.1" max="5" step="0.1" value={risk} disabled={busy || Boolean(account?.ownRisk)} onChange={event => setRisk(event.target.value)} /></label>
          <label>Take profit<select value={target} disabled={busy} onChange={event => setTarget(Number(event.target.value))}>{idea.targets.map((t, i) => <option key={t.label} value={i}>{t.label} · {priceFor(idea.symbol, t.price)}</option>)}</select></label></div>
        {account?.ownRisk && <p className="stream-idea-ticket-note">Uses your FLOW account risk setting.</p>}
        <p className="stream-idea-ticket-note">One order on the selected account, with the selected target and the shared stop loss.</p>
        <button type="button" className="stream-idea-primary" disabled={busy || !available || !Number.isFinite(Number(risk)) || Number(risk) < 0.1 || Number(risk) > 5} onClick={() => void review()}>{busy ? <Loader2 size={16} /> : <ShieldCheck size={16} />}{busy ? "Preparing preview…" : "Preview order"}</button>
      </>}
      {!busy && !hasLoadedAccounts && !needsSignIn && error && <button type="button" className="stream-idea-secondary" disabled={!available} onClick={() => void begin()}>Retry loading accounts</button>}
      {hasLoadedAccounts && accounts.length === 0 && !needsSignIn && <div className="stream-idea-connect"><p>Connect and enable your trading account in FLOW to execute here. You can copy every level above.</p><a href="/portal/trading?view=flow">Connect FLOW<ArrowUpRight size={15} /></a></div>}
      {needsSignIn && <div className="stream-idea-connect"><p>Sign in to use your connected trading account. The shared levels are free to copy.</p><a href="/login?redirect=%2Fstream">Sign in<ArrowUpRight size={15} /></a></div>}
    </>}
    {stage === "preview" && preview && <>
      <div className="stream-idea-review-heading"><h3>Confirm your {preview.account.environment === "demo" ? "demo" : "live"} order</h3><span>{preview.account.masked}</span></div>
      <dl className="stream-idea-summary">
        <div><dt>Order</dt><dd>{preview.side.toUpperCase()} · {preview.orderType === "limit" ? "Limit" : "Market"} · {preview.lots} lots</dd></div>
        <div><dt>{preview.orderType === "limit" ? "Limit price" : "Live quote"}</dt><dd>{priceFor(preview.symbol, preview.orderType === "limit" ? preview.limitPrice : preview.livePrice)}</dd></div>
        <div><dt>Stop loss</dt><dd>{priceFor(preview.symbol, preview.stop)}</dd></div>
        <div><dt>{idea.targets[preview.targetIndex]?.label || "Take profit"}</dt><dd>{priceFor(preview.symbol, preview.target)}</dd></div>
        <div><dt>Estimated risk</dt><dd>{money(preview.estimatedLoss, preview.account.currency)} · {preview.actualRiskPct.toFixed(2)}%</dd></div>
      </dl>
      <p className="stream-idea-ticket-note">{preview.note}</p>
      <p className="stream-idea-ticket-note">Fills can differ from the shared entry. Losses can exceed the estimate during gaps or slippage.</p>
      <button type="button" className="stream-idea-primary" disabled={busy || !available || previewExpired} onClick={() => void execute()}>{busy ? <Loader2 size={16} /> : <Check size={16} />}{busy ? "Confirming order…" : previewExpired ? "Preview expired" : `Confirm ${preview.account.environment === "demo" ? "demo" : "live"} ${preview.side}`}</button>
      <button type="button" className="stream-idea-secondary" disabled={busy} onClick={() => { setPreview(null); setStage("accounts"); setError(""); }}>{previewExpired ? "Get a fresh preview" : "Change account or risk"}</button>
    </>}
    {stage === "result" && <div className="stream-idea-result" role="status"><h3>{result?.status === "placed" ? "Order placed" : result?.status === "pending" ? "Order confirmation pending" : "Review your order status"}</h3>
      {result?.message && <p>{result.message}</p>}<a href="/portal/trading?view=flow">Open FLOW<ArrowUpRight size={15} /></a></div>}
    {error && <p className="stream-idea-ticket-error" role="alert">{error}</p>}
  </section>;
}
