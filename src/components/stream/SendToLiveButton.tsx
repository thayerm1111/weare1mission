"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowUpRight, Check, Loader2, Radio } from "lucide-react";
import { validStreamLevels, type StreamIdeaDraft, type StreamIdeaSource } from "@/lib/stream-ideas";
import "./send-to-live.css";

export type LiveIdeaSource = StreamIdeaSource;
type Capability = { canShare: boolean; live: boolean; sessionId: string | null };

/** A snapshot gets its own repeatable identity, including when a tool has no saved row.
 * Alternate/scalp calls must never collide with the main call's saved identity. */
function snapshotIdentity(sourceId: string | number | null | undefined, draft: StreamIdeaDraft): string {
  let hash = 14695981039346656037n;
  for (const character of JSON.stringify(draft)) {
    hash ^= BigInt(character.codePointAt(0)!);
    hash = BigInt.asUintN(64, hash * 1099511628211n);
  }
  const prefix = String(sourceId ?? "snapshot").replace(/[^a-zA-Z0-9:_.-]/g, "_").slice(0, 70);
  return `${prefix}:${hash.toString(16).padStart(16, "0")}`;
}

const messageFor = (code: unknown) => {
  if (code === "not_live" || code === "stream_offline" || code === "no_live_session") return "Go live before sharing this idea.";
  if (code === "not_found" || code === "source_not_found" || code === "signal_not_found") return "This idea is not saved on your account yet. Reopen your saved signal and try again.";
  if (code === "stale_signal" || code === "expired" || code === "idea_expired") return "This idea is too old to share. Generate a current setup.";
  if (code === "invalid_signal" || code === "not_actionable" || code === "invalid_idea") return "This read has no complete trade setup to share.";
  if (code === "rate_limited") return "Give the last share a moment before sending another idea.";
  return typeof code === "string" && code.trim() ? code.slice(0, 300) : "The idea could not be shared. Check the stream and try again.";
};

/** Only a deliberate click publishes. Saved calls use server-owned levels;
 * displayed snapshots are validated by the server and shared as reference calls. */
export function SendToLiveButton({ source, sourceId, eligible = true, saved = true, draft }: {
  source: LiveIdeaSource;
  sourceId?: string | number | null;
  eligible?: boolean;
  saved?: boolean;
  draft?: StreamIdeaDraft | null;
}) {
  if (!eligible) return null;
  if (draft && !validStreamLevels(draft.side, draft.entry, draft.stop, draft.targets)) return null;
  const identity = draft ? snapshotIdentity(sourceId, draft) : sourceId == null ? "" : String(sourceId).trim();
  if (!identity || !draft && !["atlas", "genx", "genfx", "plays"].includes(source)) return null;
  return <ShareSavedIdea key={`${source}:${identity}`} source={source} sourceId={identity} saved={Boolean(draft) || saved} draft={draft ?? undefined} />;
}

function ShareSavedIdea({ source, sourceId, saved, draft }: {
  source: LiveIdeaSource; sourceId: string; saved: boolean; draft?: StreamIdeaDraft;
}) {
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
        body: JSON.stringify({ source, sourceId, ...(draft ? { draft } : {}) }), signal: controller.signal,
      });
      const data = await response.json().catch(() => null);
      if (!alive.current) return;
      if (!response.ok || data?.sent !== true || typeof data?.idea?.id !== "string") {
        setError(response.status === 403 ? "Only an admin can share ideas to the stream." : messageFor(data?.error));
        void refresh(); return;
      }
      setSentSession(typeof data.idea.sessionId === "string" ? data.idea.sessionId : session);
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
        title="Show this call and its prices to everyone watching the live stream" aria-busy={busy}>
        {busy ? <Loader2 size={16} className="om-send-live-spinner" aria-hidden="true" /> : sent ? <Check size={16} aria-hidden="true" /> : <Radio size={16} aria-hidden="true" />}
        {busy ? "Sending…" : sent ? "Sent to live" : "Send to live"}
      </button>
      {sent && <a href="/portal/stream" target="_blank" rel="noopener noreferrer">View stream<ArrowUpRight size={14} aria-hidden="true" /></a>}
    </div>
    {note && <small>{note}</small>}
    {!note && !sent && draft && <small>Shares these exact levels as a reference call.</small>}
    {sent && <small role="status">Shared with everyone watching, including your host view.</small>}
    {error && <small className="om-send-live-error" role="alert">{error}</small>}
  </div>;
}
