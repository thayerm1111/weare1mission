"use client";

import { useRef, useState } from "react";
import s from "./algo.module.css";

const field = { display: "grid", gap: 6, fontSize: 13, color: "#a7b4c5", minWidth: 0 };

export default function GoldLogin({ onLinked }) {
  const email = useRef(null), password = useRef(null), server = useRef(null);
  const pending = useRef(false);
  const [environment, setEnvironment] = useState("demo");
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState("");
  const [linked, setLinked] = useState(false);

  async function link(event) {
    event.preventDefault();
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setLinked(false);
    setIssue("");
    const abort = new AbortController();
    const timeout = setTimeout(() => abort.abort(), 62000);
    try {
      // Keep the password out of React state and clear it before the first await.
      const request = fetch("/api/ore/link", {
        method: "POST", credentials: "same-origin", mode: "same-origin", redirect: "error",
        cache: "no-store", headers: { "Content-Type": "application/json" }, signal: abort.signal,
        body: JSON.stringify({
          environment, email: email.current.value.trim(),
          password: password.current.value, server: server.current.value.trim()
        })
      });
      password.current.value = "";
      const response = await request;
      const result = await response.json();
      if (!response.ok || result?.ok !== true) {
        setIssue(typeof result?.detail === "string" ? result.detail : "Could not link this login. Refresh and try again.");
        return;
      }
      if (email.current) email.current.value = "";
      if (server.current) server.current.value = "";
      setLinked(true);
      await onLinked?.();
    } catch {
      setIssue("Check the account list before trying again. We could not confirm the result.");
    } finally {
      clearTimeout(timeout);
      if (password.current) password.current.value = "";
      pending.current = false;
      setBusy(false);
    }
  }

  return <details onToggle={event => {
    if (!event.currentTarget.open && password.current) password.current.value = "";
  }}>
    <summary style={{ cursor: "pointer", color: "#efd39a", fontWeight: 650 }}>
      Add or refresh a TradeLocker login
    </summary>
    <p>This adds the login’s accounts to FLOW. New accounts start with trading and management off. Reconnecting keeps existing settings and may restore previously enabled automation.</p>
    <form method="post" autoComplete="off" onSubmit={link}
      style={{ display: "grid", gap: 14, marginTop: 16 }}>
      <label style={field}>Account type
        <select value={environment} disabled={busy} onChange={e => {
          password.current.value = "";
          setEnvironment(e.target.value);
          setLinked(false);
          setIssue("");
        }}>
          <option value="demo">Demo</option>
          <option value="live">Live · real money</option>
        </select>
      </label>
      <label style={field}>TradeLocker email
        <input type="email" ref={email} disabled={busy} required maxLength={254} autoComplete="off"
          spellCheck={false} autoCapitalize="none" autoCorrect="off" inputMode="email"/>
      </label>
      <label style={field}>Server name
        <input type="text" ref={server} disabled={busy} required maxLength={128} autoComplete="off"
          spellCheck={false} autoCapitalize="none" autoCorrect="off" placeholder="Exactly as shown in TradeLocker"/>
      </label>
      <label style={field}>TradeLocker password
        <input type="password" ref={password} disabled={busy} required maxLength={1024}
          spellCheck={false} autoCapitalize="none" autoCorrect="off" autoComplete="off"/>
      </label>
      <p>This form uses your password to sign in once. It saves an encrypted refresh token. Linking does not enable this gold strategy.</p>
      <button type="submit" disabled={busy} className={s.primary}>
        {busy ? "Checking login…" : "Link " + environment + " login"}
      </button>
      {issue ? <p className={s.red} role="alert">{issue}</p> :
        linked && <p role="status">Login linked. Select your dedicated USD account in the account list.</p>}
    </form>
  </details>;
}
