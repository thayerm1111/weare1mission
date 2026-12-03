"use client";

import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import Link from "next/link";
import { BookOpen, Check, CheckCircle2, ChevronDown, Clock3, ExternalLink, MousePointer2, Play, PlayCircle } from "lucide-react";
import { academyMedia, academyTime, type AcademyLesson } from "@/lib/training/academy";
import type { AcademyPracticeCheck } from "@/lib/training/academy-practice";
import { academyExperience, academyPhases } from "@/lib/training/academy-experience";
import {
  EMPTY_LESSON, EMPTY_PROGRESS, STORAGE_KEY, mergeLessonProgress, readAcademyProgress, serializeAcademyProgress,
  type CourseProgress, type LessonProgress,
} from "@/lib/training/academy-progress";
import { AcademyPractice } from "./AcademyPractice";
import { LessonFilm } from "./LessonFilm";
import { AcademyLevels } from "./AcademyLevels";
import { useAcademyLearning } from "./useAcademyLearning";
import "./academy.css";

type LessonMode = "watch" | "practice" | "notes";
const MODES = [
  { id: "watch", label: "Watch", icon: PlayCircle },
  { id: "practice", label: "Practice", icon: MousePointer2 },
  { id: "notes", label: "Notes", icon: BookOpen },
] as const;
const PHASES: readonly { id: string; title: string; description: string; lessonIds: readonly string[] }[] = academyPhases;
const FIRST = academyMedia[0].lessonId;

