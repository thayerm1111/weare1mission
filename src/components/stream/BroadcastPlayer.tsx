"use client";

import { useEffect, useRef, useState } from "react";
import { Play, Radio, RefreshCw } from "lucide-react";

export type Broadcast = { denied?: string; state: "checking" | "offline" | "live" | "unavailable"; url?: string };

function LivePlayer({ url, muted, onPlaybackChange }: { url: string; muted: boolean; onPlaybackChange: (url: string, playing: boolean) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState(false);
  const [needsTap, setNeedsTap] = useState(false);
  useEffect(() => {
    const el = video.current;
    if (!el) return;
    let cancelled = false;
    let release = () => {};
    let stalled = 0;
    let failedPlayback = false;
    let lastPosition = el.currentTime;
    let lastProgress = Date.now();
    const stopped = () => { window.clearTimeout(stalled); onPlaybackChange(url, false); };
    const playing = () => {
      if (cancelled || failedPlayback) return;
      window.clearTimeout(stalled);
      stalled = 0;
      window.clearTimeout(prompt);
      lastPosition = el.currentTime;
      lastProgress = Date.now();
      onPlaybackChange(url, true);
    };
    const progressed = () => {
      if (!el.paused && !el.ended && el.currentTime !== lastPosition) playing();
    };
    const buffering = () => {
      if (stalled || cancelled || failedPlayback) return;
      stalled = window.setTimeout(() => {
        stalled = 0;
        if (Date.now() - lastProgress >= 20000) stopped();
        else buffering();
      }, Math.max(0, 20000 - (Date.now() - lastProgress)));
    };
    const failed = () => { if (!cancelled) { failedPlayback = true; setError(true); stopped(); } };
    stopped();
    el.addEventListener("playing", playing);
    el.addEventListener("timeupdate", progressed);
    el.addEventListener("pause", stopped);
    el.addEventListener("ended", stopped);
    el.addEventListener("waiting", buffering);
    el.addEventListener("stalled", buffering);
    setError(false);
    setNeedsTap(false);
    // Some mobile webviews never fire canplay until a user taps.
    const prompt = window.setTimeout(() => {
      if (!cancelled && el.paused && !failedPlayback) setNeedsTap(true);
    }, 3500);
    const start = () => { void el.play()?.catch(reason => {
      if (cancelled) return;
      if (reason?.name === "NotAllowedError" || reason?.name === "AbortError") setNeedsTap(true);
      else failed();
    }); };
    el.addEventListener("canplay", start, { once: true });
    if (el.canPlayType("application/vnd.apple.mpegurl")) {
      el.addEventListener("error", failed);
      el.src = url;
    } else {
      import("hls.js").then(({ default: Hls }) => {
        if (cancelled) return;
        if (!Hls.isSupported()) { failed(); return; }
        const hls = new Hls({ backBufferLength: 30 });
        release = () => hls.destroy();
        hls.on(Hls.Events.ERROR, (_, data) => { if (data.fatal) failed(); });
        hls.loadSource(url);
        hls.attachMedia(el);
      }).catch(failed);
    }
    return () => {
      cancelled = true;
      window.clearTimeout(prompt);
      stopped();
      el.removeEventListener("playing", playing);
      el.removeEventListener("timeupdate", progressed);
      el.removeEventListener("pause", stopped);
      el.removeEventListener("ended", stopped);
      el.removeEventListener("waiting", buffering);
      el.removeEventListener("stalled", buffering);
      el.removeEventListener("canplay", start);
      el.removeEventListener("error", failed);
      release();
      el.removeAttribute("src");
      el.load();
    };
  }, [url, retry, onPlaybackChange]);

  return <>
    <video ref={video} autoPlay muted={muted} controls playsInline aria-label="Live broadcast" onPlaying={() => setNeedsTap(false)} onPlay={() => {
      document.querySelectorAll<HTMLVideoElement>("video[data-mission-overview-video]").forEach(overview => overview.pause());
    }} />
    {needsTap && !error && <div className="stream-overlay stream-play-prompt"><button type="button" onClick={() => {
      void video.current?.play()?.catch(() => setError(true));
    }}><Play size={18} />Watch live</button></div>}
    {error && <div className="stream-overlay"><p>Playback was interrupted.</p><button type="button" onClick={() => setRetry(n => n + 1)}><RefreshCw size={16} /> Retry playback</button>
      <p>Still stuck? Open this page in Safari or Chrome.</p></div>}
  </>;
}

export function useBroadcast(relay: string | null, pass?: string) {
  const [state, setState] = useState<Broadcast>({ state: "checking" });
  useEffect(() => {
    if (!relay) { setState({ state: "unavailable" }); return; }
    const controller = new AbortController();
    let timer = 0;
    let deadline = 0;
    let active: AbortController | null = null;
    let checking = false;
    let goodUntil = 0;
    async function poll() {
      if (checking || controller.signal.aborted) return;
      window.clearTimeout(timer);
      checking = true;
      const request = new AbortController();
      active = request;
      deadline = window.setTimeout(() => request.abort(), 7000);
      try {
        const r = await fetch("/api/stream/attendance", {
          method: "POST", credentials: "same-origin", cache: "no-store", signal: request.signal,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(pass ? { action: "check", pass } : { action: "host" }),
        });
        const data = await r.json();
        if (controller.signal.aborted) return;
        if (r.status === 403) {
          setState({ state: "unavailable", denied: data.denied || "expired" });
          controller.abort();
          return;
        }
        if (!r.ok) throw Error();
        if (data.live === true && typeof data.playbackUrl === "string") {
          const url = new URL(data.playbackUrl, relay!);
          if (url.origin !== relay || !url.searchParams.get("pass")) throw Error();
          goodUntil = Date.now() + 35000;
          setState({ state: "live", url: url.href });
        } else if (data.live === false) {
          setState({ state: "offline" });
        } else throw Error();
      } catch {
        if (!controller.signal.aborted) setState(previous => previous.state === "live" && Date.now() < goodUntil ? previous : { state: "unavailable" });
      } finally {
        checking = false;
        window.clearTimeout(deadline);
        if (!controller.signal.aborted) timer = window.setTimeout(poll, pass ? 7000 : 4500);
      }
    }
    const refresh = () => { if (!document.hidden) void poll(); };
    document.addEventListener("visibilitychange", refresh);
    void poll();
    return () => { document.removeEventListener("visibilitychange", refresh); controller.abort(); active?.abort(); window.clearTimeout(deadline); window.clearTimeout(timer); };
  }, [relay, pass]);

  return state;
}

export function BroadcastStage({ state, muted, onPlaybackChange }: {
  state: Broadcast;
  muted: boolean;
  onPlaybackChange: (url: string, playing: boolean) => void;
}) {
  return (
    <section className="stream-stage" aria-label="Public broadcast">
      {state.state === "live" && state.url ? <LivePlayer url={state.url} muted={muted} onPlaybackChange={onPlaybackChange} /> :
        <div className="stream-standby" aria-live="polite">
          <Radio aria-hidden="true" size={34} strokeWidth={1.2} />
          <h2>{state.state === "unavailable" ? "Reconnecting" : state.state === "checking" ? "Checking the desk" : "The desk is offline"}</h2>
          <p>{state.state === "unavailable" ? "Checking the broadcast connection again shortly." : "The broadcast will appear here when the host goes live."}</p>
        </div>}
    </section>
  );
}
