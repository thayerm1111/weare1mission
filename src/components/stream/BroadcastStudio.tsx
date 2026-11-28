"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Camera, Mic, MicOff, Monitor, Radio, Square, X } from "lucide-react";

import { ZoomSetup } from "./ZoomSetup";

type Phase = "idle" | "requesting" | "preview" | "connecting" | "sending";

function recordingType() {
  return ["video/webm;codecs=vp8,opus", "video/mp4;codecs=avc1.42E01E,mp4a.40.2", "video/mp4", "video/webm"]
    .find(type => MediaRecorder.isTypeSupported(type));
}

export function BroadcastStudio({ enabled, liveElsewhere }: { enabled: boolean; liveElsewhere: boolean }) {
  const [mode, setMode] = useState<"browser" | "zoom">("browser");
  const [phase, setPhase] = useState<Phase>("idle");
  const [mic, setMic] = useState(true);
  const [note, setNote] = useState("");
  const [screenAvailable, setScreenAvailable] = useState(false);
  const [source, setSource] = useState<"camera" | "screen">("camera");
  const preview = useRef<HTMLVideoElement>(null);
  const generation = useRef(0);
  const feed = useRef<MediaStream | null>(null);
  const socket = useRef<WebSocket | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const deadline = useRef(0);
  const liveAction = useRef(false);

  const release = useCallback(() => {
    generation.current++;
    liveAction.current = false;
    window.clearTimeout(deadline.current);
    const capture = recorder.current;
    const connection = socket.current;
    recorder.current = null;
    socket.current = null;
    if (connection) {
      connection.onopen = null;
      connection.onmessage = null;
      connection.onerror = null;
      connection.onclose = null;
    }
    const close = () => {
      if (connection?.readyState === WebSocket.OPEN) connection.send(JSON.stringify({ type: "end" }));
      connection?.close();
    };
    if (capture && capture.state !== "inactive") {
      capture.onerror = null;
      capture.onstop = close;
      capture.stop(); // Deliver the last dataavailable event before closing the socket.
    } else close();
    feed.current?.getTracks().forEach(track => { track.onended = null; track.stop(); });
    feed.current = null;
    if (preview.current) preview.current.srcObject = null;
  }, []);

  const finish = useCallback((message: string) => {
    release();
    setPhase("idle");
    setNote(message);
  }, [release]);

  useEffect(() => {
    setScreenAvailable(typeof navigator.mediaDevices?.getDisplayMedia === "function");
    const leave = () => finish("Broadcast closed.");
    window.addEventListener("pagehide", leave);
    return () => { window.removeEventListener("pagehide", leave); release(); };
  }, [release, finish]);

  async function prepare(next: "camera" | "screen") {
    if (phase !== "idle" || !enabled) return;
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined" || !recordingType()) {
      setNote("This browser cannot broadcast. Open the studio in a current version of Safari, Chrome or Edge.");
      return;
    }
    const version = ++generation.current;
    const tracks: MediaStreamTrack[] = [];
    const collect = (media: MediaStream) => {
      tracks.push(...media.getTracks());
      if (version !== generation.current) throw Error("Capture cancelled.");
    };
    setNote("");
    setPhase("requesting");
    setSource(next);
    try {
      const video = { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 25, max: 30 } };
      const audio = { echoCancellation: true, noiseSuppression: true };
      if (next === "screen") {
        collect(await navigator.mediaDevices.getDisplayMedia({ video, audio: false }));
        collect(await navigator.mediaDevices.getUserMedia({ audio }));
      } else {
        collect(await navigator.mediaDevices.getUserMedia({ video: { ...video, facingMode: "user" }, audio }));
      }
      const stream = new MediaStream(tracks);
      if (!stream.getVideoTracks().some(track => track.readyState === "live") || !stream.getAudioTracks().some(track => track.readyState === "live")) {
        throw Error("The selected source is unavailable.");
      }
      feed.current = stream;
      tracks.forEach(track => { track.onended = () => finish("Your capture source disconnected. The studio is off air."); });
      if (preview.current) preview.current.srcObject = stream;
      setMic(true);
      setPhase("preview");
    } catch (error) {
      tracks.forEach(track => track.stop());
      if (version !== generation.current) return;
      const denied = error instanceof DOMException && error.name === "NotAllowedError";
      finish(denied ? "Capture permission was declined. Allow the selected source and microphone to preview." : "Could not open the capture source. Check your camera or screen and microphone, then try again.");
    }
  }

  async function goLive() {
    const stream = feed.current;
    if (!stream || liveAction.current || phase !== "preview") return;
    liveAction.current = true;
    const version = generation.current;
    setNote("");
    setPhase("connecting");
    deadline.current = window.setTimeout(() => finish("The broadcast connection timed out. Open a new preview to try again."), 18000);
    try {
      const response = await fetch("/api/stream/publish", { method: "POST", cache: "no-store" });
      const result = await response.json();
      if (version !== generation.current) return;
      if (!response.ok) throw Error(result.error || "Could not open the broadcast connection.");
      const ws = new WebSocket(result.ingestUrl);
      socket.current = ws;
      ws.onopen = () => ws.send(JSON.stringify({ type: "auth", token: result.token }));
      ws.onerror = () => finish("The connection to the broadcast server failed.");
      ws.onclose = () => finish("The broadcast connection closed. The studio is off air.");
      ws.onmessage = event => {
        if (version !== generation.current) return;
        try {
          const message = JSON.parse(event.data);
          if (message.type === "error") {
            finish(typeof message.message === "string" ? message.message : "The broadcast server could not accept the stream.");
            return;
          }
          if (message.type !== "ready" || recorder.current) return;
          window.clearTimeout(deadline.current);
          const capture = new MediaRecorder(stream, { mimeType: recordingType(), videoBitsPerSecond: 2200000, audioBitsPerSecond: 96000 });
          recorder.current = capture;
          capture.ondataavailable = ({ data }) => {
            if (ws.readyState !== WebSocket.OPEN || !data.size) return;
            if (data.size >= 8 * 1024 * 1024 || ws.bufferedAmount > 8 * 1024 * 1024) {
              if (version === generation.current) finish("Your connection could not keep up. The broadcast has stopped.");
              return;
            }
            ws.send(data);
          };
          capture.onerror = () => finish("The browser stopped recording. Open a new preview to try again.");
          capture.onstop = () => { if (version === generation.current) finish("The browser ended the capture."); };
          capture.start(600);
          setPhase("sending");
        } catch {
          finish("The browser could not start broadcasting this source.");
        }
      };
    } catch (error) {
      if (version === generation.current) finish(error instanceof Error ? error.message : "The broadcast connection failed.");
    }
  }

  function toggleMic() {
    const next = !mic;
    feed.current?.getAudioTracks().forEach(track => { track.enabled = next; });
    setMic(next);
  }

  const hasPreview = phase === "preview" || phase === "connecting" || phase === "sending";
  let studioStatus = "Host only";
  if (hasPreview) studioStatus = "Private preview";
  if (phase === "sending") studioStatus = liveElsewhere ? "On air" : "Starting broadcast";
  let feedback = note;
  if (!feedback) {
    if (!enabled) feedback = "The studio connection is unavailable.";
    else if (liveElsewhere && phase !== "sending") feedback = "A broadcast is already on air.";
    else if (phase === "sending" && !liveElsewhere) feedback = "Sending your feed. The public player will appear after the first segment.";
  }

  return <section className="stream-studio" aria-label="Host studio">
    <div className="studio-head"><h2>Host studio</h2><span>{studioStatus}</span></div>
    <div className="studio-mode" role="group" aria-label="Broadcast source">
      <button type="button" aria-pressed={mode === "browser"} disabled={phase !== "idle"} onClick={() => setMode("browser")}>Browser</button>
      <button type="button" aria-pressed={mode === "zoom"} disabled={phase !== "idle"} onClick={() => setMode("zoom")}>Zoom</button>
    </div>
    {mode === "zoom" ? <ZoomSetup /> : <>
      {!hasPreview && <p>Preview your camera or share a screen with your microphone.</p>}
      <video ref={preview} className="studio-preview" hidden={!hasPreview} muted autoPlay playsInline aria-label={source === "screen" ? "Your shared screen preview" : "Your camera preview"} />
      <div className="studio-actions">
        {phase === "idle" && <>
          <button disabled={!enabled || liveElsewhere} onClick={() => void prepare("camera")}><Camera size={17} />Preview camera</button>
          {screenAvailable && <button disabled={!enabled || liveElsewhere} onClick={() => void prepare("screen")}><Monitor size={17} />Share screen</button>}
        </>}
        {hasPreview && <button onClick={toggleMic} aria-pressed={!mic}>{mic ? <Mic size={17} /> : <MicOff size={17} />}{mic ? "Mute mic" : "Unmute mic"}</button>}
        {phase === "preview" && <button className="studio-live" disabled={liveElsewhere} onClick={() => void goLive()}><Radio size={17} />Go live</button>}
        {phase === "requesting" && <span>Waiting for capture permission…</span>}
        {phase === "connecting" && <span>Connecting…</span>}
        {phase !== "idle" && <button onClick={() => finish(phase === "sending" ? "Broadcast ended." : "Preview closed.")}>
          {phase === "sending" ? <Square size={15} /> : <X size={17} />}{phase === "sending" ? "End broadcast" : "Cancel"}
        </button>}
      </div>
      <p className="studio-feedback" role="status">{feedback}</p>
    </>}
  </section>;
}
