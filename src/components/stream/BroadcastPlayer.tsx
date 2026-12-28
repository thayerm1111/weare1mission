"use client";

import { useEffect, useRef, useState } from "react";
import { Play, Radio, RefreshCw } from "lucide-react";

export type Broadcast = { denied?: string; state: "checking" | "offline" | "live" | "unavailable"; url?: string };

type Status = { live?: unknown; playbackUrl?: unknown; denied?: unknown };

// A successful join already includes the same signed playlist as subsequent checks.
function broadcastStatus(relay: string, data?: Status): Broadcast | null {
  if (!data || data.denied) return null;
  if (data.live === false) return { state: "offline" };
  if (data.live !== true || typeof data.playbackUrl !== "string") return null;
  try {
    const url = new URL(data.playbackUrl, relay);
    if (url.origin !== relay || url.username || url.password ||
      !/^\/live\/[a-f0-9-]{36}\/index\.m3u8$/.test(url.pathname) || !url.searchParams.get("pass")) return null;
    return { state: "live", url: url.href };
  } catch { return null; }
}

// Only move into video that has already arrived. Native HLS can slip far
// behind after a background tab resumes. hls.js handles its own live edge.
function bufferedTarget(el: HTMLVideoElement, followLive: boolean, stalled: boolean) {
  const ranges = el.buffered;
  if (!ranges?.length) return null;
  const position = el.currentTime;
  if (followLive && el.seekable?.length) {
    const last = el.seekable.length - 1;
    const edge = el.seekable.end(last);
    const target = edge - 6;
    if (edge - position >= 14 && target >= el.seekable.start(last)) {
      for (let i = ranges.length - 1; i >= 0; i--) {
        if (ranges.start(i) <= target && target + 1.5 <= ranges.end(i)) return target;
      }
    }
  }
  if (stalled) {
    // Step over a short gap or nudge a stuck decoder without reloading HLS.
    for (let i = 0; i < ranges.length; i++) {
      const target = Math.max(position, ranges.start(i)) + 0.1;
      if (target - position <= 2.5 && target + 0.75 <= ranges.end(i)) return target;
    }
  }
  return null;
}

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
    const native = !!el.canPlayType("application/vnd.apple.mpegurl");
    let followingLive = true;
    let hlsConfig: { liveMaxLatencyDurationCount: number } | undefined;
    const syncLimit = () => {
      // Leave hls.js free to recover outside its sliding window, but do not
      // drag a paused or rewound viewer forward to meet our latency target.
      if (hlsConfig) hlsConfig.liveMaxLatencyDurationCount = followingLive && !manualPause ? 7 : Infinity;
    };
    let lastCorrection = -Infinity;
    let retryingStall = false;
    const cancelStallRetry = () => {
      if (!retryingStall) return;
      window.clearTimeout(reconnect);
      reconnect = 0;
      retryingStall = false;
    };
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
      const delay = 750 * 2 ** recovery.current.attempts + Math.random() * 500;
      reconnect = window.setTimeout(() => {
        if (cancelled) return;
        recovery.current.attempts++;
        setRetry(n => n + 1);
      }, delay);
    };
    const checkProgress = () => {
      watchdog = 0;
      if (cancelled || reconnect || manualPause || el.ended) return;
      if (document.hidden) lastProgress = Date.now();
      else if (!el.paused && el.currentTime !== lastPosition) progressed();
      const now = Date.now();
      if (now - lastProgress >= 10000) { retryingStall = true; failed(); return; }
      if (reported && !document.hidden && !el.paused && !el.seeking && now - lastCorrection >= 10000) {
        const target = bufferedTarget(el, native && followingLive, now - lastProgress >= 2000);
        if (target !== null) {
          lastCorrection = now;
          try {
            el.currentTime = target;
            lastPosition = el.currentTime; // The seek itself is not playback progress.
          } catch { /* The live window moved. Keep the normal watchdog active. */ }
        }
      }
      if (!watchdog) watchdog = window.setTimeout(checkProgress, 1000);
    };
    const progressed = () => {
      if (cancelled || el.paused || el.ended || el.seeking || el.currentTime === lastPosition) return;
      cancelStallRetry();
      if (reconnect) return;
      lastPosition = el.currentTime;
      lastProgress = Date.now();
      if (!healthySince) healthySince = lastProgress;
      if (lastProgress - healthySince >= 30000) recovery.current.attempts = 0;
      if (!reported) playing();
    };
    const playing = () => {
      if (cancelled || reconnect) return;
      manualPause = false;
      syncLimit();
      window.clearTimeout(prompt);
      if (!reported) {
        reported = true;
        lastProgress = Date.now();
        onPlaybackChange(url, true);
      }
      if (!watchdog) watchdog = window.setTimeout(checkProgress, 1000);
    };
    const seeking = () => {
      // Respect a viewer who intentionally rewinds the live window.
      if (!reported && !manualPause) return;
      if (el.currentTime < lastPosition - 0.5) followingLive = false;
      else if (el.seekable?.length && el.seekable.end(el.seekable.length - 1) - el.currentTime <= 8) followingLive = true;
      syncLimit();
    };
    const paused = () => {
      if (el.error) return;
      cancelStallRetry();
      if (reconnect) return;
      manualPause = true;
      syncLimit();
      healthySince = 0;
      stopped();
    };
    const loading = () => {
      manualPause = false;
      if (!watchdog && !reconnect && !el.paused) {
        lastProgress = Date.now();
        watchdog = window.setTimeout(checkProgress, 1000);
      }
    };
    stopped();
    el.addEventListener("play", loading);
    el.addEventListener("playing", playing);
    el.addEventListener("timeupdate", progressed);
    el.addEventListener("seeking", seeking);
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
    if (native) {
      el.addEventListener("error", failed);
      el.src = url;
    } else {
      import("hls.js").then(({ default: Hls }) => {
        if (cancelled) return;
        if (!Hls.isSupported()) { window.clearTimeout(prompt); setError(true); return; }
        // Three two-second segments of headroom on standard HLS.
        const hls = new Hls({
          lowLatencyMode: false, liveSyncDurationCount: 3,
          liveMaxLatencyDurationCount: 7, backBufferLength: 20,
        });
        hlsConfig = hls.config;
        syncLimit();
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
      el.removeEventListener("seeking", seeking);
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

export function useBroadcast(relay: string | null, pass?: string, joined?: Status) {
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
        const data = await r.json().catch(() => null);
        if (controller.signal.aborted) return;
        if (r.status === 403 || r.status === 401 || data?.denied) {
          setState({ state: "unavailable", denied: data?.denied || "expired" });
          controller.abort();
          return;
        }
        if (!r.ok) throw Error();
        const next = broadcastStatus(relay!, data);
        if (!next) throw Error();
        if (next.state === "live") goodUntil = Date.now() + 35000;
        setState(next);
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
    const initial = pass && broadcastStatus(relay, joined);
    if (initial) {
      if (initial.state === "live") goodUntil = Date.now() + 35000;
      setState(initial);
      timer = window.setTimeout(poll, 7000);
    } else void poll();
    return () => { document.removeEventListener("visibilitychange", refresh); controller.abort(); active?.abort(); window.clearTimeout(deadline); window.clearTimeout(timer); };
  }, [relay, pass, joined]);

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
