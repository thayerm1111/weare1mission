"use client";

import { useEffect, useRef, useState } from "react";
import { Eye, Users } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { streamSessionId, streamViewerKey, streamViewersTopic, subscribeStreamViewers, type StreamViewerSubscription } from "@/lib/stream-viewers";

const numbers = new Intl.NumberFormat("en-US");
type Total = { sessionId: string | null; total: number | null };

export function StreamViewerCount({ playbackUrl, watching, viewed, live }: {
  playbackUrl?: string | null;
  watching: boolean;
  viewed: boolean;
  live: boolean;
}) {
  const subscription = useRef<StreamViewerSubscription | null>(null);
  const desired = useRef({ watching, viewed });
  const register = useRef<(() => void) | null>(null);
  const [audience, setAudience] = useState<{ url: string; count: number | null }>({ url: playbackUrl ?? "", count: null });
  const [total, setTotal] = useState<Total>({ sessionId: null, total: null });

  useEffect(() => {
    desired.current = { watching, viewed };
    subscription.current?.setWatching(watching);
    if (viewed) register.current?.();
  }, [watching, viewed]);

  useEffect(() => {
    const topic = playbackUrl && streamViewersTopic(playbackUrl);
    const client = createClient();
    if (!live || !playbackUrl || !topic || !client) return;
    const listener = subscribeStreamViewers(client, topic, streamViewerKey(topic),
      count => setAudience({ url: playbackUrl, count }));
    subscription.current = listener;
    listener.setWatching(desired.current.watching);
    const leave = () => listener.setWatching(false);
    const resume = () => listener.setWatching(desired.current.watching);
    window.addEventListener("pagehide", leave);
    window.addEventListener("pageshow", resume);
    return () => {
      subscription.current = null;
      window.removeEventListener("pagehide", leave);
      window.removeEventListener("pageshow", resume);
      listener.dispose();
    };
  }, [playbackUrl, live]);

  useEffect(() => {
    const sessionId = playbackUrl ? streamSessionId(playbackUrl) : null;
    const viewerKey = sessionId ? streamViewerKey(`stream-viewers:${sessionId}`) : null;
    let cancelled = false;
    let registered = false;
    let posting = false;
    let polling = false;
    let pollTimer = 0;
    let retryTimer = 0;
    const controller = new AbortController();

    function accept(value: unknown) {
      if (cancelled || !value || typeof value !== "object") return;
      const data = value as { sessionId?: unknown; total?: unknown };
      if ((data.sessionId !== null && typeof data.sessionId !== "string")
        || typeof data.total !== "number" || !Number.isSafeInteger(data.total) || data.total < 0
        || (sessionId && data.sessionId !== sessionId)) return;
      const received = { sessionId: data.sessionId as string | null, total: data.total };
      // An older poll may finish after a newer registration response. A session's
      // total never falls when someone leaves, pauses, or a response arrives late.
      setTotal(previous => previous.sessionId === received.sessionId && previous.total !== null
        ? { ...received, total: Math.max(previous.total, received.total) } : received);
    }

    async function request(url: string, init?: RequestInit) {
      const active = new AbortController();
      const abort = () => active.abort();
      controller.signal.addEventListener("abort", abort, { once: true });
      const deadline = window.setTimeout(abort, 10000);
      try {
        const response = await fetch(url, { ...init, cache: "no-store", signal: active.signal });
        return { ok: response.ok, data: await response.json() as unknown };
      }
      finally { window.clearTimeout(deadline); controller.signal.removeEventListener("abort", abort); }
    }

    async function record() {
      if (cancelled || registered || posting || !live || !sessionId || !viewerKey || !desired.current.viewed) return;
      posting = true;
      window.clearTimeout(retryTimer);
      try {
        const send = async () => {
          if (cancelled || !desired.current.viewed) return;
          const response = await request("/api/stream/audience", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ sessionId, viewerKey }),
          });
          if (!response.ok) throw new Error("View not confirmed");
          if (!cancelled) { registered = true; accept(response.data); }
        };
        // Serialize initial cookie creation across tabs. Even if two brand-new
        // tabs race to create local storage, the second request uses the signed
        // cookie received by the first instead of adding a second browser.
        if (navigator.locks) await navigator.locks.request("om-stream-audience", { signal: controller.signal }, send);
        else await send();
      } catch {
        if (!cancelled) retryTimer = window.setTimeout(() => void record(), 15000);
      } finally { posting = false; }
    }

    async function poll() {
      if (cancelled || polling) return;
      polling = true;
      window.clearTimeout(pollTimer);
      try {
        const response = await request(`/api/stream/audience${sessionId ? `?sessionId=${sessionId}` : ""}`);
        if (response.ok) accept(response.data);
      } catch { /* Keep the last confirmed total until the connection returns. */ }
      finally {
        polling = false;
        if (!cancelled) pollTimer = window.setTimeout(() => void poll(), document.hidden ? 60000 : 15000);
      }
    }
    const visible = () => {
      if (!document.hidden) { window.clearTimeout(pollTimer); void poll(); void record(); }
    };
    register.current = () => void record();
    void poll();
    void record();
    document.addEventListener("visibilitychange", visible);
    return () => {
      cancelled = true;
      register.current = null;
      controller.abort();
      window.clearTimeout(pollTimer);
      window.clearTimeout(retryTimer);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [playbackUrl, live]);

  const sessionId = playbackUrl ? streamSessionId(playbackUrl) : null;
  const count = audience.url === playbackUrl ? audience.count : null;
  const accumulated = sessionId && total.sessionId !== sessionId ? null : total.total;
  return <>
    {live && <span className="stream-viewers" title={count === null ? "Connecting to the live viewer count" : "Watching the live broadcast"}>
      <Users size={16} aria-hidden="true" />
      <strong>{count === null ? "—" : numbers.format(count)}</strong> watching
    </span>}
    {(live || total.sessionId) && <span className="stream-viewers stream-total-views" title={live ? "Total unique viewing browsers this session, including the host" : "Total unique viewing browsers in the most recent session"}>
      <Eye size={16} aria-hidden="true" />
      <strong>{accumulated === null ? "—" : numbers.format(accumulated)}</strong> total views
    </span>}
  </>;
}
