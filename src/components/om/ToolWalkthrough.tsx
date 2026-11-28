"use client";

import { useEffect, useId, useRef, useState } from "react";
import { CirclePlay, X } from "lucide-react";
import { guides, type GuideId } from "@/lib/training/guides";
import "./tool-walkthrough.css";

export function ToolWalkthrough({ tool, card = false }: { tool: GuideId; card?: boolean }) {
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  const [canSeek, setCanSeek] = useState(false);
  const player = useRef<HTMLVideoElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const guide = guides[tool];
  const name = guide.title;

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
    <button type="button" ref={trigger} className={card ? "om-guide-card" : "om-guide-trigger"} aria-haspopup="dialog"
      aria-label={`Watch ${name} walkthrough`} onClick={() => { setFailed(false); setCanSeek(false); setOpen(true); }}>
      {card ? <>
        <span className="om-guide-cover" data-portrait={tool === "welcome" || undefined}>
          <img src={guide.poster} alt="" width={640} height={360} loading="lazy" />
          <span className="om-guide-play"><CirclePlay size={30} aria-hidden="true" /></span>
          <span className="om-guide-duration">{guide.duration}</span>
        </span>
        <span className="om-guide-caption"><strong>{name}</strong><span>{guide.description}</span></span>
      </> : <><CirclePlay aria-hidden="true" size={17} /> {tool === "atlas" ? "Watch Atlas walkthrough" : "Watch walkthrough"}</>}
    </button>
    {open && <dialog ref={dialog} className="om-guide-dialog" data-portrait={tool === "welcome" || undefined} aria-labelledby={titleId}
      onCancel={(event) => { event.preventDefault(); setOpen(false); }}
      onClick={(event) => { if (event.target === event.currentTarget) setOpen(false); }}>
      <div className="om-guide-content">
        <div className="om-guide-titlebar">
          <h2 id={titleId}>{name} walkthrough</h2>
          <button type="button" className="om-guide-dismiss" aria-label="Close walkthrough" onClick={() => setOpen(false)}>
            <X aria-hidden="true" size={20}/>
          </button>
        </div>
        <video ref={player} controls playsInline autoPlay preload="metadata" poster={guide.poster} aria-label={name + " walkthrough"}
          src={guide.video} onLoadedMetadata={() => setCanSeek(true)} onError={() => setFailed(true)}>
          <track kind="captions" src={guide.captions} srcLang="en" label="English" />
        </video>
        {!failed && <label className="om-guide-chapters">
          <span>Chapters</span>
          <select aria-label={`Jump to a step in the ${name} walkthrough`} value="" disabled={!canSeek}
            onChange={(event) => { if (event.target.value && player.current) player.current.currentTime = Number(event.target.value); }}>
            <option value="" disabled>Jump to a step</option>
            {guide.chapters.map(chapter => <option key={chapter.start} value={chapter.start}>{chapter.title}</option>)}
          </select>
        </label>}
        {failed && <p className="om-guide-error" role="status">The player couldn’t load. <a href={guide.video}>Open the video file</a></p>}
      </div>
    </dialog>}
  </>;
}
