import media from "./academy-media.json";

export type AcademyScene = {
  id: string;
  title: string;
  kicker: string;
  narration: string;
  visual: { type: string; description: string; labels: string[]; example?: unknown };
  callout: string;
  secondsHint: number;
};

export type AcademyLesson = {
  id: string;
  number: number;
  title: string;
  subtitle: string;
  level: string;
  description: string;
  objectives: string[];
  takeaways: string[];
  practice: string;
  sources: { title: string; url: string }[];
  scenes: AcademyScene[];
};

export type AcademyMedia = {
  lessonId: string;
  src: string;
  poster?: string;
  captions?: string;
  duration: number;
  aspectRatio?: "9/16" | "16/9";
  chapters: { title: string; start: number }[];
};

// Only public lesson identifiers belong in browser bundles. The curriculum is
// supplied by the rendered page instead of being baked into public JS chunks.
export const academyLessons = media.map((film, index) => ({ id: film.lessonId, number: index + 1 }));
export const academyMedia = media as AcademyMedia[];

export function academyTime(seconds: number): string {
  const value = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, "0")}`;
}
