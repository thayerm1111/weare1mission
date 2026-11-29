"use client";

import { useEffect, useRef, useState } from "react";
import { Play, Radio, RefreshCw } from "lucide-react";
import { StreamChat } from "./StreamChat";
import { BroadcastStudio } from "./BroadcastStudio";

type Broadcast = { state: "checking" | "offline" | "live" | "unavailable"; url?: string };

function LivePlayer({ url, muted }: { url: string; muted: boolean }) {
  const video = useRef<HTMLVideoElement>(null);
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState(false);
  const [needsTap, setNeedsTap] = useState(false);
  useEffect(() => {
    const el = video.current;
    if (!el) return;
    let cancelled = false;
    let release = () => {};
    const failed = () => { if (!cancelled) setError(true); };
    setError(false);
    setNeedsTap(false);
    const start = () => { void el.play().catch(reason => {
      if (!cancelled && reason?.name === "NotAllowedError") setNeedsTap(true);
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
      el.removeEventListener("canplay", start);
      el.removeEventListener("error", failed);
      release();
      el.removeAttribute("src");
      el.load();
    };
  }, [url, retry]);

  return <>
    <video ref={video} autoPlay muted={muted} controls playsInline aria-label="Live broadcast" onPlaying={() => setNeedsTap(false)} onPlay={() => {
      document.querySelectorAll<HTMLVideoElement>("video[data-mission-overview-video]").forEach(overview => overview.pause());
    }} />
    {needsTap && !error && <div className="stream-overlay stream-play-prompt"><button type="button" onClick={() => {
      void video.current?.play().catch(() => setError(true));
    }}><Play size={18} />Watch live</button></div>}
    {error && <div className="stream-overlay"><p>Playback was interrupted.</p><button type="button" onClick={() => setRetry(n => n + 1)}><RefreshCw size={16} /> Retry playback</button></div>}
  </>;
}

export function StreamRoom({ relay, host }: { relay: string | null; host: boolean }) {
  const [state, setState] = useState<Broadcast>({ state: "checking" });
  useEffect(() => {
    if (!relay) { setState({ state: "unavailable" }); return; }
    const controller = new AbortController();
    let timer = 0;
    let deadline = 0;
    let active: AbortController | null = null;
    async function poll() {
      const request = new AbortController();
      active = request;
      deadline = window.setTimeout(() => request.abort(), 7000);
      try {
        const r = await fetch(new URL("/status", relay!), { cache: "no-store", credentials: "omit", signal: request.signal });
        if (!r.ok) throw Error();
        const data = await r.json();
        if (controller.signal.aborted) return;
        if (data.live === true && typeof data.playbackUrl === "string") {
          const url = new URL(data.playbackUrl, relay!);
          if (url.origin !== relay) throw Error();
          setState({ state: "live", url: url.href });
        } else if (data.live === false) {
          setState({ state: "offline" });
        } else throw Error();
      } catch {
        if (!controller.signal.aborted) setState(previous => previous.state === "live" ? previous : { state: "unavailable" });
      } finally {
        window.clearTimeout(deadline);
        if (!controller.signal.aborted) timer = window.setTimeout(poll, 4500);
      }
    }
    void poll();
    return () => { controller.abort(); active?.abort(); window.clearTimeout(deadline); window.clearTimeout(timer); };
  }, [relay]);

  return <>
    <div className="stream-watch-grid"><div className="stream-program">
    <section className="stream-stage" aria-label="Public broadcast">
      {state.state === "live" && state.url ? <LivePlayer url={state.url} muted={host} /> :
        <div className="stream-standby" aria-live="polite">
          <Radio aria-hidden="true" size={34} strokeWidth={1.2} />
          <h2>{state.state === "unavailable" ? "Reconnecting" : state.state === "checking" ? "Checking the desk" : "The desk is offline"}</h2>
          <p>{state.state === "unavailable" ? "Checking the broadcast connection again shortly." : "The broadcast will appear here when the host goes live."}</p>
        </div>}
    </section>
    <div className="stream-caption"><span className={state.state === "live" ? "stream-now" : ""}><i />{state.state === "live" ? "On air" : state.state === "offline" ? "Off air" : "Connecting"}</span><span>Free to watch</span></div>
    </div><StreamChat host={host} /></div>
    {host && <BroadcastStudio enabled={Boolean(relay)} liveElsewhere={state.state === "live"} />}
  </>;
}
