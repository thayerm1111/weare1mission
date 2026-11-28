"use client";

import { useEffect, useId, useRef, useState } from "react";
import { CirclePlay, X } from "lucide-react";
import chapters from "@/lib/training/tool-chapters.json";
import "./tool-walkthrough.css";

const tools = {
  atlas: "Atlas",
  genx: "GenX",
  strata: "Strata",
  nitrous: "Nitrous",
  plays: "OM AI Plays",
} as const;

type Tool = keyof typeof tools;

export function ToolWalkthrough({ tool }: { tool: Tool }) {
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  const [canSeek, setCanSeek] = useState(false);
  const player = useRef<HTMLVideoElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const path = "/videos/tool-guides/" + tool + "-v1";
  const name = tools[tool];

  useEffect(() => {
    if (!open || !dialog.current) return;
    const node = dialog.current;
    node.showModal();
    return () => {
      node.close();
      trigger.current?.focus({ preventScroll: true });
    };
  }, [open]);

  return <>
    <button type="button" ref={trigger} className="om-guide-trigger" aria-haspopup="dialog"
      aria-label={`Watch ${name} walkthrough`} onClick={() => { setFailed(false); setCanSeek(false); setOpen(true); }}>
      <CirclePlay aria-hidden="true" size={17} /> {tool === "atlas" ? "Watch Atlas walkthrough" : "Watch walkthrough"}
    </button>
    {open && <dialog ref={dialog} className="om-guide-dialog" aria-labelledby={titleId}
      onCancel={(event) => { event.preventDefault(); setOpen(false); }}
      onClick={(event) => { if (event.target === event.currentTarget) setOpen(false); }}>
      <div className="om-guide-content">
        <div className="om-guide-titlebar">
          <h2 id={titleId}>{name} walkthrough</h2>
          <button type="button" className="om-guide-dismiss" aria-label="Close walkthrough" onClick={() => setOpen(false)}>
            <X aria-hidden="true" size={20}/>
          </button>
        </div>
        <video ref={player} controls playsInline autoPlay preload="metadata" poster={path + ".webp"} aria-label={name + " walkthrough"}
          src={path + ".mp4"} onLoadedMetadata={() => setCanSeek(true)} onError={() => setFailed(true)}>
          <track kind="captions" src={path + ".vtt"} srcLang="en" label="English" />
        </video>
        {!failed && <label className="om-guide-chapters">
          <span>Chapters</span>
          <select aria-label={`Jump to a step in the ${name} walkthrough`} value="" disabled={!canSeek}
            onChange={(event) => { if (event.target.value && player.current) player.current.currentTime = Number(event.target.value); }}>
            <option value="" disabled>Jump to a step</option>
            {chapters[tool].map(chapter => <option key={chapter.start} value={chapter.start}>{chapter.title}</option>)}
          </select>
        </label>}
        {failed && <p className="om-guide-error" role="status">The player couldn’t load. <a href={path + ".mp4"}>Open the video file</a></p>}
      </div>
    </dialog>}
  </>;
}
