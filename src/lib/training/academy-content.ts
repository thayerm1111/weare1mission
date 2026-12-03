import "server-only";
import course from "./academy-course.json";
import type { AcademyLesson } from "./academy";
export { academyPracticeChecks } from "./academy-practice-content";

// This module must never be imported by a Client Component: lesson narration,
// notes and exercise answers are delivered by the server, not public JS chunks.
export const academyCurriculum = course as AcademyLesson[];
