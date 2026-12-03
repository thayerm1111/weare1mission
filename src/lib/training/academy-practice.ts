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

/** These questions apply the explicit conventions in academy-course.json, not predictions. */
export const academyPracticeChecks: readonly AcademyPracticeCheck[] = [
  {
    lessonId: "gold-foundations", kind: "candle", title: "Find the close.",
    question: "This candle closed higher than it opened. Which marker is the closing price?",
    rule: "On this upward candle, the body runs from the open at its bottom to the close at its top. The wicks show the full price range.",
    correctOptionId: "b",
    options: [
      { id: "a", label: "Point A", feedback: "A marks the highest price reached, at the end of the upper wick. The close is a body boundary, not the wick’s highest point." },
      { id: "b", label: "Point B", feedback: "B is the top of the body: the close of this upward candle. C is its open; A and D are the high and low." },
      { id: "c", label: "Point C", feedback: "C is the bottom of the body, which is the open for this upward candle. The candle finished higher, at B." },
      { id: "d", label: "Point D", feedback: "D is the lowest price reached, at the end of the lower wick. It does not mark where this candle closed." },
    ],
  },
  {
    lessonId: "structure-and-bias", kind: "structure", title: "Read the sequence.",
    question: "Compare the marked highs and lows on this one timeframe. Which description fits?",
    rule: "Describe the confirmed swings on the chosen timeframe. A rising sequence describes what has happened; it does not guarantee the next move.",
    correctOptionId: "rising",
    options: [
      { id: "falling", label: "Lower highs and lower lows", feedback: "The marked highs and lows step upward, not downward. A few declining candles can be pullbacks inside that larger sequence." },
      { id: "overlapping", label: "No clear sequence: overlapping swings", feedback: "The marked swings do have a clear sequence here: each labeled high is higher, and the second labeled low is above the first. Keep the analysis tied to this timeframe." },
      { id: "rising", label: "Higher highs and higher lows", feedback: "H2 is above H1, H3 is above H2, and L2 is above L1. That is a rising sequence on this chart. A later break of a relevant low could change the assessment." },
    ],
  },
  {
    lessonId: "zones-and-price-action", kind: "zone", title: "Read the reaction.",
    question: "What does the highlighted candle actually show at the marked zone?",
    rule: "Separate a price touch, a recovery, and sustained acceptance beyond a zone. One candle does not establish what must happen next.",
    correctOptionId: "recovery",
    options: [
      { id: "recovery", label: "Price recovered above the zone during this candle", feedback: "The lower wick reaches beneath the zone, while the close finishes above it. That shows a recovery during this candle. Your chosen entry rule and the surrounding structure still matter." },
      { id: "guarantee", label: "The next move must be upward", feedback: "A recovery is visible, but the next move is not known. The zone and candle response are evidence to assess, not a promise of continuation." },
      { id: "acceptance", label: "Price has established acceptance below the zone", feedback: "This candle closed back above the zone. It does not show sustained closes below it. Record the wick excursion separately from where the candle finished." },
    ],
  },
  {
    lessonId: "break-and-retest", kind: "break-retest", title: "Wait for your rule.",
    question: "The break is complete. What does this break-and-retest rule need next?",
    rule: "For this example: a close above the original zone, a retest from above, then a bullish close above the zone and the previous candle’s high.",
    correctOptionId: "wait",
    options: [
      { id: "enter", label: "Enter immediately after the break", feedback: "That is early for this stated rule. The break is only the first condition; the retest and the separate confirmation have not appeared." },
      { id: "wait", label: "Wait for a retest of the original zone", feedback: "Yes. Keep the level you marked before the move. Wait for price to test that same zone from above, then evaluate the stated confirmation." },
      { id: "move", label: "Move the zone higher to follow price", feedback: "Moving the zone after the break changes the plan. Keep the original level and check whether the required return and confirmation appear there." },
    ],
  },
  {
    lessonId: "liquidity-and-shifts", kind: "sweep", title: "Finish the sequence.",
    question: "Price moved below the prior low and closed back above it. What is still missing from this lesson’s sweep-and-shift sequence?",
    rule: "This course separates the excursion, the reclaim, and a completed close beyond the opposing local swing. A reclaim alone is not that full sequence.",
    correctOptionId: "shift",
    options: [
      { id: "finished", label: "Nothing: the lower wick confirms the whole reversal", feedback: "The wick and reclaim do not complete the opposing-swing break. Keep these events separate; a chart also cannot prove who caused the move." },
      { id: "new-low", label: "Another lower low must appear first", feedback: "A new lower low is not part of this stated confirmation rule. The missing event is a completed close above the marked opposing swing." },
      { id: "shift", label: "A completed close above the marked opposing swing", feedback: "The excursion and reclaim are visible. This example still needs a later completed close above the marked local swing. Even that would not prove an hourly reversal." },
    ],
  },
  {
    lessonId: "fvg-and-order-blocks", kind: "fvg", title: "Mark the boundaries.",
    question: "Which two prices bound the bullish fair value gap under this lesson’s definition?",
    rule: "Use the non-overlapping outer-candle wicks: the first candle’s high and the third candle’s low. The middle candle’s body does not define those boundaries.",
    correctOptionId: "outer-wicks",
    options: [
      { id: "middle", label: "The top and bottom of candle 2’s body", feedback: "The middle candle’s body is not used for this rule. Compare the first candle’s high with the third candle’s low." },
      { id: "outer-wicks", label: "Candle 1 high (2,650) to candle 3 low (2,653)", feedback: "Correct. The first high is 2,650 and the third low is 2,653, so the example band is three dollars per ounce wide. This pattern does not guarantee a return or a profitable trade." },
      { id: "full-range", label: "Candle 1 low to candle 3 high", feedback: "That spans much more than the non-overlap between the outer wicks. The relevant boundaries here are the first high and the third low." },
    ],
  },
  {
    lessonId: "tradingview-workflow", kind: "drawing", title: "Know what you placed.",
    question: "You added this long-position drawing to a chart. What has happened?",
    rule: "A TradingView long/short position drawing visualizes a plan. It is separate from submitting an order through an account’s trading controls.",
    correctOptionId: "drawing-only",
    options: [
      { id: "drawing-only", label: "The plan is drawn; the drawing itself submits no order", feedback: "Exactly. The target, entry, and stop show a proposed plan. The drawing itself has not opened a position or placed protective orders." },
      { id: "live-order", label: "A live position is now open", feedback: "Adding a position drawing does not submit a live order. Order entry is a separate workflow, and the selected account and order details must be checked." },
      { id: "protected", label: "The drawn stop now protects a real position", feedback: "A drawn stop is a chart annotation, not a broker order. A real or demo position’s protective orders must be placed and verified through the account workflow." },
    ],
  },
  {
    lessonId: "tradelocker-execution", kind: "risk", title: "Check the size.",
    question: "For this hypothetical USD contract only, which allowed size matches the $10 price-risk budget before costs?",
    rule: "Use the displayed contract and stop distance: $10 ÷ ($5 per ounce × 100 ounces per lot). Check the allowed size increment and minimum separately.",
    correctOptionId: "two-hundredths",
    options: [
      { id: "two-tenths", label: "0.20 lots", feedback: "At this assumed contract size, 0.20 × 100 × $5 is $100 of price loss, before costs—ten times the example budget." },
      { id: "one-lot", label: "1.00 lot because there is enough margin", feedback: "One lot would represent $500 of price loss over this stop distance. Available margin does not make that match the $10 budget; margin and planned loss are different quantities." },
      { id: "two-hundredths", label: "0.02 lots", feedback: "0.02 × 100 ounces × $5 equals $10 of price loss at the stated stop price, before costs or execution differences. It meets this example’s 0.01-lot minimum and step. Actual contracts must be checked." },
    ],
  },
];

export function academyPracticeFor(lessonId: string): AcademyPracticeCheck | undefined {
  return academyPracticeChecks.find(check => check.lessonId === lessonId);
}

export function assessAcademyPractice(lessonId: string, optionId: string): { correct: boolean; feedback: string } | null {
  const check = academyPracticeFor(lessonId);
  const option = check?.options.find(item => item.id === optionId);
  return check && option ? { correct: option.id === check.correctOptionId, feedback: option.feedback } : null;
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