function scrollToLesson(heading: HTMLHeadingElement | null) {
  if (!heading) return;
  heading.focus({ preventScroll: true });
  heading.scrollIntoView({ block: "start", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
}

function LessonStatus({ progress }: { progress: LessonProgress }) {
  return <span className="academy-lesson-status">
    <span data-done={progress.watched} title={progress.watched ? "Lesson watched" : "Not watched yet"}>
      {progress.watched ? <CheckCircle2 size={14} aria-hidden="true" /> : <PlayCircle size={14} aria-hidden="true" />}
      <span>{progress.watched ? "Watched" : "Watch"}</span>
    </span>
    <span data-done={progress.practiced} title={progress.practiced ? "Practice completed" : "Practice to complete"}>
      {progress.practiced ? <CheckCircle2 size={14} aria-hidden="true" /> : <MousePointer2 size={14} aria-hidden="true" />}
      <span>{progress.practiced ? "Practiced" : "Practice"}</span>
    </span>
  </span>;
}

export function TradingAcademy({ lessons: academyLessons, practiceChecks, viewerCode }: {
  lessons: AcademyLesson[];
  practiceChecks: readonly AcademyPracticeCheck[];
  viewerCode?: string;
}) {
  const learning = useAcademyLearning();
  const [activeId, setActiveId] = useState(FIRST);
  const [progress, setProgress] = useState<CourseProgress>(EMPTY_PROGRESS);
  const progressRef = useRef<CourseProgress>(EMPTY_PROGRESS);
  const [storageAvailable, setStorageAvailable] = useState(true);
  const [hydrated, setHydrated] = useState(false);
  const [mode, setMode] = useState<LessonMode>("watch");
  const [pathOpen, setPathOpen] = useState(false);
  const [playIntent, setPlayIntent] = useState<{ lessonId: string; request: number } | null>(null);
  const playRequest = useRef(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const tabButtons = useRef<(HTMLButtonElement | null)[]>([]);

  useEffect(() => {
    let saved = EMPTY_PROGRESS;
    try { saved = readAcademyProgress(localStorage); }
    catch { setStorageAvailable(false); }
    const linked = new URLSearchParams(window.location.search).get("lesson");
    const chosen = linked && academyLessons.some((lesson) => lesson.id === linked) ? linked : saved.lastLessonId;
    const next = { ...saved, lastLessonId: chosen };
    progressRef.current = next;
    setProgress(next);
    setActiveId(chosen);
    try { localStorage.setItem(STORAGE_KEY, serializeAcademyProgress(next)); }
    catch { setStorageAvailable(false); }
    setHydrated(true);
    const compact = window.matchMedia("(max-width: 980px)");
    const resize = () => setPathOpen(!compact.matches);
    resize();
    compact.addEventListener("change", resize);
    return () => compact.removeEventListener("change", resize);
  }, []);

  function persist(next: CourseProgress) {
    progressRef.current = next;
    setProgress(next);
    try { localStorage.setItem(STORAGE_KEY, serializeAcademyProgress(next)); }
    catch { setStorageAvailable(false); }
  }

  function updateLesson(id: string, update: Partial<LessonProgress>) {
    persist(mergeLessonProgress(progressRef.current, id, update));
  }

  function chooseLesson(id: string, nextMode: LessonMode = "watch", startPlayback = false) {
    if (!academyLessons.some((item) => item.id === id)) return;
    setActiveId(id);
    setMode(nextMode);
    persist({ ...progressRef.current, lastLessonId: id });
    setPlayIntent(startPlayback ? { lessonId: id, request: ++playRequest.current } : null);
    if (window.matchMedia("(max-width: 980px)").matches) setPathOpen(false);
    const url = new URL(window.location.href);
    url.searchParams.set("lesson", id);
    window.history.replaceState(window.history.state, "", url);
    window.requestAnimationFrame(() => scrollToLesson(heading.current));
  }

  function handleTabKey(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let destination = index;
    if (event.key === "ArrowRight") destination = (index + 1) % MODES.length;
    else if (event.key === "ArrowLeft") destination = (index + MODES.length - 1) % MODES.length;
    else if (event.key === "Home") destination = 0;
    else if (event.key === "End") destination = MODES.length - 1;
    else return;
    event.preventDefault();
    setMode(MODES[destination].id);
    tabButtons.current[destination]?.focus();
  }

  const displayProgress: CourseProgress = learning.learning ? {
    ...progress,
    lessons: Object.fromEntries(academyLessons.map(item => {
      const local = progress.lessons[item.id] ?? EMPTY_LESSON;
      const verified = learning.learning?.foundation[item.id];
      return [item.id, verified ? { position: verified.watched ? local.position : (verified.resumePosition ?? 0), watched: verified.watched, practiced: verified.practiced } : { ...local, watched: false, practiced: false }];
    })),
  } : progress;

  const lesson = academyLessons.find((item) => item.id === activeId) ?? academyLessons[0];
  const film = academyMedia.find((item) => item.lessonId === lesson.id);
  const experience = academyExperience[lesson.id];
  const phase = PHASES.find((item) => item.lessonIds.includes(lesson.id));
  const current = displayProgress.lessons[lesson.id] ?? EMPTY_LESSON;
  const watched = academyLessons.filter((item) => displayProgress.lessons[item.id]?.watched).length;
  const practiced = academyLessons.filter((item) => displayProgress.lessons[item.id]?.practiced).length;
  const next = academyLessons.find((item) => item.number === lesson.number + 1);
  const minutes = Math.round(academyMedia.reduce((total, item) => total + item.duration, 0) / 60);
  const lastLesson = academyLessons.find((item) => item.id === progress.lastLessonId) ?? academyLessons[0];
  const lastProgress = displayProgress.lessons[lastLesson.id] ?? EMPTY_LESSON;
  const resumeLesson = !lastProgress.watched || !lastProgress.practiced ? lastLesson
    : academyLessons.find((item) => item.number > lastLesson.number && (!displayProgress.lessons[item.id]?.watched || !displayProgress.lessons[item.id]?.practiced))
      ?? academyLessons.find((item) => !displayProgress.lessons[item.id]?.watched || !displayProgress.lessons[item.id]?.practiced)
      ?? lastLesson;
  const resumeProgress = displayProgress.lessons[resumeLesson.id] ?? EMPTY_LESSON;
  const resumePractice = resumeProgress.watched && !resumeProgress.practiced;
  const hasStarted = Object.values(displayProgress.lessons).some((item) => item.position > 0 || item.watched || item.practiced);
  const allComplete = watched === academyLessons.length && practiced === academyLessons.length;
  const resumeLabel = allComplete ? "Revisit a lesson" : resumePractice ? "Continue with practice" : hasStarted ? "Continue learning" : "Start learning";

  return <section className="academy-page" aria-labelledby="academy-title">
    <header className="academy-heading">
      <div className="academy-title-group">
        <p className="academy-eyebrow">One Mission · Learn to read gold</p>
        <h1 id="academy-title">Academy<span>.</span></h1>
        <p className="academy-intro">A clear path from the chart to your plan.</p>
      </div>
      <div className="academy-resume">
        <p className="academy-course-meta">{academyLessons.length} lessons <span aria-hidden="true">·</span> {minutes} minutes</p>
        <button className="academy-primary" type="button" disabled={!hydrated} onClick={() => chooseLesson(resumeLesson.id, resumePractice ? "practice" : "watch", !resumePractice)}>
          {resumePractice ? <MousePointer2 size={17} aria-hidden="true" /> : <Play size={17} aria-hidden="true" />} {resumeLabel}
        </button>
        <p className="academy-resume-caption">Lesson {String(resumeLesson.number).padStart(2, "0")} <span aria-hidden="true">·</span> {academyExperience[resumeLesson.id]?.shortTitle ?? resumeLesson.title}{resumeProgress.position > 0 && !resumeProgress.watched ? " · " + academyTime(resumeProgress.position) : ""}</p>
      </div>
    </header>

    <AcademyLevels learning={learning.learning} loading={learning.loading} error={learning.error} onRetry={() => void learning.refresh()} />

    <nav className="academy-phases" aria-label="Course phases">
      {PHASES.map((item) => {
        const members = academyLessons.filter((entry) => item.lessonIds.includes(entry.id));
        const complete = members.filter((entry) => displayProgress.lessons[entry.id]?.watched && displayProgress.lessons[entry.id]?.practiced).length;
        const active = item.id === phase?.id;
        return <button key={item.id} type="button" aria-pressed={active} disabled={!hydrated} onClick={() => {
          if (active) return;
          const target = members.find((entry) => !displayProgress.lessons[entry.id]?.watched || !displayProgress.lessons[entry.id]?.practiced) ?? members[0];
          if (target) chooseLesson(target.id);
        }}>
          <span className="academy-phase-name">{item.title}{complete === members.length ? <CheckCircle2 size={16} aria-label="Phase completed" /> : null}</span>
          <span className="academy-phase-range">{String(members[0]?.number ?? 0).padStart(2, "0")}–{String(members.at(-1)?.number ?? 0).padStart(2, "0")}</span>
        </button>;
      })}
    </nav>

    <div className="academy-workspace">
      <div className="academy-current" id="academy-current-panel" role="region" aria-labelledby="academy-current-title">
        <header className="academy-lesson-heading">
          <div><p className="academy-eyebrow">{phase?.title ?? lesson.level} <span aria-hidden="true">·</span> Lesson {String(lesson.number).padStart(2, "0")}</p>
            <h2 ref={heading} tabIndex={-1} id="academy-current-title">{experience?.shortTitle ?? lesson.title}</h2>
          </div>
          {film ? <span className="academy-duration"><Clock3 size={14} aria-hidden="true" />{academyTime(film.duration)}</span> : null}
          <p className="academy-lesson-outcome">{experience?.outcome ?? lesson.subtitle}</p>
        </header>

        <div className="academy-mode-bar">
          <div className="academy-tabs" role="tablist" aria-label="Lesson mode">
            {MODES.map((item, index) => <button key={item.id} type="button" role="tab" id={"academy-" + item.id + "-tab"}
              ref={(element) => { tabButtons.current[index] = element; }}
              aria-controls={"academy-" + item.id + "-panel"} aria-selected={mode === item.id} tabIndex={mode === item.id ? 0 : -1}
              onClick={() => setMode(item.id)} onKeyDown={(event) => handleTabKey(event, index)}>
              <item.icon size={17} aria-hidden="true" />{item.label}
              {((item.id === "watch" && current.watched) || (item.id === "practice" && current.practiced)) ? <Check className="academy-tab-check" size={13} aria-label="Complete" /> : null}
            </button>)}
          </div>
          <LessonStatus progress={current} />
        </div>

        <div className="academy-mode-panel" role="tabpanel" id="academy-watch-panel" aria-labelledby="academy-watch-tab" hidden={mode !== "watch"} tabIndex={0}>
          {hydrated && !learning.loading ? <LessonFilm key={`${lesson.id}:${learning.learning?.authenticated ? "verified" : "guest"}`} lesson={lesson} film={film} viewerCode={viewerCode} progress={current} active={mode === "watch"}
            playRequest={playIntent?.lessonId === lesson.id ? playIntent.request : 0}
            onProgress={(update) => updateLesson(lesson.id, update)} onActivity={(value) => learning.activity(lesson.id, value)} />
            : <div className="academy-video-placeholder" role="status" aria-busy="true"><PlayCircle size={28} aria-hidden="true" /><span>Getting your lesson ready…</span></div>}
          <div className="academy-watch-next">
            <div><span className="academy-eyebrow">Make it stick</span><p>{current.practiced ? "Your practice is complete. Revisit it anytime." : "Read the example. Make the call. See why."}</p></div>
            <button className="academy-secondary" type="button" onClick={() => { setMode("practice"); tabButtons.current[1]?.focus(); }}>
              <MousePointer2 size={16} aria-hidden="true" />{current.practiced ? "Revisit practice" : "Try the practice"}
            </button>
          </div>
        </div>

        <div className="academy-mode-panel" role="tabpanel" id="academy-practice-panel" aria-labelledby="academy-practice-tab" hidden={mode !== "practice"} tabIndex={0}>
          {hydrated && !learning.loading ? <AcademyPractice key={lesson.id} check={practiceChecks.find(check => check.lessonId === lesson.id)} practiced={current.practiced} onComplete={() => updateLesson(lesson.id, { practiced: true })} onAnswer={(optionId) => learning.practice(lesson.id, optionId)} />
            : <p className="academy-loading" role="status">Getting your practice ready…</p>}
        </div>

        <div className="academy-mode-panel academy-notes" role="tabpanel" id="academy-notes-panel" aria-labelledby="academy-notes-tab" hidden={mode !== "notes"} tabIndex={0}>
          <section className="academy-takeaways" aria-labelledby="academy-takeaways-title">
            <p className="academy-eyebrow">Keep it simple</p><h3 id="academy-takeaways-title">The lesson in one view.</h3>
            <ul>{lesson.takeaways.map((item) => <li key={item}><Check size={18} aria-hidden="true" /><span>{item}</span></li>)}</ul>
          </section>
          <section className="academy-fieldwork" aria-labelledby="academy-fieldwork-title">
            <MousePointer2 size={22} aria-hidden="true" /><div><h3 id="academy-fieldwork-title">Take it to your chart.</h3><p>{lesson.practice}</p></div>
          </section>
          {experience?.bridge ? <section className="academy-tool-bridge"><div><p className="academy-eyebrow">Inside One Mission</p><h3>{experience.bridge.title}</h3><p>{experience.bridge.description}</p></div><Link href={experience.bridge.href} className="academy-secondary">Watch the walkthrough<PlayCircle size={15} aria-hidden="true" /></Link></section> : null}
          <details className="academy-disclosure" key={"transcript-" + lesson.id}>
            <summary><span>Full lesson transcript</span><ChevronDown size={18} aria-hidden="true" /></summary>
            <div className="academy-transcript">{lesson.scenes.map((scene) => <section key={scene.id}><h4>{scene.title}</h4><p>{scene.narration}</p></section>)}</div>
          </details>
          <details className="academy-disclosure" key={"references-" + lesson.id}>
            <summary><span>References & further reading</span><ChevronDown size={18} aria-hidden="true" /></summary>
            <ul className="academy-sources">{lesson.sources.map((source) => <li key={source.url}><a href={source.url} target="_blank" rel="noopener noreferrer">{source.title}<ExternalLink size={14} aria-hidden="true" /><span className="sr-only"> (opens in a new tab)</span></a></li>)}</ul>
          </details>
        </div>

        {next ? <div className="academy-next-lesson">
          <div><p className="academy-eyebrow">Up next · Lesson {String(next.number).padStart(2, "0")}</p><strong>{academyExperience[next.id]?.shortTitle ?? next.title}</strong></div>
          <button type="button" className="academy-text-button" onClick={() => chooseLesson(next.id)}>Next lesson<Play size={14} aria-hidden="true" /></button>
        </div> : <div className="academy-next-lesson"><div><p className="academy-eyebrow">Your learning path</p><strong>{allComplete ? "You’ve watched and practiced all eight lessons." : "Keep practicing. The process is yours to build."}</strong></div><button type="button" className="academy-text-button" onClick={() => chooseLesson(FIRST)}>Revisit foundations</button></div>}
      </div>

      <aside className="academy-path" aria-label="Academy lesson path">
        <details open={pathOpen} onToggle={(event) => setPathOpen(event.currentTarget.open)}>
          <summary><span><strong>Your lesson path</strong><span className="academy-path-summary">{watched}/{academyLessons.length} watched <span aria-hidden="true">·</span> {practiced}/{academyLessons.length} practiced</span></span><ChevronDown size={18} aria-hidden="true" /></summary>
          <div className="academy-path-content">
            <div className="academy-progress-track" role="progressbar" aria-label="Watching and practice progress" aria-valuenow={watched + practiced} aria-valuemin={0} aria-valuemax={academyLessons.length * 2}><span style={{ width: ((watched + practiced) / (academyLessons.length * 2)) * 100 + "%" }} /></div>
            {PHASES.map((item) => <section className="academy-path-phase" key={item.id} aria-labelledby={"academy-path-" + item.id}>
              <h3 id={"academy-path-" + item.id}>{item.title}</h3>
              <ol>{academyLessons.filter((entry) => item.lessonIds.includes(entry.id)).map((entry) => {
                const media = academyMedia.find((asset) => asset.lessonId === entry.id);
                const saved = displayProgress.lessons[entry.id] ?? EMPTY_LESSON;
                const detail = academyExperience[entry.id];
                return <li key={entry.id}><button type="button" aria-current={entry.id === lesson.id ? "step" : undefined} aria-controls="academy-current-panel" disabled={!hydrated} onClick={() => chooseLesson(entry.id)}>
                  <span className="academy-lesson-thumb"><img src={detail?.thumbnail ?? media?.poster} alt="" loading="lazy" /><span>{String(entry.number).padStart(2, "0")}</span></span>
                  <span className="academy-list-copy"><strong>{detail?.shortTitle ?? entry.title}</strong><span className="academy-list-duration">{media ? academyTime(media.duration) : "Coming soon"}</span><LessonStatus progress={saved} /></span>
                </button></li>;
              })}</ol>
            </section>)}
            <p className="academy-storage-note" role={storageAvailable ? undefined : "status"}>{learning.learning ? "Verified completion is saved to your account. Browser marks keep your place; watch and answer while signed in to earn the Advanced unlock." : storageAvailable ? "Your watching and practice progress is saved in this browser. Sign in to record the completion required for Advanced." : "Progress is saved for this visit. Your browser is blocking local saving."}</p>
          </div>
        </details>
      </aside>
    </div>
    <footer className="academy-footer"><p>Learn the process. Practice on demo.</p><span>© One Mission. All rights reserved. For personal learning on One Mission. Redistribution and resale are not permitted.</span><span>AI-narrated lessons. Examples are hypothetical and are not live trade signals or a promise of results.</span></footer>
  </section>;
}
