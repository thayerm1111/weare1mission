"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Link2, RefreshCw } from "lucide-react";

type Status = {
  accounts: { id: string; currency: string | null; label: string }[];
  selected: string | null;
  reconnect: boolean;
  figures: { balance: number | null; equity: number | null; at: string | null;
    state: "live" | "last_known" | "unavailable"; note: string | null; reading: boolean } | null;
};
const endpoint = "/api/gold/broker";
function money(value: number | null | undefined, currency: string | null) {
  if (value == null || !Number.isFinite(value)) return "—";
  return value.toLocaleString("en-US", currency ? { style: "currency", currency } : { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function GoldBrokerLink() {
  const [data, setData] = useState<Status | null>(null);
  const [choice, setChoice] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const pending = useRef<AbortController | null>(null);
  const writing = useRef(false);

  const load = useCallback(async () => {
    if (writing.current || pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    try {
      const res = await fetch(endpoint, { cache: "no-store", signal: controller.signal });
      if (!res.ok) throw new Error();
      const current: Status = await res.json();
      if (!Array.isArray(current.accounts)) throw new Error();
      if (controller.signal.aborted) return;
      setData(current);
      setChoice(id => current.accounts.some(a => a.id === id) ? id : "");
      setError("");
    } catch {
      if (!controller.signal.aborted) {
        setData(null);
        setError("We couldn’t check your TradeLocker account. Refresh to retry.");
      }
    } finally { if (pending.current === controller) pending.current = null; }
  }, []);

  useEffect(() => {
    void load();
    return () => { pending.current?.abort(); pending.current = null; };
  }, [load]);

  useEffect(() => {
    const visible = () => { if (document.visibilityState === "visible") void load(); };
    const poll = setInterval(visible, data?.figures?.reading ? 10_000 : 60_000);
    document.addEventListener("visibilitychange", visible);
    return () => {
      clearInterval(poll);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [load, data?.figures?.reading]);

  async function save(action: "attach" | "detach") {
    if (writing.current || (action === "attach" && !choice)) return;
    writing.current = true;
    pending.current?.abort();
    pending.current = null;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(action === "attach" ? { action, accountId: choice } : { action }) });
      const result = await res.json();
      if (!res.ok || !result.ok) throw new Error(result.detail || "Unable to update the Gold account link.");
      setChoice("");
      setData(null);
      setNotice(action === "attach" ? "Live account attached for viewing." : "Detached from Gold. Your FLOW connection is unchanged.");
      writing.current = false;
      await load();
    } catch (e) { setError(e instanceof Error ? e.message : "Could not update your Gold account link."); }
    finally { writing.current = false; setBusy(false); }
  }

  const account = data?.accounts.find(a => a.id === data.selected);
  const figures = data?.figures;
  const at = Date.parse(figures?.at ?? "");
  const stamp = Number.isFinite(at) && at <= Date.now() + 5000
    ? new Date(at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" }) : null;
  const other = data?.accounts.filter(a => a.id !== data.selected) ?? [];

  return <section className="gold-context-card gold-telegram" aria-labelledby="gold-broker-title">
    <div className="gold-section-heading">
      <div><p className="gold-eyebrow">TRADELOCKER · VIEW ONLY</p>
        <h2 id="gold-broker-title"><Link2 size={17} aria-hidden="true"/>Live account</h2></div>
      <button type="button" className="gold-icon-button" aria-label="Refresh live account" disabled={busy} onClick={() => void load()}>
        <RefreshCw size={16} aria-hidden="true"/>
      </button>
    </div>
    <p>Gold shows your real account balance and equity. Trades stay in the paper journal. Attaching an account never enables live orders or changes FLOW settings.</p>
    {!data && !error && <p role="status">Checking live accounts…</p>}
    {data?.reconnect && <p role="status">Your saved account needs to be reconnected in FLOW. Gold has stopped reading its figures.</p>}
    {account && <>
      <div className="gold-feed-summary">
        <b>{account.label}</b>
        <span>Balance <b>{money(figures?.balance, account.currency)}</b></span>
        <span>Equity <b>{money(figures?.equity, account.currency)}</b></span>
      </div>
      <p>{!figures || figures.state === "unavailable" ? "Figures unavailable." :
        (figures.state === "last_known" || !stamp ? "Last known figures" : "Broker reading") + (stamp ? " · " + stamp : " · time unavailable")}
        {figures?.note && " " + figures.note}</p>
    </>}
    {data && <div className="gold-feed-controls">
      {other.length > 0 && <>
        <select aria-label="Choose a live TradeLocker account" value={choice} disabled={busy} onChange={e => { setChoice(e.target.value); setNotice(""); }}>
          <option value="">Choose a live account</option>
          {other.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select>
        <button type="button" className="gold-button gold-button-primary" disabled={!choice || busy} onClick={() => void save("attach")}>
          {account ? "Switch account" : "Attach live account"}
        </button>
      </>}
      {(account || data.reconnect) && <button type="button" className="gold-button" disabled={busy} onClick={() => void save("detach")}>Detach from Gold</button>}
      <Link className="gold-button" href="/portal/trading?view=flow">{data.accounts.length ? "Manage in FLOW" : "Connect TradeLocker in FLOW"}</Link>
    </div>}
    {data && !data.accounts.length && !data.reconnect && <p>Connect a live account in FLOW, then return here and select it. You can leave auto trading off.</p>}
    {notice && <p role="status">{notice}</p>}
    {error && <p role="alert" className="gold-inline-error">{error}</p>}
  </section>;
}
