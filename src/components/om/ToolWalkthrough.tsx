"use client";

import { useEffect, useId, useRef, useState } from "react";
import { CirclePlay, X } from "lucide-react";
import { guides, type GuideId } from "@/lib/training/guides";
import { WalkthroughPlayer } from "./WalkthroughPlayer";

export function ToolWalkthrough({ tool }: { tool: GuideId }) {
  const [open, setOpen] = useState(false);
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
    <button type="button" ref={trigger} className="om-guide-trigger" aria-haspopup="dialog"
      aria-label={`Watch ${name} walkthrough`} onClick={() => setOpen(true)}>
      <CirclePlay aria-hidden="true" size={17} /> {tool === "atlas" ? "Watch Atlas walkthrough" : "Watch walkthrough"}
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
        <WalkthroughPlayer tool={tool} />
      </div>
    </dialog>}
  </>;
}
