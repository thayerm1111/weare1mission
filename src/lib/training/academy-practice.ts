export type AcademyPracticeKind = "candle" | "structure" | "zone" | "break-retest" | "sweep" | "fvg" | "drawing" | "risk";

export type AcademyPracticeOption = {
  id: string;
  label: string;
  feedback: string;
};

export type AcademyPracticeCheck = {
  lessonId: string;
  kind: AcademyPracticeKind;
  title: string;
  question: string;
  rule: string;
  correctOptionId: string;
  options: readonly AcademyPracticeOption[];
};

/** Assess only the current exercise supplied by the server. */
export function assessPracticeCheck(check: AcademyPracticeCheck | undefined, optionId: string): { correct: boolean; feedback: string } | null {
  const option = check?.options.find(item => item.id === optionId);
  return option && check ? { correct: check.correctOptionId === optionId, feedback: option.feedback } : null;
}

export type AcademyPracticeCandle = { open: number; close: number; high: number; low: number };

/** Normalized teaching candles; these are not a feed or current market prices. */
export const breakRetestCandles: readonly AcademyPracticeCandle[] = [
  [30,35,41,26], [35,44,48,31], [44,40,49,36], [40,52,55,38],
  [52,45,56,43], [45,39,49,34], [39,47,51,36], [47,54,57,44],
  [54,48,58,44], [48,59,63,46], [59,69,73,55],
  [69,65,72,62], [65,60,67,57], [60,64,66,58], [64,74,77,61],
].map(([open, close, high, low]) => ({ open, close, high, low }));

export const breakRetestStages = [
  { visible: 11, name: "Break", text: "The close is above the zone. The retest is still missing." },
  { visible: 14, name: "Retest", text: "Price has tested the same zone. The bullish close above the prior candle’s high is still missing." },
  { visible: 15, name: "Confirmation", text: "The final bullish close is above the zone and the previous candle’s high. The three conditions are present; the later outcome is unknown." },
] as const;

export const PRACTICE_CONTRACT_EXAMPLE = {
  riskBudget: 10, stopDistance: 5, ouncesPerLot: 100, minimumLots: 0.01, lotStep: 0.01,
} as const;

/** Arithmetic for the displayed education example; never submits or sizes an actual order. */
export function calculatePracticeLots(example: {
  riskBudget: number; stopDistance: number; ouncesPerLot: number; minimumLots: number; lotStep: number;
}): number | null {
  if (Object.values(example).some(value => !Number.isFinite(value) || value <= 0)) return null;
  const raw = example.riskBudget / (example.stopDistance * example.ouncesPerLot);
  const lots = Number((Math.floor(raw / example.lotStep + 1e-9) * example.lotStep).toFixed(8));
  if (lots < example.minimumLots || lots <= 0 || lots * example.stopDistance * example.ouncesPerLot > example.riskBudget + 1e-8) return null;
  return lots;
}
