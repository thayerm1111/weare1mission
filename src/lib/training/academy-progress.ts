import { academyLessons, academyMedia } from "./academy";

export type LessonProgress = { position: number; watched: boolean; practiced: boolean };
export type CourseProgress = { version: 2; lastLessonId: string; lessons: Record<string, LessonProgress> };

export const STORAGE_KEY = "one-mission:trading-academy:v2";
export const LEGACY_STORAGE_KEY = "one-mission:trading-academy:v1";
export const EMPTY_LESSON: LessonProgress = { position: 0, watched: false, practiced: false };
export const EMPTY_PROGRESS: CourseProgress = { version: 2, lastLessonId: academyLessons[0].id, lessons: {} };

const durations = new Map(academyMedia.map((film) => [film.lessonId, film.duration]));
const validIds = new Set(academyLessons.map((lesson) => lesson.id));

function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function positionFor(id: string, value: unknown): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(durations.get(id) ?? 0, Math.max(0, value))
    : 0;
}

function normalize(value: unknown): CourseProgress | null {
  if (!record(value) || (value.version !== 1 && value.version !== 2) || !record(value.lessons)) return null;
  const lessons: Record<string, LessonProgress> = {};
  for (const lesson of academyLessons) {
    const saved = value.lessons[lesson.id];
    if (!record(saved)) continue;
    lessons[lesson.id] = {
      position: positionFor(lesson.id, saved.position),
      watched: value.version === 1 ? saved.completed === true : saved.watched === true,
      // The previous completion checkbox never established that a checkpoint was passed.
      practiced: value.version === 2 && saved.practiced === true,
    };
  }
  return {
    version: 2,
    lastLessonId: typeof value.lastLessonId === "string" && validIds.has(value.lastLessonId)
      ? value.lastLessonId : EMPTY_PROGRESS.lastLessonId,
    lessons,
  };
}

function parse(value: string | null): CourseProgress | null {
  if (!value) return null;
  try { return normalize(JSON.parse(value)); }
  catch { return null; }
}

/** Storage failures are surfaced so the UI can explain that this visit will not be saved. */
export function readAcademyProgress(storage: Pick<Storage, "getItem">): CourseProgress {
  return parse(storage.getItem(STORAGE_KEY))
    ?? parse(storage.getItem(LEGACY_STORAGE_KEY))
    ?? { ...EMPTY_PROGRESS, lessons: {} };
}

/** Playback and practice update independently, including late saves from the previous film. */
export function mergeLessonProgress(progress: CourseProgress, id: string, update: Partial<LessonProgress>): CourseProgress {
  if (!validIds.has(id)) return progress;
  const before = progress.lessons[id] ?? EMPTY_LESSON;
  return {
    ...progress,
    lessons: {
      ...progress.lessons,
      [id]: {
        position: update.position === undefined ? before.position : positionFor(id, update.position),
        watched: update.watched === undefined ? before.watched : update.watched === true,
        practiced: update.practiced === undefined ? before.practiced : update.practiced === true,
      },
    },
  };
}

export function serializeAcademyProgress(progress: CourseProgress): string {
  return JSON.stringify(normalize(progress) ?? EMPTY_PROGRESS);
}
