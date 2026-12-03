"use client";

import { useEffect, useRef, useState } from "react";
import { guides, type GuideId } from "@/lib/training/guides";
import "./tool-walkthrough.css";

export function WalkthroughPlayer({ tool }: { tool: GuideId }) {
  const guide = guides[tool];
  const player = useRef<HTMLVideoElement>(null);
  const [failed, setFailed] = useState(false);
  const [canSeek, setCanSeek] = useState(false);

  useEffect(() => {
    const video = player.current;
    return () => { if (video && !video.isConnected) video.pause(); };
  }, []);

  return <>
    <video className="om-guide-video" ref={player} controls controlsList="nodownload" playsInline autoPlay preload="metadata" poster={guide.poster}
      aria-label={guide.title + " walkthrough"} src={guide.video}
      onLoadedMetadata={() => setCanSeek(true)} onError={() => setFailed(true)}>
      <track kind="captions" src={guide.captions} srcLang="en" label="English" />
    </video>
    {!failed && <label className="om-guide-chapters">
      <span>Chapters</span>
      <select aria-label={`Jump to a step in the ${guide.title} walkthrough`} value="" disabled={!canSeek}
        onChange={event => { if (event.target.value && player.current) player.current.currentTime = Number(event.target.value); }}>
        <option value="" disabled>Jump to a step</option>
        {guide.chapters.map(chapter => <option key={chapter.start} value={chapter.start}>{chapter.title}</option>)}
      </select>
    </label>}
    {failed && <p className="om-guide-error" role="status">The player couldn’t load. <button type="button" onClick={() => { setFailed(false); player.current?.load(); }}>Try again</button></p>}
  </>;
}
