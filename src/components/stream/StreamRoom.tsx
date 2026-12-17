"use client";

import { Component, useCallback, useEffect, useState, type ReactNode } from "react";
import { Share2 } from "lucide-react";
import { BroadcastStage, type Broadcast } from "./BroadcastPlayer";
import { StreamAdmission } from "./StreamAdmission";
import { Attendees } from "./Attendees";
import { StreamChat } from "./StreamChat";
import { BroadcastStudio } from "./BroadcastStudio";
import { StreamViewerCount } from "./StreamViewerCount";
import { StreamLiveIdeas } from "./StreamLiveIdeas";
import type { ManualAccess } from "@/lib/stream-manual-access";
import { VerifyCallEmail } from "./VerifyCallEmail";
import { PersonalCallComposer } from "./PersonalCallComposer";

// Optional realtime features may be unavailable in restricted in-app browsers.
// A failure in one widget must never unmount or restart the video.
class StreamWidget extends Component<{ children: ReactNode; fallback?: ReactNode }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? this.props.fallback ?? null : this.props.children; }
}

// Never copy a host's portal URL, referral parameters or account details.
const guestLink = "https://weare1mission.com/stream?watch=1";

function ShareStream() {
  const [status, setStatus] = useState<"ready" | "copied" | "manual">("ready");
  useEffect(() => {
    if (status !== "copied") return;
    const timer = window.setTimeout(() => setStatus("ready"), 3000);
    return () => window.clearTimeout(timer);
  }, [status]);
  async function share() {
    if (navigator.share) {
      try {
        await navigator.share({ title: "One Mission Live", url: guestLink });
        return;
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") return;
      }
    }
    try {
      await navigator.clipboard.writeText(guestLink);
      setStatus("copied");
    } catch { setStatus("manual"); }
  }
  if (status === "manual") return <input aria-label="Public stream link" className="stream-share-link"
    readOnly value={guestLink} onFocus={e => e.currentTarget.select()} />;
  return <button type="button" className="stream-share" onClick={() => void share()}>
    <Share2 size={15} aria-hidden="true" /><span aria-live="polite">{status === "copied" ? "Guest link copied" : "Share stream"}</span>
  </button>;
}

export function StreamRoom({ relay, host, manualAccess }: { relay: string | null; host: boolean; manualAccess: ManualAccess }) {
  return <StreamAdmission host={host} relay={relay}>{(state, pass) =>
    <RoomContent state={state} pass={pass} relay={relay} host={host} manualAccess={manualAccess} />
  }</StreamAdmission>;
}

function RoomContent({ relay, host, manualAccess, state, pass }: {
  relay: string | null; host: boolean; manualAccess: ManualAccess; state: Broadcast; pass?: string;
}) {
  const [playingUrl, setPlayingUrl] = useState<string | null>(null);
  const playbackChanged = useCallback((url: string, playing: boolean) => {
    setPlayingUrl(previous => playing ? url : previous === url ? null : previous);
  }, []);

  return <>
    <div className="stream-watch-grid"><div className="stream-program">
    <BroadcastStage state={state} muted={host} onPlaybackChange={playbackChanged} />
    <div className="stream-caption"><div className="stream-caption-meta">
      <span className={`stream-status${state.state === "live" ? " stream-now" : ""}`}><i />{state.state === "live" ? "On air" : state.state === "offline" ? "Off air" : "Connecting"}</span>
      <StreamWidget><StreamViewerCount playbackUrl={state.url} live={state.state === "live"} watching={!host && playingUrl === state.url} viewed={state.state === "live" && playingUrl === state.url} /></StreamWidget>
    </div><div className="om-call-tools">
      {host && <StreamWidget><Attendees /></StreamWidget>}
      <ShareStream />
    </div></div>
    {manualAccess === "verify" && <VerifyCallEmail />}
    {manualAccess === "send" && <PersonalCallComposer live={state.state === "live"} />}
    <StreamWidget fallback={<p role="status">Live trade ideas are unavailable in this browser.</p>}>
      <StreamLiveIdeas playbackUrl={state.url} live={state.state === "live"} host={host} />
    </StreamWidget>
    </div>
    <StreamWidget fallback={<p role="status">Chat is unavailable. You can still watch the stream.</p>}>
      <StreamChat host={host} pass={pass} />
    </StreamWidget></div>
    {host && <BroadcastStudio enabled={Boolean(relay)} liveElsewhere={state.state === "live"} />}
  </>;
}
