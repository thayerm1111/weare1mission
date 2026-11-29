"use client";

import { useEffect, useId, useRef, useState } from "react";
import { CirclePlay, X } from "lucide-react";
import { WalkthroughPlayer } from "@/components/om/WalkthroughPlayer";
import { guideOrder, guides, type GuideId } from "@/lib/training/guides";
import "./tutorials.css";

export function TutorialGallery() {
  const [active, setActive] = useState<GuideId | null>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const heading = useRef<HTMLHeadingElement | null>(null);
  const playerId = useId();
  const titleId = useId();

  useEffect(() => {
    if (active) heading.current?.focus();
    else opener.current?.focus();
  }, [active]);

  return <section className="om-tutorials" aria-labelledby="om-tutorials-title">
    <header>
      <h1 id="om-tutorials-title">Tutorials</h1>
      <p>Choose a walkthrough or jump to a specific step during playback.</p>
    </header>
    {active && <section id={playerId} className="om-guide-inline" aria-labelledby={titleId}
      data-portrait={active === "welcome" || undefined}>
      <div className="om-guide-titlebar">
        <h2 id={titleId} ref={heading} tabIndex={-1}>{guides[active].title} walkthrough</h2>
        <button type="button" className="om-guide-dismiss" aria-label="Close walkthrough" onClick={() => setActive(null)}>
          <X size={20} aria-hidden="true" />
        </button>
      </div>
      <WalkthroughPlayer key={active} tool={active} />
    </section>}
    <ul className="om-guide-grid">
      {guideOrder.map(id => {
        const guide = guides[id];
        const selected = id === active;
        return <li key={id}>
          <button type="button" className="om-guide-card" aria-label={`Watch ${guide.title} walkthrough, ${guide.duration}`}
            aria-pressed={selected} aria-controls={active ? playerId : undefined}
            onClick={event => {
              opener.current = event.currentTarget;
              if (selected) heading.current?.focus();
              else setActive(id);
            }}>
            <span className="om-guide-cover" data-portrait={id === "welcome" || undefined}>
              <img src={guide.poster} alt="" width={640} height={360} loading="lazy" />
              <span className="om-guide-play"><CirclePlay size={30} aria-hidden="true" /></span>
              <span className="om-guide-duration">{guide.duration}</span>
            </span>
            <span className="om-guide-caption"><strong>{guide.title}</strong><span>{guide.description}</span></span>
          </button>
        </li>;
      })}
    </ul>
  </section>;
}
