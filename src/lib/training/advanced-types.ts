/** Public API shapes only. Protected lesson text and answer keys live in private storage. */
export type FoundationLearningProgress = {
  watched: boolean;
  practiced: boolean;
  watchedSeconds: number;
  duration: number;
  /** First uncovered position for authenticated resume; never derived from browser storage. */
  resumePosition: number;
};

export type AdvancedModuleProgress = {
  assessmentPassed: boolean;
  assessmentScore: number;
  assessmentAttempts: number;
  replayPassed: boolean;
  replayAttempts: number;
  assignmentSubmitted: boolean;
  assignmentSubmittedAt: string | null;
  assignmentText: string;
  completed: boolean;
};

export type AcademyLearningSummary = {
  ok: true;
  authenticated: true;
  membershipActive: boolean;
  foundation: Record<string, FoundationLearningProgress>;
  foundationCompletedCount: number;
  foundationTotal: number;
  advancedUnlocked: boolean;
  advanced: Record<string, AdvancedModuleProgress>;
};

export type AdvancedCandle = { open: number; high: number; low: number; close: number };
export type AdvancedChapter = {
  id: string;
  title: string;
  narration: string;
  keyPoints: string[];
  visual: { type: string; labels: string[]; example?: object };
};

export type AdvancedModule = {
  id: string;
  number: number;
  title: string;
  subtitle: string;
  description: string;
  estimatedMinutes: number;
  objectives: string[];
  chapters: AdvancedChapter[];
  questions: { id: string; prompt: string; options: string[] }[];
  assignment: { title: string; prompt: string; deliverables: string[]; rubric: string[] };
  replay: {
    title: string;
    brief: string;
    candles: AdvancedCandle[];
    levels: { label: string; price: number }[];
    options: string[];
  };
  sources: { title: string; url: string }[];
  media: {
    src: string;
    captions: string;
    duration: number;
    chapters: { title: string; start: number }[];
    poster?: string;
  } | null;
};

export type AdvancedModuleResponse = { ok: true; module: AdvancedModule; progress: AdvancedModuleProgress };

export type FoundationLearningAction =
  | { action: "watch-start"; lessonId: string; position: number }
  | { action: "watch-heartbeat" | "watch-end"; lessonId: string; sessionId: string; position: number; playing: boolean }
  | { action: "practice"; lessonId: string; optionId: string };

export type AdvancedLearningAction =
  | { action: "assessment"; answers: Record<string, number> }
  | { action: "replay"; optionIndex: number }
  | { action: "assignment"; text: string };
