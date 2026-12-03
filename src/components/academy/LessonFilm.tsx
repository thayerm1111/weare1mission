"use client";

import { useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { Captions, Pause, Play, RotateCcw } from "lucide-react";
import { academyTime, type AcademyLesson, type AcademyMedia } from "@/lib/training/academy";
import type { LessonProgress } from "@/lib/training/academy-progress";
import type { FilmActivity } from "./useAcademyLearning";

export function LessonFilm({ lesson, film, viewerCode, progress, active, playRequest, onProgress, onActivity }: {
  lesson: AcademyLesson;
  film?: AcademyMedia;
  viewerCode?: string;
  progress: LessonProgress;
  active: boolean;
  playRequest: number;
  onProgress: (update: Partial<LessonProgress>) => void;
  onActivity?: (activity: FilmActivity) => void;
}) {
  const player = useRef<HTMLVideoElement>(null);
  const initialized = useRef(false);
  const lastSaved = useRef(0);
  const handledPlayRequest = useRef(0);
  const onProgressRef = useRef(onProgress);
  onProgressRef.current = onProgress;
  const onActivityRef = useRef(onActivity);
  onActivityRef.current = onActivity;
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [chapter, setChapter] = useState(0);

  useEffect(() => {
    const video = player.current;
    const save = () => {
      if (initialized.current && video && Number.isFinite(video.currentTime)) onProgressRef.current({ position: video.currentTime });
    };
    const endVisit = () => {
      save();
      if (initialized.current && video) onActivityRef.current?.({ position: video.currentTime, playing: false });
    };
    const onVisibility = () => { if (document.visibilityState === "hidden") endVisit(); };
    window.addEventListener("pagehide", endVisit);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", endVisit);
      document.removeEventListener("visibilitychange", onVisibility);
      save();
      if (video && initialized.current) onActivityRef.current?.({ position: video.currentTime, playing: false });
      video?.pause();
    };
  }, []);

  useEffect(() => { if (!active) player.current?.pause(); }, [active]);
  useEffect(() => {
    if (!active || playRequest <= handledPlayRequest.current) return;
    handledPlayRequest.current = playRequest;
    void player.current?.play().catch(() => { /* Native controls remain available when autoplay is blocked. */ });
  }, [active, playRequest]);

  function savePosition(video: HTMLVideoElement, force = false) {
    if (!initialized.current || !Number.isFinite(video.currentTime)) return;
    const now = Date.now();
    if (force || now - lastSaved.current > 4000) {
      lastSaved.current = now;
      onProgressRef.current({ position: video.currentTime });
    }
  }

  if (!film) return <p className="academy-unavailable" role="status">This lesson is being prepared.</p>;

  return <div className="academy-film" data-orientation={film.aspectRatio === "16/9" ? "landscape" : "portrait"}>
    <div className="academy-video-frame" style={{ "--academy-aspect": film.aspectRatio || "9/16" } as CSSProperties}>
      <video ref={player} className="academy-video" src={film.src} poster={film.poster} controls controlsList="nodownload" playsInline preload="metadata"
        aria-label={`${lesson.title} video lesson`}
        onLoadedMetadata={(event) => {
          const video = event.currentTarget;
          if (!initialized.current && progress.position > 0 && progress.position < video.duration - 2) video.currentTime = progress.position;
          initialized.current = true;
          setLoaded(true);
          setFailed(false);
        }}
        onTimeUpdate={(event) => {
          const video = event.currentTarget;
          const selected = film.chapters.reduce((value, item, index) => item.start <= video.currentTime ? index : value, 0);
          setChapter((before) => before === selected ? before : selected);
          savePosition(video);
          if (!video.seeking && !video.paused) onActivityRef.current?.({ position: video.currentTime, playing: true });
        }}
        onPlay={(event) => { setPlaying(true); onActivityRef.current?.({ position: event.currentTarget.currentTime, playing: true }); }}
        onPause={(event) => { setPlaying(false); savePosition(event.currentTarget, true); onActivityRef.current?.({ position: event.currentTarget.currentTime, playing: false }); }}
        onSeeked={(event) => { savePosition(event.currentTarget, true); onActivityRef.current?.({ position: event.currentTarget.currentTime, playing: !event.currentTarget.paused, seeking: true }); }}
        onEnded={(event) => {
          setPlaying(false);
          if (initialized.current) onProgressRef.current({ position: event.currentTarget.duration, watched: true });
          onActivityRef.current?.({ position: event.currentTarget.duration, playing: false, ended: true });
        }}
        onError={() => { initialized.current = false; setFailed(true); setLoaded(false); setPlaying(false); }}>
        {film.captions ? <track kind="captions" src={film.captions} srcLang="en" label="English" /> : null}
        Your browser does not support this video. Please use a current browser to watch this lesson on One Mission.
      </video>
      <span className="academy-watermark" aria-hidden="true">ONE MISSION{viewerCode ? ` · ${viewerCode}` : " · ACADEMY"}</span>
      {failed ? <div className="academy-video-error" role="status"><p>The video couldn’t load.</p>
        <button type="button" onClick={() => { initialized.current = false; setFailed(false); player.current?.load(); }}><RotateCcw size={16} aria-hidden="true" />Try again</button>
      </div> : null}
    </div>
    <div className="academy-watch-guide">
      <div className="academy-watch-guide-heading"><div><p className="academy-eyebrow">A few minutes. One clear skill.</p><h3>Inside this lesson</h3></div>
        <button type="button" className="academy-film-play" disabled={failed} onClick={() => {
          if (playing) player.current?.pause();
          else {
            const video = player.current;
            if (!video) return;
            if (video.ended || (Number.isFinite(video.duration) && video.currentTime >= video.duration)) video.currentTime = 0;
            void video.play().catch(() => { /* The browser's native controls remain available. */ });
          }
        }}>{playing ? <Pause size={15} aria-hidden="true" /> : <Play size={15} aria-hidden="true" />}{playing ? "Pause" : progress.position > 0 && progress.position < film.duration - 1 ? "Resume" : progress.watched ? "Replay" : "Play lesson"}</button>
      </div>
      <nav className="academy-chapters" aria-label="Lesson chapters">
        {film.chapters.map((item, index) => <button key={`${item.start}-${item.title}`} type="button" disabled={!loaded}
          aria-current={chapter === index ? "true" : undefined} onClick={() => {
            if (!player.current) return;
            player.current.currentTime = item.start;
            void player.current.play().catch(() => { /* Native controls remain available. */ });
          }}><span className="academy-chapter-time">{academyTime(item.start)}</span><strong>{item.title}</strong>{chapter === index && playing ? <span className="academy-playing-indicator" aria-label="Playing"><i /><i /><i /></span> : null}</button>)}
      </nav>
      {film.captions ? <p className="academy-caption-note"><Captions size={17} aria-hidden="true" />English captions included</p> : null}
      <p className="academy-player-tip">Pause, rewind, or jump to a chapter. Go at your own pace.</p>
    </div>
  </div>;
}
