"use client";

import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { ArrowRight, ArrowUpRight, Check, ClipboardCheck, Copy, Layers3, Play, Radio, RefreshCw } from "lucide-react";
import { MISSION_OVERVIEW } from "@/lib/mission-overview";
import "./mission-overview.css";

type Props = { member?: boolean; compact?: boolean };

export function MissionOverview({ member = false, compact = false }: Props) {
  const id = useId();
  const video = useRef<HTMLVideoElement>(null);
  const playOverview = useRef<(() => void) | null>(null);
  const [started, setStarted] = useState(false);
  const [error, setError] = useState(false);
  const [needsPlay, setNeedsPlay] = useState(false);
  const [retry, setRetry] = useState(0);
  const [returnToBroadcast, setReturnToBroadcast] = useState(false);
  const [copied, setCopied] = useState(false);
  const [shareError, setShareError] = useState(false);
  const [referral, setReferral] = useState("");

  useEffect(() => {
    const value = new URLSearchParams(window.location.search).get("ref");
    if (value) setReferral("?" + new URLSearchParams({ ref: value }).toString());
  }, []);

  useEffect(() => {
    const el = video.current;
    if (!el || !started) return;
    let cancelled = false;
    let hasPlayed = false;
    let release = () => {};
    let startupTimeout: ReturnType<typeof setTimeout> | undefined;
    const clearStartupTimeout = () => {
      clearTimeout(startupTimeout);
      startupTimeout = undefined;
    };
    const cleanup = () => {
      if (cancelled) return;
      cancelled = true;
      clearStartupTimeout();
      if (playOverview.current === play) playOverview.current = null;
      el.removeEventListener("canplay", play);
      el.removeEventListener("playing", playing);
      el.removeEventListener("error", failed);
      release();
      el.removeAttribute("src");
      el.load();
    };
    const failed = () => {
      if (cancelled) return;
      cleanup();
      setNeedsPlay(false);
      setError(true);
    };
    const playing = () => {
      if (cancelled) return;
      hasPlayed = true;
      clearStartupTimeout();
    };
    // Bound initial loading only; a viewer's later pause must not reset playback.
    const watchStartup = () => {
      if (!cancelled && !hasPlayed && startupTimeout === undefined) {
        startupTimeout = setTimeout(failed, 25_000);
      }
    };
    const play = () => {
      if (cancelled) return;
      watchStartup();
      void el.play().then(playing).catch(reason => {
        if (!cancelled) {
          if (reason?.name === "NotAllowedError") {
            clearStartupTimeout();
            setNeedsPlay(true);
          } else if (reason?.name !== "AbortError") failed();
        }
      });
    };
    playOverview.current = play;
    setError(false);
    setNeedsPlay(false);
    watchStartup();
    el.addEventListener("canplay", play, { once: true });
    el.addEventListener("playing", playing);
    el.addEventListener("error", failed);
    import("hls.js").then(({ default: Hls }) => {
      if (cancelled) return;
      if (Hls.isSupported()) {
        const hls = new Hls({ backBufferLength: 30, maxBufferLength: 30 });
        release = () => hls.destroy();
        hls.on(Hls.Events.ERROR, (_, data) => { if (data.fatal) failed(); });
        hls.loadSource(MISSION_OVERVIEW.source);
        hls.attachMedia(el);
      } else if (el.canPlayType("application/vnd.apple.mpegurl")) {
        el.src = MISSION_OVERVIEW.source;
        // The deliberate play click must start native loading; preload="none"
        // cannot reach canplay on its own.
        el.load();
        play();
      } else failed();
    }).catch(failed);
    return cleanup;
  }, [started, retry]);

  function pauseBroadcast() {
    const live = document.querySelector<HTMLVideoElement>('video[aria-label="Live broadcast"]');
    if (live && !live.paused) { live.pause(); setReturnToBroadcast(true); }
    setNeedsPlay(false);
  }

  function resumeBroadcast() {
    video.current?.pause();
    const live = document.querySelector<HTMLVideoElement>('video[aria-label="Live broadcast"]');
    if (live) void live.play().catch(() => {});
    const stage = document.querySelector<HTMLElement>(".stream-stage");
    stage?.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "center" });
    setReturnToBroadcast(false);
  }

  async function shareOverview() {
    try {
      await navigator.clipboard.writeText(window.location.origin + MISSION_OVERVIEW.publicPath + referral);
      setCopied(true);
      setShareError(false);
    } catch { setShareError(true); }
  }

  const overviewPath = (member ? "/portal/one-mission" : MISSION_OVERVIEW.publicPath) + referral;
  const Heading = compact ? "h2" : "h1";

  return <section className={"mission-overview" + (compact ? " mission-overview--compact" : " mission-overview--page")} aria-labelledby={id + "-title"}>
    <div className="mission-overview-heading">
      <div>
        <p className="mission-overview-eyebrow">ONE MISSION <span aria-hidden="true">/</span> THE OVERVIEW</p>
        <Heading id={id + "-title"}>{compact ? <>Meet the <span>movement.</span></> : <>Discover <span>One Mission.</span></>}</Heading>
        <p className="mission-overview-description">The vision, the platform, the possibilities. With Matthew Thayer.</p>
      </div>
      {!compact && <button type="button" className="mission-overview-share" onClick={shareOverview}>
        {copied ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}{copied ? "Link copied" : "Share overview"}
      </button>}
    </div>

    <div className="mission-overview-feature">
      <div className="mission-overview-player">
        <video ref={video} poster={MISSION_OVERVIEW.poster} preload={started ? "auto" : "none"} controls={started} playsInline
          aria-label="One Mission overview with Matthew Thayer" data-mission-overview-video
          onPlay={pauseBroadcast} />
        {!started && <button type="button" className="mission-overview-cover" onClick={() => setStarted(true)} aria-label="Play the One Mission overview, 15 minutes 5 seconds">
          <span className="mission-overview-play"><Play size={26} fill="currentColor" strokeWidth={1.5} aria-hidden="true" /></span>
          <span className="mission-overview-cover-bottom"><span>Watch the overview</span><span>{MISSION_OVERVIEW.duration}</span></span>
        </button>}
        {started && (error || needsPlay) && <div className="mission-overview-player-message" role={error ? "alert" : undefined}>
          {error && <p>The video couldn’t load. Please try again.</p>}
          <button type="button" onClick={() => {
            if (error) setRetry(value => value + 1);
            else playOverview.current?.();
          }}>{error ? <RefreshCw size={17} aria-hidden="true" /> : <Play size={17} aria-hidden="true" />}{error ? "Retry video" : "Play overview"}</button>
        </div>}
      </div>
      <div className="mission-overview-caption"><span>Matthew Thayer <i aria-hidden="true" /> ConeqtX &amp; One Mission</span>
        {compact ? <Link href={overviewPath}>Explore One Mission <ArrowRight size={15} aria-hidden="true" /></Link> : <span>Free to watch</span>}
      </div>
      {compact && returnToBroadcast && <button className="mission-overview-return" type="button" onClick={resumeBroadcast}><Radio size={15} aria-hidden="true" />Return to live</button>}
    </div>

    {!compact && <>
      <div className="mission-overview-paths">
        <section className="mission-overview-path" aria-labelledby={id + "-onboarding"}>
          <ClipboardCheck className="mission-overview-path-icon" size={24} strokeWidth={1.4} aria-hidden="true" />
          <h2 id={id + "-onboarding"}>Join One Mission.</h2>
          <p>Fill out the member onboarding form to request access to One Mission.</p>
          <Link className="mission-overview-primary" href={"/signup" + referral}>Complete member onboarding <ArrowRight size={17} aria-hidden="true" /></Link>
        </section>
        <section className="mission-overview-path" aria-labelledby={id + "-platform"}>
          <Layers3 className="mission-overview-path-icon" size={24} strokeWidth={1.4} aria-hidden="true" />
          <h2 id={id + "-platform"}>Explore ConeqtX.</h2>
          <p>Visit ConeqtX to see the platform and explore what it offers.</p>
          <a className="mission-overview-secondary" href="https://coneqtx.com" target="_blank" rel="noopener noreferrer" aria-label="View ConeqtX platform (opens in a new tab)">View ConeqtX platform <ArrowUpRight size={17} aria-hidden="true" /></a>
        </section>
      </div>
      <p className="mission-overview-share-status" role="status">{shareError ? "You can copy this page’s address to share the overview." : copied ? "The public overview link is ready to share." : ""}</p>
    </>}
  </section>;
}
