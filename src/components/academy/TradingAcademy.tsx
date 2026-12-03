"use client";

import { useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { ArrowRight, Check, CheckCircle2, ChevronDown, ExternalLink, Play, RotateCcw } from "lucide-react";
import { academyLessons, academyMedia, academyTime, type AcademyLesson, type AcademyMedia } from "@/lib/training/academy";
import "./academy.css";

type LessonProgress = { position: number; completed: boolean };
type CourseProgress = { version: 1; lastLessonId: string; lessons: Record<string, LessonProgress> };
const STORAGE_KEY = "one-mission:trading-academy:v1";
const FIRST = academyLessons[0].id;
const EMPTY_LESSON: LessonProgress = { position: 0, completed: false };
const EMPTY_PROGRESS: CourseProgress = { version: 1, lastLessonId: FIRST, lessons: {} };

function readProgress(): CourseProgress {
  const stored = localStorage.getItem(STORAGE_KEY);
  let raw: unknown;
  try { raw = JSON.parse(stored || "null"); }
  catch { return EMPTY_PROGRESS; }
  if (!raw || typeof raw !== "object") return EMPTY_PROGRESS;
  const data = raw as Partial<CourseProgress>;
  if (data.version !== 1 || !data.lessons || typeof data.lessons !== "object") return EMPTY_PROGRESS;
  const lessons: Record<string, LessonProgress> = {};
  for (const lesson of academyLessons) {
    const saved = data.lessons[lesson.id];
    if (!saved || typeof saved !== "object") continue;
    const duration = academyMedia.find((film) => film.lessonId === lesson.id)?.duration ?? 0;
    lessons[lesson.id] = {
      position: Number.isFinite(saved.position) ? Math.min(duration, Math.max(0, saved.position)) : 0,
      completed: saved.completed === true,
    };
  }
  return { version: 1, lessons, lastLessonId: academyLessons.some((lesson) => lesson.id === data.lastLessonId) ? data.lastLessonId! : FIRST };
}

function LessonFilm({ lesson, film, progress, onProgress }: {
  lesson: AcademyLesson;
  film?: AcademyMedia;
  progress: LessonProgress;
  onProgress: (update: Partial<LessonProgress>) => void;
}) {
  const player = useRef<HTMLVideoElement>(null);
  const initialized = useRef(false);
  const lastSaved = useRef(0);
  const onProgressRef = useRef(onProgress);
  onProgressRef.current = onProgress;
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [chapter, setChapter] = useState(0);

  useEffect(() => {
    const video = player.current;
    const save = () => {
      if (initialized.current && video && Number.isFinite(video.currentTime)) onProgressRef.current({ position: video.currentTime });
    };
    const onVisibility = () => { if (document.visibilityState === "hidden") save(); };
    window.addEventListener("pagehide", save);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", save);
      document.removeEventListener("visibilitychange", onVisibility);
      save();
      video?.pause();
    };
  }, []);

  function savePosition(video: HTMLVideoElement, force = false) {
    if (!initialized.current || !Number.isFinite(video.currentTime)) return;
    const now = Date.now();
    if (force || now - lastSaved.current > 4000) {
      lastSaved.current = now;
      onProgressRef.current({ position: video.currentTime });
    }
  }

  if (!film) return <p className="academy-unavailable" role="status">This lesson is being prepared.</p>;

  return <div className="academy-film">
    <div className="academy-video-frame" style={{ "--academy-aspect": film.aspectRatio || "9/16" } as CSSProperties}>
      <video ref={player} className="academy-video" src={film.src} poster={film.poster} controls playsInline preload="metadata"
        aria-label={`${lesson.title} video lesson`}
        onLoadedMetadata={(event) => {
          const video = event.currentTarget;
          if (progress.position > 0 && progress.position < video.duration - 2) video.currentTime = progress.position;
          initialized.current = true;
          setLoaded(true);
          setFailed(false);
        }}
        onTimeUpdate={(event) => {
          const video = event.currentTarget;
          const active = film.chapters.reduce((selected, item, index) => item.start <= video.currentTime ? index : selected, 0);
          setChapter((before) => before === active ? before : active);
          savePosition(video);
        }}
        onPause={(event) => savePosition(event.currentTarget, true)}
        onSeeked={(event) => savePosition(event.currentTarget, true)}
        onEnded={(event) => {
          if (initialized.current) onProgressRef.current({ position: event.currentTarget.duration, completed: true });
        }}
        onError={() => { initialized.current = false; setFailed(true); setLoaded(false); }}>
        {film.captions ? <track kind="captions" src={film.captions} srcLang="en" label="English" /> : null}
        Your browser does not support this video. <a href={film.src}>Open the lesson video</a>.
      </video>
      {failed ? <div className="academy-video-error" role="status">
        <p>The video couldn’t load.</p>
        <button type="button" onClick={() => { initialized.current = false; setFailed(false); player.current?.load(); }}><RotateCcw size={16} aria-hidden="true" /> Try again</button>
        <a href={film.src}>Open the video file</a>
      </div> : null}
    </div>
    <nav className="academy-chapters" aria-label="Lesson chapters">
      {film.chapters.map((item, index) => <button key={`${item.start}-${item.title}`} type="button"
        disabled={!loaded} aria-current={chapter === index ? "true" : undefined}
        onClick={() => {
          if (!player.current) return;
          player.current.currentTime = item.start;
          void player.current.play().catch(() => { /* Native controls remain available. */ });
        }}><span>{academyTime(item.start)}</span><strong>{item.title}</strong></button>)}
    </nav>
  </div>;
}

