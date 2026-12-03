import { academyMedia } from "./academy";
import type { AcademyLearningSummary, AdvancedModuleProgress } from "./advanced-types";

export const FOUNDATION_COVERAGE_REQUIRED = 0.9;
export const FOUNDATION_SESSION_MAX_GAP_MS = 90_000;
export const FOUNDATION_MAX_CREDIT_GAP_MS = 45_000;
export const FOUNDATION_MAX_PLAYBACK_RATE = 2;
export const FOUNDATION_LESSONS = academyMedia.map(({ lessonId, duration }) => ({ id: lessonId, duration }));

type Interval = [number, number];
export type VerifiedFoundationLesson = { intervals: Interval[]; practiced: boolean };
export type FoundationSession = {
  kind: "foundation-v1";
  id: string;
  lessonId: string;
  position: number;
  lastAt: number;
  playing: boolean;
};
export type VerifiedLearningState = {
  foundation: Record<string, VerifiedFoundationLesson>;
  advanced: Record<string, AdvancedModuleProgress>;
  current_session: FoundationSession | null;
  revision: number;
};

export class LearningError extends Error {
  constructor(public readonly code: string, public readonly status: number) { super(code); }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function finite(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

export function emptyModuleProgress(): AdvancedModuleProgress {
  return {
    assessmentPassed: false, assessmentScore: 0, assessmentAttempts: 0,
    replayPassed: false, replayAttempts: 0, assignmentSubmitted: false,
    assignmentSubmittedAt: null, assignmentText: "", completed: false,
  };
}

export function normalizeModuleProgress(value: unknown): AdvancedModuleProgress {
  if (!isRecord(value)) return emptyModuleProgress();
  const score = Math.max(0, Math.min(100, finite(value.assessmentScore)));
  const assignmentText = typeof value.assignmentText === "string" ? value.assignmentText.slice(0, 20_000) : "";
  const submittedAt = typeof value.assignmentSubmittedAt === "string" && Number.isFinite(Date.parse(value.assignmentSubmittedAt))
    ? value.assignmentSubmittedAt : null;
  const assessmentPassed = value.assessmentPassed === true && score >= 80;
  const replayPassed = value.replayPassed === true;
  const assignmentSubmitted = value.assignmentSubmitted === true && assignmentText.trim().length >= 120 && submittedAt !== null;
  return {
    assessmentPassed, assessmentScore: score,
    assessmentAttempts: Math.max(0, Math.floor(finite(value.assessmentAttempts))),
    replayPassed, replayAttempts: Math.max(0, Math.floor(finite(value.replayAttempts))),
    assignmentSubmitted, assignmentSubmittedAt: submittedAt, assignmentText,
    completed: assessmentPassed && replayPassed && assignmentSubmitted,
  };
}

/** Merge covered spans, so replaying or resubmitting the same interval never creates extra credit. */
export function mergeWatchedIntervals(value: unknown, duration: number, addition?: Interval): Interval[] {
  const intervals: Interval[] = [];
  if (Array.isArray(value)) for (const interval of value.slice(0, 256)) {
    if (!Array.isArray(interval) || interval.length !== 2) continue;
    const start = finite(interval[0], -1), end = finite(interval[1], -1);
    if (start >= 0 && end > start && start < duration) intervals.push([start, Math.min(duration, end)]);
  }
  if (addition && addition[1] > addition[0]) intervals.push([Math.max(0, addition[0]), Math.min(duration, addition[1])]);
  intervals.sort((a, b) => a[0] - b[0]);
  const merged: Interval[] = [];
  for (const interval of intervals) {
    const last = merged.at(-1);
    if (last && interval[0] <= last[1]) last[1] = Math.max(last[1], interval[1]);
    else merged.push(interval);
  }
  return merged.slice(0, 256);
}

export function normalizeLearningState(row: unknown): VerifiedLearningState {
  const source = isRecord(row) ? row : {};
  const rawFoundation = isRecord(source.foundation) ? source.foundation : {};
  const foundation: VerifiedLearningState["foundation"] = {};
  for (const lesson of FOUNDATION_LESSONS) {
    const candidate = rawFoundation[lesson.id];
    const saved = isRecord(candidate) ? candidate : {};
    foundation[lesson.id] = { intervals: mergeWatchedIntervals(saved.intervals, lesson.duration), practiced: saved.practiced === true };
  }
  const advanced: VerifiedLearningState["advanced"] = {};
  if (isRecord(source.advanced)) for (const [id, value] of Object.entries(source.advanced).slice(0, 100)) {
    if (/^[a-z0-9][a-z0-9-]{0,79}$/.test(id)) advanced[id] = normalizeModuleProgress(value);
  }
  const raw = source.current_session;
  const session = isRecord(raw) && raw.kind === "foundation-v1" && typeof raw.id === "string"
    && typeof raw.lessonId === "string" && FOUNDATION_LESSONS.some(l => l.id === raw.lessonId)
    && typeof raw.position === "number" && Number.isFinite(raw.position) && raw.position >= 0
    && typeof raw.lastAt === "number" && Number.isFinite(raw.lastAt)
    ? { kind: "foundation-v1" as const, id: raw.id, lessonId: raw.lessonId, position: raw.position, lastAt: raw.lastAt, playing: raw.playing === true }
    : null;
  return { foundation, advanced, current_session: session, revision: Math.max(0, Math.floor(finite(source.revision))) };
}

export function learningSummary(state: VerifiedLearningState, membershipActive: boolean): AcademyLearningSummary {
  const foundation: AcademyLearningSummary["foundation"] = {};
  let foundationCompletedCount = 0;
  for (const lesson of FOUNDATION_LESSONS) {
    const saved = state.foundation[lesson.id];
    const watchedSeconds = (saved?.intervals ?? []).reduce((sum, [start, end]) => sum + end - start, 0);
    const watched = watchedSeconds >= lesson.duration * FOUNDATION_COVERAGE_REQUIRED;
    const practiced = saved?.practiced === true;
    let uncovered = 0;
    for (const [start, end] of saved?.intervals ?? []) {
      // Quarter-second gaps do not make a learner repeatedly resume the same frame.
      // This tolerance changes only the resume suggestion, never coverage or the access gate.
      if (start > uncovered + .25) break;
      uncovered = Math.max(uncovered, end);
    }
    foundation[lesson.id] = {
      watched, practiced, watchedSeconds: Math.floor(watchedSeconds), duration: lesson.duration,
      resumePosition: watched ? 0 : Math.min(lesson.duration, Math.floor(uncovered * 1000) / 1000),
    };
    if (watched && practiced) foundationCompletedCount++;
  }
  return {
    ok: true, authenticated: true, membershipActive, foundation,
    foundationCompletedCount, foundationTotal: FOUNDATION_LESSONS.length,
    advancedUnlocked: membershipActive && foundationCompletedCount === FOUNDATION_LESSONS.length,
    advanced: state.advanced,
  };
}

export type WatchEvent = {
  action: "watch-start" | "watch-heartbeat" | "watch-end";
  lessonId: string;
  position: number;
  sessionId: string;
  playing?: boolean;
};

/** Only server time authorizes credit. Client completion flags, elapsed counters and duration are ignored. */
export function applyWatchEvent(state: VerifiedLearningState, event: WatchEvent, now: number): VerifiedLearningState {
  const lesson = FOUNDATION_LESSONS.find(item => item.id === event.lessonId);
  if (!lesson || !Number.isFinite(event.position) || event.position < 0 || event.position > lesson.duration + 1) throw new LearningError("invalid_playback", 400);
  const position = Math.min(lesson.duration, event.position);
  if (event.action === "watch-start") return {
    ...state, current_session: { kind: "foundation-v1", id: event.sessionId, lessonId: lesson.id, position, lastAt: now, playing: true },
  };
  const session = state.current_session;
  if (!session || session.id !== event.sessionId || session.lessonId !== lesson.id) throw new LearningError("playback_session_changed", 409);
  const elapsedMs = now - session.lastAt;
  if (elapsedMs < 0 || elapsedMs > FOUNDATION_SESSION_MAX_GAP_MS) throw new LearningError("playback_session_expired", 409);
  const advance = position - session.position;
  const elapsedSeconds = elapsedMs / 1000;
  // A seek advances the baseline but earns no skipped coverage. A missed heartbeat earns no long-gap credit.
  const plausibleAdvance = advance > 0 && advance <= elapsedSeconds * (FOUNDATION_MAX_PLAYBACK_RATE + 0.5) + 1;
  const credit = session.playing && elapsedMs <= FOUNDATION_MAX_CREDIT_GAP_MS && plausibleAdvance
    ? Math.min(advance, elapsedSeconds * FOUNDATION_MAX_PLAYBACK_RATE) : 0;
  const before = state.foundation[lesson.id] ?? { intervals: [], practiced: false };
  return {
    ...state,
    foundation: {
      ...state.foundation,
      [lesson.id]: { ...before, intervals: mergeWatchedIntervals(before.intervals, lesson.duration, credit > 0 ? [position - credit, position] : undefined) },
    },
    current_session: event.action === "watch-end" ? null : { ...session, position, lastAt: now, playing: event.playing === true },
  };
}
