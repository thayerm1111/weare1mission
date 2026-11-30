"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowUpRight, Check, Loader2, Radio } from "lucide-react";
import "./send-to-live.css";

export type LiveIdeaSource = "atlas" | "genx" | "plays";
type Capability = { canShare: boolean; live: boolean; sessionId: string | null };

const messageFor = (code: unknown) => {
  if (code === "not_live" || code === "stream_offline" || code === "no_live_session") return "Go live before sharing this idea.";
  if (code === "not_found" || code === "source_not_found" || code === "signal_not_found") return "This idea is not saved on your account yet. Reopen your saved signal and try again.";
  if (code === "stale_signal" || code === "expired" || code === "idea_expired") return "This idea is too old to share. Generate a current setup.";
  if (code === "invalid_signal" || code === "not_actionable" || code === "invalid_idea") return "This read has no complete trade setup to share.";
  if (code === "rate_limited") return "Give the last share a moment before sending another idea.";
  return typeof code === "string" && code.trim() ? code.slice(0, 300) : "The idea could not be shared. Check the stream and try again.";
};

/** Only a deliberate click publishes. Price fields never leave this component. */
export function SendToLiveButton({ source, sourceId, eligible = true, saved = true }: {
  source: LiveIdeaSource;
  sourceId: string | number | null | undefined;
  eligible?: boolean;
  saved?: boolean;
}) {
  if (!eligible || sourceId == null || !String(sourceId).trim()) return null;
  return <ShareSavedIdea key={`${source}:${sourceId}`} source={source} sourceId={String(sourceId)} saved={saved} />;
}

function ShareSavedIdea({ source, sourceId, saved }: { source: LiveIdeaSource; sourceId: string; saved: boolean }) {
  const [access, setAccess] = useState<Capability | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sentSession, setSentSession] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(true);
  const pending = useRef(false);
  const accessRef = useRef(access); accessRef.current = access;
  const capabilityRequest = useRef<AbortController | null>(null);
  const publishRequest = useRef<AbortController | null>(null);

  const refresh = useCallback(async () => {
    capabilityRequest.current?.abort();
    const controller = new AbortController(); capabilityRequest.current = controller;
    const timer = setTimeout(() => controller.abort(), 10_000);
    try {
      const response = await fetch("/api/stream/ideas?capabilities=1", { cache: "no-store", signal: controller.signal });
      const data: unknown = await response.json().catch(() => null);
      if (!alive.current) return;
      if (controller.signal.aborted) { if (capabilityRequest.current === controller) setUnavailable(true); return; }
      if (response.status === 401 || response.status === 403) { setAccess({ canShare: false, live: false, sessionId: null }); return; }
      if (!response.ok || !data || typeof data !== "object") throw new Error("Capability unavailable");
      const capability = data as Partial<Capability>;
      if (typeof capability.canShare !== "boolean" || typeof capability.live !== "boolean") throw new Error("Invalid capability");
      setAccess({ canShare: capability.canShare, live: capability.live, sessionId: typeof capability.sessionId === "string" ? capability.sessionId : null });
      setUnavailable(false);
    } catch {
      if (alive.current && capabilityRequest.current === controller) setUnavailable(true);
    } finally { clearTimeout(timer); }
  }, []);

  useEffect(() => {
    alive.current = true;
    void refresh();
    const tick = setInterval(() => { if (document.visibilityState === "visible" && accessRef.current?.canShare !== false) void refresh(); }, 15_000);
    const focus = () => { if (accessRef.current?.canShare !== false) void refresh(); };
    window.addEventListener("focus", focus);
    return () => {
      alive.current = false; clearInterval(tick); window.removeEventListener("focus", focus);
      capabilityRequest.current?.abort(); publishRequest.current?.abort();
    };
  }, [refresh]);

  const sent = !!access?.sessionId && sentSession === access.sessionId;
  const send = async () => {
    if (pending.current || !saved || !access?.canShare || !access.live || !access.sessionId || unavailable || sent) return;
    pending.current = true; setBusy(true); setError(null);
    const session = access.sessionId;
    const controller = new AbortController(); publishRequest.current = controller;
    const timeout = setTimeout(() => controller.abort(), 15_000);
    try {
      const response = await fetch("/api/stream/ideas", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ source, sourceId }), signal: controller.signal,
      });
      const data = await response.json().catch(() => null);
      if (!alive.current) return;
      if (!response.ok || data?.sent !== true || typeof data?.idea?.id !== "string") {
        setError(response.status === 403 ? "Only an admin can share ideas to the stream." : messageFor(data?.error));
        void refresh(); return;
      }
      setSentSession(session);
    } catch {
      if (alive.current) setError("Could not confirm whether this idea was sent. Check the stream before trying again.");
    } finally {
      clearTimeout(timeout); pending.current = false;
      if (alive.current) setBusy(false);
    }
  };

  // Client visibility is convenience only; the server independently authorizes every publication.
  if (!access?.canShare) return null;
  const disabled = busy || sent || !saved || !access.live || !access.sessionId || unavailable;
  const note = unavailable ? "Live status unavailable. Rechecking…" : !saved ? "Save this idea before sharing." : !access.live ? "Available when your stream is live." : null;
  return <div className="om-send-live" data-live-share-source={source}>
    <div className="om-send-live-actions">
      <button type="button" onClick={() => void send()} disabled={disabled} className="om-send-live-button"
        title="Show this saved trade idea to everyone watching the live stream" aria-busy={busy}>
        {busy ? <Loader2 size={16} className="om-send-live-spinner" aria-hidden="true" /> : sent ? <Check size={16} aria-hidden="true" /> : <Radio size={16} aria-hidden="true" />}
        {busy ? "Sending…" : sent ? "Sent to live" : "Send to live"}
      </button>
      {sent && <a href="/portal/stream" target="_blank" rel="noopener noreferrer">View stream<ArrowUpRight size={14} aria-hidden="true" /></a>}
    </div>
    {note && <small>{note}</small>}
    {sent && <small role="status">Shared with everyone watching, including your host view.</small>}
    {error && <small className="om-send-live-error" role="alert">{error}</small>}
  </div>;
}
