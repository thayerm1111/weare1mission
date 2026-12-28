"use client";

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ArrowRight, Radio, X } from "lucide-react";
import { BroadcastStage, useBroadcast, type Broadcast } from "./BroadcastPlayer";
import "./attendance.css";

type RoomProps = {
  relay: string | null;
  host: boolean;
  children: (state: Broadcast, pass?: string) => ReactNode;
};

const notices: Record<string, string> = {
  remove: "The host removed you. You can join again.",
  meeting: "The host removed you for this call. You can join the next one.",
  permanent: "Access is blocked. Only the host can restore access.",
  expired: "Your connection changed. Please join again.",
  ended: "This call has ended. Thanks for joining.",
  left: "You left the call.",
};

type Admission = { pass: string; live: unknown; playbackUrl: unknown };

function JoinDialog({ notice, join }: { notice: string; join: (admission: Admission) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const el = dialog.current!;
    if (!el.open) {
      el.showModal();
      el.querySelector<HTMLElement>("h2")?.focus({ preventScroll: true });
    }
    return () => el.close();
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const fields = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 12000);
    try {
      const response = await fetch("/api/stream/attendance", {
        method: "POST", cache: "no-store", headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({ action: "join", name: fields.get("name"), email: fields.get("email") }),
      });
      const data = await response.json();
      if (response.ok && !data.denied && typeof data.pass === "string" && data.pass) {
        join({ pass: data.pass, live: data.live, playbackUrl: data.playbackUrl });
      }
      else setError(notices[data.denied] || data.error || "Couldn’t join. Please try again.");
    } catch { setError("Check your connection and try again."); }
    finally { window.clearTimeout(timer); setBusy(false); }
  }

  return <>
    <div className="om-door">
      <button type="button" onClick={() => dialog.current?.showModal()}><Radio size={19} /> Join Call</button>
    </div>
    <dialog ref={dialog} className="om-attend-dialog om-join" aria-labelledby="om-join-title">
      <button className="om-close" aria-label="Close join form" type="button" onClick={() => dialog.current?.close()}><X size={20}/></button>
      <div className="om-call-brand"><Radio size={19} aria-hidden="true"/> One Mission Live</div>
      <h2 id="om-join-title" tabIndex={-1}>Join the call</h2>
      <p>Watch free. No account required.</p>
      {notice && !error && <p role="status">{notices[notice] || notices.expired}</p>}
      <form onSubmit={submit}>
        <label>Full name<input name="name" autoComplete="name" placeholder="First and last name" maxLength={100} required /></label>
        <label>Email address<input name="email" type="email" inputMode="email" autoComplete="email" placeholder="you@example.com" maxLength={254} required /></label>
        <small>One Mission records your name, email and IP address for attendance and moderation for 30 days. Permanent blocks keep these details until unblocked. Chat shows your first name and last initial.</small>
        {error && <p role="alert">{error}</p>}
        <button className="om-admit" type="submit" disabled={busy}>{busy ? "Joining…" : "Join Call"}<ArrowRight size={19}/></button>
      </form>
    </dialog>
  </>;
}

function Joined({ relay, children, admission, exit }: RoomProps & { admission?: Admission; exit: (reason: string) => void }) {
  const pass = admission?.pass;
  const state = useBroadcast(relay, pass, admission);
  useEffect(() => {
    if (state.denied && pass) exit(state.denied);
  }, [state.denied, pass, exit]);

  useEffect(() => {
    if (!pass) return;
    const leave = (event?: PageTransitionEvent) => {
      if (event?.persisted) return;
      void fetch("/api/stream/attendance", {
        method: "POST", keepalive: true, headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "leave", pass }),
      }).catch(() => {});
    };
    window.addEventListener("pagehide", leave);
    return () => window.removeEventListener("pagehide", leave);
  }, [pass]);
  if (state.denied) return pass ? null : <p role="alert">Your host session has expired. Sign in again to manage the call.</p>;
  return children(state, pass);
}

export function StreamAdmission(props: RoomProps) {
  // Deliberately memory-only so a shared device or a new tab must join explicitly.
  const [admission, setAdmission] = useState<Admission>();
  const [notice, setNotice] = useState("");
  if (!props.host && !admission) return <JoinDialog notice={notice} join={setAdmission} />;
  return <Joined {...props} admission={admission} exit={reason => { setNotice(reason); setAdmission(undefined); }} />;
}

const ignorePlayback = () => {};
export function EmbeddedBroadcast({ relay }: { relay: string | null }) {
  return <StreamAdmission relay={relay} host={false}>{state =>
    <BroadcastStage state={state} muted={false} onPlaybackChange={ignorePlayback} />
  }</StreamAdmission>;
}
