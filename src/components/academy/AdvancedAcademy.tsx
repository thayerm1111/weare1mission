"use client";

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import Link from "next/link";
import { BookOpen, Check, CheckCircle2, ChevronDown, ClipboardCheck, ExternalLink, GraduationCap, LockKeyhole, PlayCircle, Save, ScanLine } from "lucide-react";
import { advancedCatalog } from "@/lib/training/advanced-catalog";
import type { AdvancedCandle, AdvancedModule, AdvancedModuleProgress, AdvancedModuleResponse } from "@/lib/training/advanced-types";
import type { AcademyLesson, AcademyMedia } from "@/lib/training/academy";
import type { LessonProgress } from "@/lib/training/academy-progress";
import { AcademyLevels } from "./AcademyLevels";
import { AdvancedChart } from "./AdvancedChart";
import { AdvancedRiskLab } from "./AdvancedRiskLab";
import { LessonFilm } from "./LessonFilm";
import { useAcademyLearning } from "./useAcademyLearning";
import "./academy.css";
import "./advanced-academy.css";

type Mode = "film" | "study" | "replay" | "assessment" | "fieldwork";
const modes = [{ id: "film", label: "Watch", icon: PlayCircle }, { id: "study", label: "Study", icon: BookOpen }, { id: "replay", label: "Chart lab", icon: ScanLine }, { id: "assessment", label: "Assessment", icon: ClipboardCheck }, { id: "fieldwork", label: "Fieldwork", icon: GraduationCap }] as const;

