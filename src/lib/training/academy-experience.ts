export const academyPhases = [
  { id: "foundations", title: "Foundations", description: "Learn to read the chart.", lessonIds: ["gold-foundations", "structure-and-bias", "zones-and-price-action"] },
  { id: "setups", title: "Setups", description: "Build a conditional plan.", lessonIds: ["break-and-retest", "liquidity-and-shifts", "fvg-and-order-blocks"] },
  { id: "execution", title: "Execution", description: "Put the process into practice.", lessonIds: ["tradingview-workflow", "tradelocker-execution"] },
] as const;

type LessonExperience = {
  shortTitle: string;
  outcome: string;
  thumbnail: string;
  bridge: { title: string; description: string; href: string };
};

export const academyExperience: Record<string, LessonExperience> = {
  "gold-foundations": {
    shortTitle: "Read the candle.",
    outcome: "Identify what one completed candle actually tells you.",
    thumbnail: "/images/academy/covers/gold-foundations.svg",
    bridge: { title: "Get to know One Mission", description: "Tour the workspace, meet Atlas, and find the account and trade controls in FLOW.", href: "/tutorials?guide=welcome" },
  },
  "structure-and-bias": {
    shortTitle: "Find the structure.",
    outcome: "Turn a sequence of swings into a conditional market read.",
    thumbnail: "/images/academy/covers/structure-and-bias.svg",
    bridge: { title: "Read structure with Strata", description: "Follow the Strata walkthrough and see how a candle close and retest change a setup.", href: "/tutorials?guide=strata" },
  },
  "zones-and-price-action": {
    shortTitle: "Watch the reaction.",
    outcome: "Distinguish a price reaction from a reason to enter.",
    thumbnail: "/images/academy/covers/zones-and-price-action.svg",
    bridge: { title: "Explore the Strata walkthrough", description: "Connect your chart reading to a worked example of structure, a close, and a retest.", href: "/tutorials?guide=strata" },
  },
  "break-and-retest": {
    shortTitle: "Break. Retest. Confirm.",
    outcome: "Recognize what is still missing before a setup meets its rules.",
    thumbnail: "/images/academy/covers/break-and-retest.svg",
    bridge: { title: "Follow a setup with Atlas", description: "See a gold setup from the first market read through the breakout, retest, and planned targets.", href: "/tutorials?guide=atlas" },
  },
  "liquidity-and-shifts": {
    shortTitle: "Read the sequence.",
    outcome: "Separate a sweep and a structure shift from a prediction.",
    thumbnail: "/images/academy/covers/liquidity-and-shifts.svg",
    bridge: { title: "Review the context with Strata", description: "Watch how the workspace presents market structure and the conditions around a setup.", href: "/tutorials?guide=strata" },
  },
  "fvg-and-order-blocks": {
    shortTitle: "Define the zone.",
    outcome: "Locate the outer-candle boundaries of a bullish fair value gap.",
    thumbnail: "/images/academy/covers/fvg-and-order-blocks.svg",
    bridge: { title: "Review a plan with OM AI Plays", description: "Tour the timeframe evidence, entry, and targets in a worked play before forming your own plan.", href: "/tutorials?guide=plays" },
  },
  "tradingview-workflow": {
    shortTitle: "Build your workspace.",
    outcome: "Know when you have drawn a plan and when you have placed an order.",
    thumbnail: "/images/academy/covers/tradingview-workflow.svg",
    bridge: { title: "Connect your process to Atlas", description: "Watch the One Mission walkthrough to connect a chart read with a structured setup review.", href: "/tutorials?guide=atlas" },
  },
  "tradelocker-execution": {
    shortTitle: "Check. Size. Execute.",
    outcome: "Check the contract and planned risk before a hypothetical demo order.",
    thumbnail: "/images/academy/covers/tradelocker-execution.svg",
    bridge: { title: "Find the account and trade controls", description: "The getting-started tour shows where accounts and trade controls live in the One Mission workspace.", href: "/tutorials?guide=welcome" },
  },
};