export function TradingAcademy() {
  const [activeId, setActiveId] = useState(FIRST);
  const [progress, setProgress] = useState<CourseProgress>(EMPTY_PROGRESS);
  const progressRef = useRef<CourseProgress>(EMPTY_PROGRESS);
  const [storageAvailable, setStorageAvailable] = useState(true);
  const [hydrated, setHydrated] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    let saved = EMPTY_PROGRESS;
    try { saved = readProgress(); }
    catch { setStorageAvailable(false); }
    const linked = new URLSearchParams(window.location.search).get("lesson");
    const chosen = linked && academyLessons.some((lesson) => lesson.id === linked) ? linked : saved.lastLessonId;
    const next = { ...saved, lastLessonId: chosen };
    progressRef.current = next;
    setProgress(next);
    setActiveId(chosen);
    if (chosen !== saved.lastLessonId) {
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(next)); }
      catch { setStorageAvailable(false); }
    }
    setHydrated(true);
  }, []);

  function persist(next: CourseProgress) {
    progressRef.current = next;
    setProgress(next);
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(next)); }
    catch { setStorageAvailable(false); }
  }

  function updateLesson(id: string, update: Partial<LessonProgress>) {
    const before = progressRef.current;
    persist({ ...before, lessons: { ...before.lessons, [id]: { ...(before.lessons[id] ?? EMPTY_LESSON), ...update } } });
  }

  function chooseLesson(id: string) {
    if (id === activeId) return;
    setActiveId(id);
    persist({ ...progressRef.current, lastLessonId: id });
    const url = new URL(window.location.href);
    url.searchParams.set("lesson", id);
    window.history.replaceState(window.history.state, "", url);
    window.requestAnimationFrame(() => heading.current?.focus({ preventScroll: true }));
  }

  const lesson = academyLessons.find((item) => item.id === activeId) ?? academyLessons[0];
  const film = academyMedia.find((item) => item.lessonId === lesson.id);
  const current = progress.lessons[lesson.id] ?? EMPTY_LESSON;
  const completed = academyLessons.filter((item) => progress.lessons[item.id]?.completed).length;
  const next = academyLessons.find((item) => item.number === lesson.number + 1);
  const minutes = Math.round(academyMedia.reduce((total, item) => total + item.duration, 0) / 60);

  return <section className="academy-page" aria-labelledby="academy-title">
    <header className="academy-heading">
      <div><p className="academy-eyebrow">One Mission · XAUUSD</p><h1 id="academy-title">Trading <span>Academy.</span></h1>
        <p className="academy-intro">Read gold. Build your process. Put the plan into practice.</p></div>
      <div className="academy-course-meta"><strong>{String(academyLessons.length).padStart(2, "0")}</strong><span>focused lessons<br />{minutes} minutes · Foundation to execution</span></div>
    </header>

    <label className="academy-mobile-picker"><span>Choose a lesson</span><select value={lesson.id} disabled={!hydrated} onChange={(event) => chooseLesson(event.currentTarget.value)}>
      {academyLessons.map((item) => <option key={item.id} value={item.id}>{String(item.number).padStart(2, "0")} · {item.title}</option>)}
    </select></label>
    <div className="academy-layout">
      <div className="academy-current" id="academy-current-panel" role="region" aria-labelledby="academy-current-title">
        <header className="academy-lesson-heading"><span className="academy-lesson-tag">Lesson {String(lesson.number).padStart(2, "0")} <span> / {lesson.level}</span></span>
          <h2 ref={heading} tabIndex={-1} id="academy-current-title">{lesson.title}</h2><p>{lesson.subtitle}</p></header>
        {hydrated ? <LessonFilm key={lesson.id} lesson={lesson} film={film} progress={current} onProgress={(update) => updateLesson(lesson.id, update)} />
          : <div className="academy-video-placeholder" role="status" aria-busy="true">Loading your lesson…</div>}

        <div className="academy-notes">
          <section className="academy-takeaways" aria-labelledby="academy-takeaways-title">
            <p className="academy-eyebrow">Keep these with you</p><h3 id="academy-takeaways-title">The key ideas.</h3>
            <ul>{lesson.takeaways.map((item) => <li key={item}><Check size={18} aria-hidden="true" /><span>{item}</span></li>)}</ul>
          </section>
          <section className="academy-practice" aria-labelledby="academy-practice-title">
            <ArrowRight className="academy-practice-icon" size={26} aria-hidden="true" />
            <div><p className="academy-eyebrow">Make it your own</p><h3 id="academy-practice-title">Pause. Practice. Review.</h3><p>{lesson.practice}</p>
              <label className="academy-complete"><input type="checkbox" checked={current.completed}
                onChange={(event) => updateLesson(lesson.id, { completed: event.currentTarget.checked })} /><span>I’ve completed this lesson</span></label>
            </div>
          </section>
          <details className="academy-disclosure" key={`transcript-${lesson.id}`}>
            <summary><span>Lesson transcript</span><ChevronDown size={18} aria-hidden="true" /></summary>
            <div className="academy-transcript">{lesson.scenes.map((scene) => <section key={scene.id}><h4>{scene.title}</h4><p>{scene.narration}</p></section>)}</div>
          </details>
          <details className="academy-disclosure" key={`references-${lesson.id}`}>
            <summary><span>References & further reading</span><ChevronDown size={18} aria-hidden="true" /></summary>
            <ul className="academy-sources">{lesson.sources.map((source) => <li key={source.url}><a href={source.url} target="_blank" rel="noopener noreferrer">{source.title}<ExternalLink size={14} aria-hidden="true" /><span className="sr-only"> (opens in a new tab)</span></a></li>)}</ul>
          </details>
          {next ? <button type="button" className="academy-next" onClick={() => {
            chooseLesson(next.id);
            heading.current?.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
          }}><span><small>Up next · Lesson {String(next.number).padStart(2, "0")}</small><strong>{next.title}</strong></span><ArrowRight size={23} aria-hidden="true" /></button> : null}
        </div>
      </div>

      <aside className="academy-course" aria-labelledby="academy-course-title">
        <div className="academy-course-top"><p className="academy-eyebrow">Your learning path</p><h2 id="academy-course-title">Start here. Go further.</h2>
          <p className="academy-progress-label">{completed} of {academyLessons.length} complete</p>
          <progress value={completed} max={academyLessons.length} aria-label={`${completed} of ${academyLessons.length} lessons completed`} />
        </div>
        <ol className="academy-lessons">{academyLessons.map((item) => {
          const media = academyMedia.find((entry) => entry.lessonId === item.id);
          const done = progress.lessons[item.id]?.completed === true;
          return <li key={item.id}><button type="button" aria-pressed={item.id === lesson.id} aria-controls="academy-current-panel" onClick={() => chooseLesson(item.id)}>
            <span className="academy-index">{done ? <CheckCircle2 size={21} aria-hidden="true" /> : String(item.number).padStart(2, "0")}</span>
            <span className="academy-list-copy"><strong>{item.title}</strong><span>{item.level} · {media ? academyTime(media.duration) : "Coming soon"}{done ? " · Complete" : ""}</span></span>
            <Play className="academy-list-play" size={14} aria-hidden="true" />
          </button></li>;
        })}</ol>
        <p className="academy-storage-note" role={storageAvailable ? undefined : "status"}>{storageAvailable ? "Your place is saved in this browser." : "Progress is available for this visit. Your browser is blocking local saving."}</p>
      </aside>
    </div>
    <footer className="academy-footer"><span>Learn the process. Practice on demo.</span><p>AI-narrated lessons. Educational examples are hypothetical and are not live trade signals or a promise of results.</p></footer>
  </section>;
}