export function AdvancedAcademy({ viewerCode }: { viewerCode?: string }) {
  const learning = useAcademyLearning();
  const [activeId, setActiveId] = useState<string>(advancedCatalog[0].id);
  const [module, setModule] = useState<AdvancedModuleResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const heading = useRef<HTMLDivElement>(null);

  useEffect(() => { const linked = new URLSearchParams(window.location.search).get("module"); if (advancedCatalog.some(item => item.id === linked)) setActiveId(linked!); }, []);
  useEffect(() => {
    setModule(null); setError(""); setBusy(false);
    if (!learning.learning?.advancedUnlocked) return;
    const controller = new AbortController(); setBusy(true);
    void fetch(`/api/academy/learning/advanced/${encodeURIComponent(activeId)}`, { cache: "no-store", signal: controller.signal })
      .then(async response => { if (!response.ok) { if (!controller.signal.aborted && [401, 403].includes(response.status)) void learning.invalidateAccess(); throw new Error("This module could not load. Check your connection and try again."); } return response.json() as Promise<AdvancedModuleResponse>; })
      .then(data => { if (!controller.signal.aborted) setModule(data); }).catch(cause => { if (!controller.signal.aborted && cause.name !== "AbortError") setError(cause.message); }).finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, [activeId, learning.learning?.advancedUnlocked, learning.invalidateAccess, retry]);

  const unlocked = learning.learning?.advancedUnlocked === true;
  const completed = Object.values(learning.learning?.advanced ?? {}).filter(item => item.completed).length;
  function choose(id: string) { setActiveId(id); const url = new URL(window.location.href); url.searchParams.set("module", id); window.history.replaceState(window.history.state, "", url); heading.current?.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" }); }

  return <section className="academy-page advanced-page" aria-labelledby="advanced-title">
    <header className="academy-heading"><div className="academy-title-group"><p className="academy-eyebrow">One Mission · The next level</p><h1 id="advanced-title">Advanced Gold<span>.</span></h1><p className="academy-intro">Learn to read the market. Build a process you can measure.</p></div><span className="advanced-members-label"><GraduationCap size={19} aria-hidden="true" />Professional learning path</span></header>
    <AcademyLevels current="advanced" learning={learning.learning} loading={learning.loading} error={learning.error} onRetry={() => void learning.refresh()} />

    {!unlocked ? <>
      <div className="advanced-intro-card"><div><p className="academy-eyebrow">XAUUSD · Structure · Execution</p><h2>Read deeper.<br />Trade with a plan.</h2><p>Work through the market mechanics, smart money concepts, risk and research behind a disciplined gold trading process.</p><div className="advanced-stats"><span><strong>12</strong>modules</span><span><strong>72</strong>chapters</span><span><strong>12</strong>chart labs</span></div></div>
        <div className="advanced-unlock"><LockKeyhole size={26} aria-hidden="true" /><h3>Your next level unlocks here.</h3><div className="advanced-condition" data-complete={learning.learning?.membershipActive || false}>{learning.learning?.membershipActive ? <CheckCircle2 size={18} /> : <span className="advanced-condition-circle" />}<span>Approved One Mission membership</span></div><div className="advanced-condition" data-complete={learning.learning?.foundationCompletedCount === 8}>{learning.learning?.foundationCompletedCount === 8 ? <CheckCircle2 size={18} /> : <span className="advanced-condition-circle" />}<span>Complete all 8 foundation lessons and practices</span></div><Link className="academy-primary" href={learning.learning ? "/academy" : "/login?redirect=%2Facademy%2Fadvanced"}>{learning.learning ? "Continue foundation" : "Sign in to continue"}</Link><p>{learning.learning ? "Watch and practice while signed in so your account records completion." : "You can watch the foundation academy without an account. Sign in when you want your completion verified."}</p></div></div>
      <div className="advanced-section-heading"><div><p className="academy-eyebrow">The curriculum</p><h2>From context to consistency.</h2></div><p>Narrated lessons, chart decisions, assessments and applied fieldwork.</p></div>
      <div className="advanced-catalog">{advancedCatalog.map(item => <article key={item.id}><span className="advanced-module-number">{String(item.number).padStart(2, "0")}</span><div><h3>{item.title}</h3><p>{item.subtitle}</p></div><LockKeyhole size={16} aria-label="Requires advanced access" /></article>)}</div>
    </> : <>
      <div className="advanced-course-status"><div><span className="academy-eyebrow">Your professional learning path</span><strong>{completed} of 12 modules complete</strong></div><div className="advanced-course-track" role="progressbar" aria-label="Advanced modules completed" aria-valuenow={completed} aria-valuemin={0} aria-valuemax={12}><span style={{ width: `${completed / 12 * 100}%` }} /></div></div>
      <div className="advanced-workspace"><div className="advanced-current"><div className="advanced-mobile-title" ref={heading} aria-hidden="true" />
        {busy ? <div className="advanced-loading" role="status"><span className="advanced-loading-mark" />Preparing your module…</div> : error ? <div className="advanced-loading" role="alert"><p>{error}</p><button type="button" className="academy-secondary" onClick={() => setRetry(before => before + 1)}>Try again</button></div> : module ? <ModuleWorkspace key={module.module.id} initial={module} viewerCode={viewerCode} onSaved={() => void learning.refresh()} onAccessDenied={() => { setModule(null); void learning.invalidateAccess(); }} onNext={() => { const index = advancedCatalog.findIndex(item => item.id === activeId); choose(advancedCatalog[(index + 1) % advancedCatalog.length].id); }} /> : null}
      </div><aside className="advanced-path"><details open><summary><div><strong>Your modules</strong><small>{completed}/12 complete</small></div><ChevronDown size={18} aria-hidden="true" /></summary><ol>{advancedCatalog.map(item => <li key={item.id}><button type="button" aria-current={activeId === item.id ? "step" : undefined} onClick={() => choose(item.id)}><span className="advanced-module-number">{learning.learning?.advanced[item.id]?.completed ? <CheckCircle2 size={18} aria-label="Complete" /> : String(item.number).padStart(2, "0")}</span><span>{item.title}</span></button></li>)}</ol></details></aside></div>
      {completed === 12 ? <section className="advanced-graduation"><CheckCircle2 size={30} /><div><h2>Your advanced learning path is complete.</h2><p>You have completed the assessments, chart labs and submitted the fieldwork. Keep testing your playbook in simulation and reviewing your decisions. Course completion does not certify profitability.</p></div></section> : null}
    </>}
    <footer className="academy-footer"><p>Study the evidence. Practice the process.</p><span>Educational, AI-narrated lessons. Chart studies are hypothetical. Completing the course does not guarantee trading results.</span><span>© One Mission. Member learning materials are for personal use. Redistribution and resale are not permitted.</span></footer>
  </section>;
}

function ModuleWorkspace({ initial, viewerCode, onSaved, onAccessDenied, onNext }: { initial: AdvancedModuleResponse; viewerCode?: string; onSaved: () => void; onAccessDenied: () => void; onNext: () => void }) {
  const { module } = initial;
  const [progress, setProgress] = useState(initial.progress);
  const [mode, setMode] = useState<Mode>("film");
  const [chapter, setChapter] = useState(0);
  const [answers, setAnswers] = useState<Record<string, number>>({});
  const [replayChoice, setReplayChoice] = useState<number | null>(null);
  const [replayResult, setReplayResult] = useState<{ passed: boolean; feedback: string; future: AdvancedCandle[] } | null>(null);
  const [revealCount, setRevealCount] = useState(0);
  const [assessment, setAssessment] = useState<{ score: number; passed: boolean; feedback: unknown } | null>(null);
  const [assignment, setAssignment] = useState(initial.progress.assignmentText || "");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [filmProgress, setFilmProgress] = useState<LessonProgress>({ position: 0, watched: false, practiced: false });
  const tabs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => { try { const value = Number(localStorage.getItem(`om:advanced-position:${module.id}`)); if (Number.isFinite(value) && value > 0) setFilmProgress(before => ({ ...before, position: value })); } catch { /* Playback remains available. */ } }, [module.id]);
  async function submit(action: string, body: Record<string, unknown>) {
    setSaving(true); setError(""); setMessage("");
    try {
      const response = await fetch(`/api/academy/learning/advanced/${encodeURIComponent(module.id)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, ...body }) });
      if (response.status === 401 || response.status === 403) {
        onAccessDenied();
        throw new Error("Your access changed. Rechecking your membership and foundation completion.");
      }
      const data = await response.json();
      if (!response.ok) throw new Error(response.status === 429 ? "Please wait a moment before trying again." : "Your work could not save. Please try again.");
      if (data.progress) setProgress(data.progress as AdvancedModuleProgress);
      onSaved(); return data;
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Your work could not save."); return null; }
    finally { setSaving(false); }
  }
  function navigateTab(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next = index; if (event.key === "ArrowRight") next = (index + 1) % modes.length; else if (event.key === "ArrowLeft") next = (index + modes.length - 1) % modes.length; else if (event.key === "Home") next = 0; else if (event.key === "End") next = modes.length - 1; else return;
    event.preventDefault(); setMode(modes[next].id); tabs.current[next]?.focus();
  }
  const selected = module.chapters[chapter] ?? module.chapters[0];
  const film: AcademyMedia | undefined = module.media ? { lessonId: module.id, ...module.media, aspectRatio: "16/9" } : undefined;
  const lesson: AcademyLesson = { id: module.id, number: module.number, title: module.title, subtitle: module.subtitle, level: "Advanced", description: module.description, objectives: module.objectives, takeaways: module.objectives, practice: module.assignment.prompt, sources: module.sources, scenes: module.chapters.map(item => ({ ...item, kicker: "Advanced Gold", callout: item.keyPoints[0] || "", secondsHint: 60, visual: { ...item.visual, description: item.title } })) };
  const decisionCount = module.replay.candles.length;
  const visible = [...module.replay.candles, ...(replayResult?.future.slice(0, revealCount) ?? [])];

  return <div className="advanced-module"><header className="advanced-module-header"><p className="academy-eyebrow">Module {String(module.number).padStart(2, "0")} · Advanced Gold</p><h2>{module.title}</h2><p>{module.subtitle}</p><div className="advanced-module-checks"><span data-done={progress.assessmentPassed}><CheckCircle2 size={14} />Assessment</span><span data-done={progress.replayPassed}><CheckCircle2 size={14} />Chart lab</span><span data-done={progress.assignmentSubmitted}><CheckCircle2 size={14} />Fieldwork submitted</span></div></header>
    <div className="academy-tabs advanced-tabs" role="tablist" aria-label="Advanced lesson activity">{modes.map((item, index) => <button key={item.id} type="button" role="tab" id={`advanced-${item.id}-tab`} aria-controls={`advanced-${item.id}-panel`} aria-selected={mode === item.id} tabIndex={mode === item.id ? 0 : -1} ref={element => { tabs.current[index] = element; }} onClick={() => { setMode(item.id); setError(""); setMessage(""); }} onKeyDown={event => navigateTab(event, index)}><item.icon size={16} aria-hidden="true" />{item.label}</button>)}</div>

    <section id="advanced-film-panel" role="tabpanel" aria-labelledby="advanced-film-tab" hidden={mode !== "film"} className="advanced-panel"><LessonFilm lesson={lesson} film={film} viewerCode={viewerCode} progress={filmProgress} active={mode === "film"} playRequest={0} onProgress={value => { setFilmProgress(before => ({ ...before, ...value })); if (value.position !== undefined) { try { localStorage.setItem(`om:advanced-position:${module.id}`, String(value.position)); } catch { /* Optional resume. */ } } }} /><div className="advanced-study-prompt"><BookOpen size={23} /><div><h3>Go deeper in the study chapters.</h3><p>Revisit the rules, worked examples and references, then put them to work in the chart lab.</p></div><button type="button" className="academy-secondary" onClick={() => setMode("study")}>Open study</button></div></section>

    <section id="advanced-study-panel" role="tabpanel" aria-labelledby="advanced-study-tab" hidden={mode !== "study"} className="advanced-panel"><div className="advanced-chapter-picker"><label htmlFor="advanced-chapter">Study chapter</label><div><select id="advanced-chapter" value={chapter} onChange={event => setChapter(Number(event.target.value))}>{module.chapters.map((item, index) => <option key={item.id} value={index}>{index + 1}. {item.title}</option>)}</select><ChevronDown size={18} aria-hidden="true" /></div></div>{selected ? <article className="advanced-study"><p className="academy-eyebrow">Chapter {chapter + 1} of {module.chapters.length}</p><h3>{selected.title}</h3><div className="advanced-prose">{selected.narration.split(/\n\s*\n/).map((paragraph, index) => <p key={index}>{paragraph}</p>)}</div><div className="advanced-principles"><h4>Put this into practice</h4><ul>{selected.keyPoints.map(point => <li key={point}><Check size={17} aria-hidden="true" />{point}</li>)}</ul></div></article> : null}{module.id === "risk-position-sizing" ? <AdvancedRiskLab /> : null}<details className="academy-disclosure"><summary><span>References & further reading</span><ChevronDown size={18} /></summary><ul className="academy-sources">{module.sources.map(source => <li key={source.url}><a href={source.url} target="_blank" rel="noopener noreferrer">{source.title}<ExternalLink size={14} /><span className="sr-only"> (opens in a new tab)</span></a></li>)}</ul></details><div className="advanced-chapter-actions"><button type="button" className="academy-secondary" disabled={chapter === 0} onClick={() => setChapter(before => before - 1)}>Previous chapter</button><button type="button" className="academy-primary" onClick={() => chapter < module.chapters.length - 1 ? setChapter(before => before + 1) : setMode("replay")}>{chapter < module.chapters.length - 1 ? "Next chapter" : "Open chart lab"}</button></div></section>

    <section id="advanced-replay-panel" role="tabpanel" aria-labelledby="advanced-replay-tab" hidden={mode !== "replay"} className="advanced-panel"><p className="academy-eyebrow">Make the decision before the reveal</p><h3>{module.replay.title}</h3><p className="advanced-panel-intro">{module.replay.brief}</p><AdvancedChart candles={visible} levels={module.replay.levels} title={module.replay.title} decisionCount={decisionCount} /><fieldset className="advanced-answer-list"><legend>Your decision</legend>{module.replay.options.map((option, index) => <label key={index} data-selected={replayChoice === index}><input type="radio" name="chart-decision" checked={replayChoice === index} disabled={!!replayResult || saving} onChange={() => setReplayChoice(index)} /><span>{option}</span></label>)}</fieldset>{!replayResult ? <button className="academy-primary" type="button" disabled={replayChoice === null || saving} onClick={async () => { const result = await submit("replay", { optionIndex: replayChoice }); if (result) { setReplayResult({ passed: result.passed, feedback: result.feedback || result.explanation || "Review the outcome against the rule you selected.", future: result.future || result.reveal?.future || [] }); setRevealCount(0); } }}>{saving ? "Checking…" : "Lock decision & review"}</button> : <div className="advanced-feedback" data-passed={replayResult.passed} role="status"><h4>{replayResult.passed ? "Your decision follows the rule." : "Review what the evidence supports."}</h4><p>{replayResult.feedback}</p><div className="advanced-feedback-actions"><button className="academy-secondary" type="button" disabled={revealCount >= replayResult.future.length} onClick={() => setRevealCount(before => before + 1)}>{revealCount >= replayResult.future.length ? "All candles revealed" : "Reveal next candle"}</button><button type="button" className="academy-secondary" onClick={() => { setReplayResult(null); setReplayChoice(null); setRevealCount(0); }}>Practice again</button></div><p className="advanced-fine-print">Grade the decision using the information available at the time. A later winning or losing move does not change whether the original rule was followed.</p></div>}</section>

    <section id="advanced-assessment-panel" role="tabpanel" aria-labelledby="advanced-assessment-tab" hidden={mode !== "assessment"} className="advanced-panel"><p className="academy-eyebrow">Check your understanding</p><h3>Explain the process through your decisions.</h3><p className="advanced-panel-intro">Complete all {module.questions.length} questions. Review the feedback, revisit a chapter and retry when you’re ready.</p>{module.questions.map((question, index) => <fieldset key={question.id} className="advanced-answer-list"><legend><span>{String(index + 1).padStart(2, "0")}</span>{question.prompt}</legend>{question.options.map((option, optionIndex) => <label key={optionIndex} data-selected={answers[question.id] === optionIndex}><input type="radio" name={question.id} checked={answers[question.id] === optionIndex} disabled={saving} onChange={() => { setAnswers(before => ({ ...before, [question.id]: optionIndex })); setAssessment(null); }} /><span>{option}</span></label>)}</fieldset>)}<button type="button" className="academy-primary" disabled={saving || module.questions.some(question => answers[question.id] === undefined)} onClick={async () => { const result = await submit("assessment", { answers }); if (result) setAssessment({ score: result.score, passed: result.passed, feedback: result.feedback }); }}>{saving ? "Checking…" : "Submit assessment"}</button>{assessment ? <div className="advanced-feedback" data-passed={assessment.passed} role="status"><h4>{assessment.score}% · {assessment.passed ? "Assessment complete" : "Keep refining your understanding"}</h4><AssessmentFeedback feedback={assessment.feedback} /><p>{assessment.passed ? "Apply the same reasoning in your chart lab and fieldwork." : "Revisit the study chapters and submit again. Your previous passing result, if any, stays recorded."}</p></div> : null}</section>

    <section id="advanced-fieldwork-panel" role="tabpanel" aria-labelledby="advanced-fieldwork-tab" hidden={mode !== "fieldwork"} className="advanced-panel"><p className="academy-eyebrow">Put the lesson to work</p><h3>{module.assignment.title}</h3><p className="advanced-panel-intro">{module.assignment.prompt}</p><div className="advanced-fieldwork-brief"><div><h4>Your deliverables</h4><ul>{module.assignment.deliverables.map(item => <li key={item}>{item}</li>)}</ul></div><div><h4>Review your work against</h4><ul>{module.assignment.rubric.map(item => <li key={item}>{item}</li>)}</ul></div></div><label className="advanced-assignment-label" htmlFor="advanced-assignment">Your analysis, examples and review</label><textarea id="advanced-assignment" value={assignment} maxLength={20000} rows={12} onChange={event => setAssignment(event.target.value)} placeholder="Record your evidence, decision rules, calculations and what you learned. Include chart dates and your data source where relevant." /><div className="advanced-assignment-footer"><span>{assignment.trim().length.toLocaleString()} / 20,000 characters · minimum 120</span><button type="button" className="academy-primary" disabled={saving || assignment.trim().length < 120} onClick={async () => { const result = await submit("assignment", { text: assignment }); if (result) setMessage("Fieldwork saved to your account."); }}><Save size={16} />{saving ? "Saving…" : "Save fieldwork"}</button></div><p className="advanced-fine-print">Fieldwork is recorded as submitted. It is not automatically certified or reviewed by a mentor.</p>{message ? <p className="advanced-save-message" role="status"><CheckCircle2 size={18} />{message}</p> : null}</section>

    {error ? <p className="advanced-error" role="alert">{error}</p> : null}<div className="advanced-next"><span>{progress.completed ? "Module complete. Keep building your process." : "Complete the assessment, chart lab and fieldwork to finish this module."}</span><button type="button" className="academy-secondary" onClick={onNext}>{module.number === 12 ? "Revisit first module" : "Next module"}</button></div>
  </div>;
}

function AssessmentFeedback({ feedback }: { feedback: unknown }) {
  if (typeof feedback === "string") return <p>{feedback}</p>;
  if (!Array.isArray(feedback)) return null;
  return <ul>{feedback.map((item, index) => <li key={index}>{typeof item === "string" ? item : item && typeof item === "object" ? String((item as Record<string, unknown>).explanation || (item as Record<string, unknown>).feedback || "Review this question.") : "Review this question."}</li>)}</ul>;
}
