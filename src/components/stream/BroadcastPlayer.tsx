"use client";

import { useEffect, useRef, useState } from "react";
import { Play, Radio, RefreshCw } from "lucide-react";

export type Broadcast = { denied?: string; state: "checking" | "offline" | "live" | "unavailable"; url?: string };

function LivePlayer({ url, muted, onPlaybackChange }: { url: string; muted: boolean; onPlaybackChange: (url: string, playing: boolean) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState(false);
  const [needsTap, setNeedsTap] = useState(false);
  const recovery = useRef({ url, attempts: 0 });
  useEffect(() => {
    const el = video.current;
    if (!el) return;
    if (recovery.current.url !== url) recovery.current = { url, attempts: 0 };
    let cancelled = false;
    let release = () => {};
    let watchdog = 0;
    let reconnect = 0;
    let lastPosition = el.currentTime;
    let lastProgress = Date.now();
    let healthySince = 0;
    let manualPause = false;
    let reported = false;
    const stopped = () => {
      window.clearTimeout(watchdog);
      watchdog = 0;
      reported = false;
      onPlaybackChange(url, false);
    };
    const failed = () => {
      if (cancelled || reconnect || manualPause) return;
      stopped();
      window.clearTimeout(prompt);
      setNeedsTap(false);
      if (recovery.current.attempts >= 3) { setError(true); return; }
      // Reopen the same admitted URL for both native HLS and hls.js. Spread
      // retries across viewers when a whole room loses the same chunk.
      const delay = 750 * 2 ** recovery.current.attempts++ + Math.random() * 500;
      reconnect = window.setTimeout(() => {
        if (!cancelled) setRetry(n => n + 1);
      }, delay);
    };
    const checkProgress = () => {
      watchdog = 0;
      if (cancelled || reconnect || manualPause || el.ended) return;
      if (document.hidden) lastProgress = Date.now();
      else if (!el.paused && el.currentTime !== lastPosition) progressed();
      if (Date.now() - lastProgress >= 10000) { failed(); return; }
      if (!watchdog) watchdog = window.setTimeout(checkProgress, 2500);
    };
    const progressed = () => {
      if (cancelled || reconnect || el.paused || el.ended || el.currentTime === lastPosition) return;
      lastPosition = el.currentTime;
      lastProgress = Date.now();
      if (!healthySince) healthySince = lastProgress;
      if (lastProgress - healthySince >= 30000) recovery.current.attempts = 0;
      if (!reported) playing();
    };
    const playing = () => {
      if (cancelled || reconnect) return;
      manualPause = false;
      window.clearTimeout(prompt);
      if (!reported) {
        reported = true;
        lastProgress = Date.now();
        onPlaybackChange(url, true);
      }
      if (!watchdog) watchdog = window.setTimeout(checkProgress, 2500);
    };
    const paused = () => {
      if (el.error || reconnect) return;
      manualPause = true;
      healthySince = 0;
      stopped();
    };
    const loading = () => {
      manualPause = false;
      if (!watchdog && !reconnect && !el.paused) {
        lastProgress = Date.now();
        watchdog = window.setTimeout(checkProgress, 2500);
      }
    };
    stopped();
    el.addEventListener("play", loading);
    el.addEventListener("playing", playing);
    el.addEventListener("timeupdate", progressed);
    el.addEventListener("pause", paused);
    el.addEventListener("ended", stopped);
    setError(false);
    setNeedsTap(false);
    // Some mobile webviews never fire canplay until a user taps.
    const prompt = window.setTimeout(() => {
      if (!cancelled && el.paused && !reconnect && !manualPause) setNeedsTap(true);
    }, 3500);
    const start = () => { if (manualPause || reconnect) return; void el.play()?.catch(reason => {
      if (cancelled || reconnect || manualPause) return;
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
        if (!Hls.isSupported()) { window.clearTimeout(prompt); setError(true); return; }
        // Two-second segments. Stay five segments back so a slow download
        // doesn't immediately drain the player. This is standard HLS.
        const hls = new Hls({
          lowLatencyMode: false, liveSyncDurationCount: 5,
          liveMaxLatencyDurationCount: 9, backBufferLength: 20,
        });
        release = () => hls.destroy();
        hls.on(Hls.Events.ERROR, (_, data) => { if (data.fatal) failed(); });
        hls.loadSource(url);
        hls.attachMedia(el);
      }).catch(failed);
    }
    return () => {
      cancelled = true;
      window.clearTimeout(reconnect);
      el.removeEventListener("play", loading);
      window.clearTimeout(prompt);
      stopped();
      el.removeEventListener("playing", playing);
      el.removeEventListener("timeupdate", progressed);
      el.removeEventListener("pause", paused);
      el.removeEventListener("ended", stopped);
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
      if (video.current?.error) { setRetry(n => n + 1); return; }
      void video.current?.play()?.catch(() => setError(true));
    }}><Play size={18} />Watch live</button></div>}
    {error && <div className="stream-overlay"><p>Playback was interrupted.</p><button type="button" onClick={() => { recovery.current.attempts = 0; setRetry(n => n + 1); }}><RefreshCw size={16} /> Retry playback</button>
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
