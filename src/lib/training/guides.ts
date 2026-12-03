import { WELCOME_TUTORIAL } from "@/lib/onboarding/welcome";
import chapters from "./tool-chapters.json";

export type ToolGuide = keyof typeof chapters;
export type GuideId = ToolGuide | "welcome";

type VideoGuide = {
  title: string;
  description: string;
  duration: string;
  video: string;
  poster: string;
  captions: string;
  chapters: ReadonlyArray<{ start: number; title: string }>;
};

function toolGuide(id: ToolGuide, title: string, description: string, duration: string): VideoGuide {
  const base = `/videos/tool-guides/${id}-v1`;
  return {
    title, description, duration,
    video: base + ".mp4", poster: base + ".webp", captions: base + ".vtt",
    chapters: chapters[id],
  };
}

export const guides: Record<GuideId, VideoGuide> = {
  atlas: toolGuide("atlas", "Atlas", "Follow a gold setup from the first market read through the breakout, retest and targets.", "3:24"),
  genx: toolGuide("genx", "GenX", "Choose a timeframe, read the trigger and trace the entry, stop and targets.", "2:09"),
  strata: toolGuide("strata", "Strata", "Read market structure and see how a candle close and retest change the setup.", "2:10"),
  plays: toolGuide("plays", "OM AI Plays", "Generate a play and check its timeframe evidence, entry and targets.", "2:40"),
  nitrous: toolGuide("nitrous", "Nitrous", "Connect an account, choose a profile and check whether a position opened.", "2:41"),
  welcome: {
    title: "Getting started", description: "Tour the workspace, meet Atlas and find the account and trade controls in FLOW.",
    duration: "1:53", video: WELCOME_TUTORIAL.videoSrc, poster: WELCOME_TUTORIAL.posterSrc,
    captions: WELCOME_TUTORIAL.captionsSrc, chapters: WELCOME_TUTORIAL.chapters,
  },
};

export const guideOrder: readonly GuideId[] = ["atlas", "genx", "strata", "plays", "nitrous", "welcome"];

export function guideFromQuery(value: unknown): GuideId | null {
  return typeof value === "string" && guideOrder.includes(value as GuideId) ? value as GuideId : null;
}
