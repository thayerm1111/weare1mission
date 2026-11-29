"use client";

import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { ArrowRight, BookOpen, Check, ChevronRight, Copy, Layers3, Play, Radio, RefreshCw, Users, X } from "lucide-react";
import { MISSION_OVERVIEW } from "@/lib/mission-overview";
import "./mission-overview.css";

type Props = { member?: boolean; compact?: boolean };

export function MissionOverview({ member = false, compact = false }: Props) {
  const id = useId();
  const video = useRef<HTMLVideoElement>(null);
  const [started, setStarted] = useState(false);
  const [error, setError] = useState(false);
  const [needsPlay, setNeedsPlay] = useState(false);
  const [retry, setRetry] = useState(0);
  const [joinOpen, setJoinOpen] = useState(false);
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
    let release = () => {};
    const failed = () => { if (!cancelled) setError(true); };
    const play = () => {
      void el.play().catch(reason => {
        if (!cancelled) {
          if (reason?.name === "NotAllowedError") setNeedsPlay(true);
          else if (reason?.name !== "AbortError") setError(true);
        }
      });
    };
    setError(false);
    setNeedsPlay(false);
    el.addEventListener("canplay", play, { once: true });
    import("hls.js").then(({ default: Hls }) => {
      if (cancelled) return;
      if (Hls.isSupported()) {
        const hls = new Hls({ backBufferLength: 30, maxBufferLength: 30 });
        release = () => hls.destroy();
        hls.on(Hls.Events.ERROR, (_, data) => { if (data.fatal) failed(); });
        hls.loadSource(MISSION_OVERVIEW.source);
        hls.attachMedia(el);
      } else if (el.canPlayType("application/vnd.apple.mpegurl")) {
        el.addEventListener("error", failed);
        el.src = MISSION_OVERVIEW.source;
        // The deliberate play click must start native loading; preload="none"
        // cannot reach canplay on its own.
        el.load();
        play();
      } else failed();
    }).catch(failed);
    return () => {
      cancelled = true;
      el.removeEventListener("canplay", play);
      el.removeEventListener("error", failed);
      release();
      el.removeAttribute("src");
      el.load();
    };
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
  const tutorialsPath = member ? "/portal/tutorials" : "/tutorials";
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
            else void video.current?.play().catch(() => setError(true));
          }}>{error ? <RefreshCw size={17} aria-hidden="true" /> : <Play size={17} aria-hidden="true" />}{error ? "Retry video" : "Play overview"}</button>
        </div>}
      </div>
      <div className="mission-overview-caption"><span>Matthew Thayer <i aria-hidden="true" /> ConeqtX &amp; One Mission</span>
        {compact ? <Link href={overviewPath}>Explore One Mission <ArrowRight size={15} aria-hidden="true" /></Link> : <span>Free to watch</span>}
      </div>
      {compact && returnToBroadcast && <button className="mission-overview-return" type="button" onClick={resumeBroadcast}><Radio size={15} aria-hidden="true" />Return to live</button>}
    </div>

    {!compact && <>
      <div className="mission-overview-topics" aria-label="Inside the overview">
        <div><BookOpen size={20} strokeWidth={1.4} aria-hidden="true" /><span><strong>Learn.</strong><span>Explore the education.</span></span></div>
        <div><Layers3 size={20} strokeWidth={1.4} aria-hidden="true" /><span><strong>Discover.</strong><span>See the platform.</span></span></div>
        <div><Users size={20} strokeWidth={1.4} aria-hidden="true" /><span><strong>Connect.</strong><span>Get to know the movement.</span></span></div>
      </div>
      <div className="mission-overview-next">
        <div><p className="mission-overview-eyebrow">YOUR NEXT MOVE</p><h2>Be part of One Mission.</h2><p>Watch the overview. Explore the tools. Find your next step.</p></div>
        <div className="mission-overview-actions">
          <button type="button" className="mission-overview-primary" onClick={() => setJoinOpen(value => !value)} aria-expanded={joinOpen} aria-controls={id + "-join"}>Get started <ArrowRight size={17} aria-hidden="true" /></button>
          <Link href={tutorialsPath + referral}>Explore the tools <ChevronRight size={16} aria-hidden="true" /></Link>
        </div>
      </div>
      {joinOpen && <div id={id + "-join"} className="mission-overview-join">
        <button className="mission-overview-join-close" type="button" onClick={() => setJoinOpen(false)} aria-label="Close getting started details"><X size={18} aria-hidden="true" /></button>
        <h3>Your next step.</h3>
        <p>Connect with the person who invited you to explore ConeqtX membership and getting started with One Mission.</p>
        {member ? <Link href="/start-here">Open member onboarding <ArrowRight size={16} aria-hidden="true" /></Link> : <><p className="mission-overview-existing">Already a ConeqtX member?</p><Link href={"/signup" + referral}>Request One Mission access <ArrowRight size={16} aria-hidden="true" /></Link></>}
      </div>}
      <p className="mission-overview-share-status" role="status">{shareError ? "You can copy this page’s address to share the overview." : copied ? "The public overview link is ready to share." : ""}</p>
    </>}
  </section>;
}
