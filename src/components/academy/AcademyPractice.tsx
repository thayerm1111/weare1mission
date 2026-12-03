"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Check, CheckCircle2, ChevronRight, RotateCcw } from "lucide-react";
import {
  assessPracticeCheck, breakRetestCandles, breakRetestStages,
  calculatePracticeLots, PRACTICE_CONTRACT_EXAMPLE,
  type AcademyPracticeCandle, type AcademyPracticeKind, type AcademyPracticeCheck,
} from "@/lib/training/academy-practice";
import "./academy-practice.css";

type Plot = {
  width: number; height: number; left: number; right: number; top: number; bottom: number;
  y: (value: number) => number;
  x: (index: number, count: number) => number;
};

function PracticeChart({ title, description, domain = [20, 85], height, children }: {
  title: string; description: string; domain?: [number, number];
  height?: (width: number) => number;
  children: (plot: Plot) => ReactNode;
}) {
  const wrapper = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(560);
  const id = useId();
  useEffect(() => {
    const element = wrapper.current;
    if (!element) return;
    const measure = () => setWidth(Math.max(220, Math.round(element.getBoundingClientRect().width)));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const chartHeight = height ? height(width) : width < 420 ? 285 : 320;
  const left = 22, right = width - 22, top = 43, bottom = chartHeight - 39;
  const plot: Plot = {
    width, height: chartHeight, left, right, top, bottom,
    y: value => bottom - (value - domain[0]) / (domain[1] - domain[0]) * (bottom - top),
    x: (index, count) => left + (right - left) * (index + 0.5) / count,
  };
  return <div ref={wrapper} className="academy-practice-visual">
    <svg className="academy-practice-svg" viewBox={`0 0 ${width} ${chartHeight}`} height={chartHeight}
      role="img" aria-labelledby={`${id}-title ${id}-description`}>
      <title id={`${id}-title`}>{title}</title><desc id={`${id}-description`}>{description}</desc>
      {children(plot)}
    </svg>
  </div>;
}

function Grid({ plot, values = [30, 45, 60, 75], time = true }: { plot: Plot; values?: number[]; time?: boolean }) {
  return <g aria-hidden="true">
    {values.map(value => <line key={value} x1={plot.left} y1={plot.y(value)} x2={plot.right} y2={plot.y(value)} className="academy-practice-grid" />)}
    {time ? <><text x={plot.left} y={plot.height - 12} className="academy-practice-axis">Earlier</text>
      <text x={plot.right} y={plot.height - 12} textAnchor="end" className="academy-practice-axis">Later</text></> : null}
  </g>;
}

function Candles({ plot, candles, slots = candles.length, highlight = -1 }: {
  plot: Plot; candles: readonly AcademyPracticeCandle[]; slots?: number; highlight?: number;
}) {
  const body = Math.max(7, Math.min(22, (plot.right - plot.left) / slots * 0.56));
  return <g aria-hidden="true">{candles.map((bar, index) => {
    const x = plot.x(index, slots);
    return <g key={index} className={`academy-practice-candle ${bar.close >= bar.open ? "academy-practice-candle-up" : "academy-practice-candle-down"}${index === highlight ? " academy-practice-candle-highlight" : ""}`}>
      <line x1={x} y1={plot.y(bar.high)} x2={x} y2={plot.y(bar.low)} />
      <rect x={x - body / 2} y={plot.y(Math.max(bar.open, bar.close))} width={body}
        height={Math.max(2.5, Math.abs(plot.y(bar.close) - plot.y(bar.open)))} rx={1.5} />
    </g>;
  })}</g>;
}

function Tag({ x, y, children, active = false }: { x: number; y: number; children: string; active?: boolean }) {
  const width = Math.max(31, children.length * 7.3 + 18);
  return <g aria-hidden="true" className={`academy-practice-tag${active ? " academy-practice-tag-active" : ""}`}>
    <rect x={x - width / 2} y={y - 13} width={width} height={26} rx={7} />
    <text x={x} y={y + 5} textAnchor="middle">{children}</text>
  </g>;
}

function CandleClose({ reveal }: { reveal: boolean }) {
  return <PracticeChart title="Find the closing price of an upward candle"
    description="An upward candle has four markers: A at the upper wick’s tip, B at the body’s upper edge, C at the body’s lower edge, and D at the lower wick’s tip.">
    {plot => {
      const x = plot.width * 0.39, body = 52, markerX = plot.width - 62;
      const points = [{ label: "A", name: "High", value: 78 }, { label: "B", name: "Close", value: 65 }, { label: "C", name: "Open", value: 42 }, { label: "D", name: "Low", value: 28 }];
      return <>
        <text x={plot.left} y={26} className="academy-practice-axis">One completed upward candle</text>
        <g className="academy-practice-candle academy-practice-candle-up"><line x1={x} y1={plot.y(78)} x2={x} y2={plot.y(28)} />
          <rect x={x - body / 2} y={plot.y(65)} width={body} height={plot.y(42) - plot.y(65)} rx={4} /></g>
        {points.map(point => <g key={point.label}>
          <line x1={x + body / 2 + 7} y1={plot.y(point.value)} x2={markerX - (reveal ? 31 : 23)} y2={plot.y(point.value)} className="academy-practice-guide" />
          <Tag x={markerX} y={plot.y(point.value)} active={reveal && point.label === "B"}>{reveal ? point.name : point.label}</Tag>
        </g>)}
      </>;
    }}
  </PracticeChart>;
}

function fromCloses(values: number[]): AcademyPracticeCandle[] {
  return values.map((close, index) => {
    const open = index ? values[index - 1] : close - 5;
    return { open, close, high: Math.max(open, close) + 2, low: Math.min(open, close) - 2 };
  });
}

const structureCandles = fromCloses([30, 38, 42, 35, 32, 40, 48, 53, 46, 42, 51, 59, 66, 58, 54]);
structureCandles[2].high = 47; structureCandles[7].high = 58; structureCandles[12].high = 71;
structureCandles[4].low = 27; structureCandles[9].low = 37;

function Structure({ reveal }: { reveal: boolean }) {
  const highs = [2, 7, 12], lows = [4, 9];
  return <PracticeChart title="Compare the confirmed swing highs and lows"
    description="Three marked swing highs H1, H2, and H3 increase in height from left to right. The second marked low L2 is above the first low L1. All marked swings have subsequent candles.">
    {plot => <>
      <Grid plot={plot} />
      {reveal ? <g className="academy-practice-structure-lines">
        <polyline points={highs.map(index => `${plot.x(index, structureCandles.length)},${plot.y(structureCandles[index].high)}`).join(" ")} />
        <polyline points={lows.map(index => `${plot.x(index, structureCandles.length)},${plot.y(structureCandles[index].low)}`).join(" ")} />
      </g> : null}
      <Candles plot={plot} candles={structureCandles} />
      {highs.map((index, label) => <Tag key={`h-${index}`} x={plot.x(index, structureCandles.length)} y={plot.y(structureCandles[index].high) - 19} active={reveal}>{`H${label + 1}`}</Tag>)}
      {lows.map((index, label) => <Tag key={`l-${index}`} x={plot.x(index, structureCandles.length)} y={plot.y(structureCandles[index].low) + 20} active={reveal}>{`L${label + 1}`}</Tag>)}
    </>}
  </PracticeChart>;
}

const zoneCandles = [...fromCloses([57, 53, 48, 43, 39, 36]), { open: 36, close: 42, high: 44, low: 25 }];

function ZoneReaction({ reveal }: { reveal: boolean }) {
  return <PracticeChart title="Observe the candle at a support zone" domain={[18, 70]}
    description="Price approaches a marked support zone. The last candle’s lower wick extends below the zone, but its body closes above the zone.">
    {plot => <>
      <Grid plot={plot} values={[25, 40, 55]} />
      <rect x={plot.left} y={plot.y(34)} width={plot.right - plot.left} height={plot.y(30) - plot.y(34)} className="academy-practice-zone" />
      <line x1={plot.left} x2={plot.right} y1={plot.y(34)} y2={plot.y(34)} className="academy-practice-level" />
      <text x={plot.left} y={plot.y(30) + 23} className="academy-practice-axis">Marked support zone</text>
      <Candles plot={plot} candles={zoneCandles} slots={9} highlight={6} />
      {reveal ? <>
        <line x1={plot.x(6, 9) + 12} x2={plot.right - 88} y1={plot.y(42)} y2={plot.y(42)} className="academy-practice-guide" />
        <Tag x={Math.min(plot.right - 42, plot.x(6, 9) + 58)} y={plot.y(42) - 18} active>Recovery</Tag>
      </> : <Tag x={plot.x(6, 9)} y={plot.y(44) - 20}>Read this</Tag>}
    </>}
  </PracticeChart>;
}

function BreakRetest({ stage }: { stage: number }) {
  const step = breakRetestStages[Math.min(2, stage)];
  return <PracticeChart title={`Break and retest: ${step.name}`} description={`${step.text} Future candles are initially hidden. No later trade result is shown.`}>
    {plot => {
      const futureX = plot.left + (plot.right - plot.left) * step.visible / breakRetestCandles.length;
      const index = [10, 12, 14][Math.min(2, stage)];
      const labelX = Math.min(plot.right - (stage === 2 ? 62 : 35), plot.x(index, breakRetestCandles.length));
      return <>
        <Grid plot={plot} />
        <rect x={plot.left} y={plot.y(60)} width={plot.right - plot.left} height={plot.y(57) - plot.y(60)} className="academy-practice-zone" />
        <line x1={plot.left} x2={plot.right} y1={plot.y(60)} y2={plot.y(60)} className="academy-practice-level" />
        <text x={plot.left} y={plot.y(60) - 13} className="academy-practice-axis">Original resistance zone</text>
        {step.visible < breakRetestCandles.length ? <rect x={futureX} y={plot.top} width={plot.right - futureX} height={plot.bottom - plot.top} className="academy-practice-future" /> : null}
        <Candles plot={plot} candles={breakRetestCandles.slice(0, step.visible)} slots={breakRetestCandles.length} highlight={index} />
        <Tag x={labelX} y={stage === 1 ? plot.y(57) + 25 : plot.y(breakRetestCandles[index].high) - 20} active>{step.name}</Tag>
      </>;
    }}
  </PracticeChart>;
}

const sweepCandles: readonly AcademyPracticeCandle[] = [
  [62,56,65,53], [56,48,58,45], [48,40,50,36], [40,38,42,35],
  [38,47,50,36], [47,51,55,44], [51,44,53,41], [44,37,46,36],
  [37,42,44,27], [42,50,52,39], [50,58,60,48],
].map(([open, close, high, low]) => ({ open, close, high, low }));

function Sweep({ stage }: { stage: number }) {
  const shown = stage ? 11 : 9;
  return <PracticeChart title="Separate the sweep, reclaim, and local shift" domain={[20, 75]}
    description={stage ? "After the excursion below the prior low and reclaim, a later candle has now closed above the marked opposing local swing." : "The last candle traded below the prior low and closed above it. Its close remains below the marked opposing local swing."}>
    {plot => <>
      <Grid plot={plot} values={[25, 40, 55, 70]} />
      <line x1={plot.left} x2={plot.right} y1={plot.y(35)} y2={plot.y(35)} className="academy-practice-level" />
      <line x1={plot.x(5, 12)} x2={plot.right} y1={plot.y(55)} y2={plot.y(55)} className="academy-practice-level" />
      <text x={plot.left} y={plot.y(35) + 22} className="academy-practice-axis">Prior low</text>
      <text x={plot.right} y={plot.y(55) - 15} textAnchor="end" className="academy-practice-axis">Opposing swing</text>
      <Candles plot={plot} candles={sweepCandles.slice(0, shown)} slots={12} highlight={stage ? 10 : 8} />
      <Tag x={Math.min(plot.right - 45, plot.x(stage ? 10 : 8, 12))} y={stage ? plot.y(60) - 29 : plot.y(27) + 23} active>{stage ? "Shift" : "Reclaim"}</Tag>
    </>}
  </PracticeChart>;
}

function FairValueGap({ reveal }: { reveal: boolean }) {
  const bars = [
    { open: 2644, close: 2648, high: 2650, low: 2642 },
    { open: 2648, close: 2655, high: 2657, low: 2647 },
    { open: 2655, close: 2657, high: 2659, low: 2653 },
  ];
  return <PracticeChart title="Find the bullish fair value gap between three candles" domain={[2640, 2662]}
    description="Candle 1 has a high of 2,650. Candle 3 has a low of 2,653. The middle candle moves upward through this price area. The first high and third low do not overlap.">
    {plot => <>
      {reveal ? <rect x={73} y={plot.y(2653)} width={plot.right - 73} height={plot.y(2650) - plot.y(2653)} className="academy-practice-zone" /> : null}
      {[2650, 2653].map(price => <g key={price}>
        <line x1={74} x2={plot.right} y1={plot.y(price)} y2={plot.y(price)} className={reveal ? "academy-practice-level" : "academy-practice-guide"} />
        <text x={plot.left} y={plot.y(price) + 5} className="academy-practice-axis">{price.toLocaleString("en-US")}</text>
      </g>)}
      {bars.map((bar, index) => {
        const x = plot.width * [0.31, 0.56, 0.81][index];
        const body = Math.min(49, plot.width * 0.12);
        return <g key={index}>
          <g className="academy-practice-candle academy-practice-candle-up"><line x1={x} x2={x} y1={plot.y(bar.high)} y2={plot.y(bar.low)} />
            <rect x={x - body / 2} y={plot.y(bar.close)} width={body} height={plot.y(bar.open) - plot.y(bar.close)} rx={3} /></g>
          <text x={x} y={plot.height - 12} textAnchor="middle" className="academy-practice-axis">Candle {index + 1}</text>
        </g>;
      })}
      {reveal ? <Tag x={plot.width * 0.81} y={plot.y(2651.5)} active>FVG</Tag> : null}
    </>}
  </PracticeChart>;
}

const drawingCandles = fromCloses([34, 39, 37, 44, 41, 49, 46, 52]);

function PositionDrawing() {
  return <PracticeChart title="A proposed long-position chart drawing" description="A hypothetical chart has a position drawing with labeled target, entry, and stop lines. These are chart annotations. No order controls, broker connection, or open position are shown.">
    {plot => {
      const boxX = plot.x(8, 14), boxWidth = plot.right - boxX;
      return <>
        <Grid plot={plot} />
        <Candles plot={plot} candles={drawingCandles} slots={14} />
        <rect x={boxX} y={plot.y(75)} width={boxWidth} height={plot.y(50) - plot.y(75)} className="academy-practice-zone" />
        <rect x={boxX} y={plot.y(50)} width={boxWidth} height={plot.y(35) - plot.y(50)} className="academy-practice-drawn-stop" />
        {[{ name: "Target", value: 75 }, { name: "Entry", value: 50 }, { name: "Stop", value: 35 }].map(line => <g key={line.name}>
          <line x1={boxX} x2={plot.right} y1={plot.y(line.value)} y2={plot.y(line.value)} className="academy-practice-level" />
          <text x={plot.right - 7} y={plot.y(line.value) - 9} textAnchor="end" className="academy-practice-axis">{line.name}</text>
        </g>)}
        <Tag x={plot.left + 68} y={24}>Drawing only</Tag>
      </>;
    }}
  </PracticeChart>;
}

function RiskExample({ reveal }: { reveal: boolean }) {
  const result = calculatePracticeLots(PRACTICE_CONTRACT_EXAMPLE);
  return <PracticeChart title="Calculate size from the stated hypothetical contract" height={width => width < 500 ? 350 : 245}
    description="USD account. Planned price-risk budget 10 dollars. Stop distance 5 dollars per ounce. Assumed contract 100 ounces per lot. Minimum size and increment are each 0.01 lots. Costs and execution differences are excluded.">
    {plot => {
      const stacked = plot.width < 500;
      const items = [{ label: "Risk budget", value: "$10" }, { label: "Stop distance", value: "$5 / oz" }, { label: "Contract", value: "100 oz / lot" }];
      const cardWidth = stacked ? plot.right - plot.left : (plot.right - plot.left - 20) / 3;
      return <>
        {items.map((item, index) => {
          const x = stacked ? plot.left : plot.left + (cardWidth + 10) * index;
          const y = stacked ? 24 + index * 66 : 22;
          return <g key={item.label} className="academy-practice-risk-card">
            <rect x={x} y={y} width={cardWidth} height={stacked ? 56 : 82} rx={12} />
            <text x={x + 14} y={y + (stacked ? 33 : 27)} className="academy-practice-axis">{item.label}</text>
            <text x={stacked ? x + cardWidth - 14 : x + 14} y={y + (stacked ? 35 : 59)} textAnchor={stacked ? "end" : "start"}
              className="academy-practice-risk-value">{item.value}</text>
          </g>;
        })}
        <text x={plot.width / 2} y={stacked ? 253 : 145} textAnchor="middle" className="academy-practice-formula">$10 ÷ ($5 × 100)</text>
        <text x={plot.width / 2} y={stacked ? 282 : 176} textAnchor="middle" className="academy-practice-risk-result">{reveal ? `= ${result?.toFixed(2)} lots` : "= ? lots"}</text>
        <text x={plot.width / 2} y={stacked ? 316 : 210} textAnchor="middle" className="academy-practice-axis">Minimum 0.01 · Step 0.01 lots</text>
        <text x={plot.width / 2} y={stacked ? 338 : 232} textAnchor="middle" className="academy-practice-axis">Assumed USD contract · Before costs</text>
      </>;
    }}
  </PracticeChart>;
}

function Illustration({ kind, reveal, stage }: { kind: AcademyPracticeKind; reveal: boolean; stage: number }) {
  switch (kind) {
    case "candle": return <CandleClose reveal={reveal} />;
    case "structure": return <Structure reveal={reveal} />;
    case "zone": return <ZoneReaction reveal={reveal} />;
    case "break-retest": return <BreakRetest stage={stage} />;
    case "sweep": return <Sweep stage={stage} />;
    case "fvg": return <FairValueGap reveal={reveal} />;
    case "drawing": return <PositionDrawing />;
    case "risk": return <RiskExample reveal={reveal} />;
  }
}

/** Mount with key={lessonId}; progress belongs to the parent, never to a video-ended event. */
export function AcademyPractice({ check, practiced, onComplete, onAnswer }: {
  check?: AcademyPracticeCheck; practiced: boolean; onComplete: () => void; onAnswer?: (optionId: string) => void;
}) {
  const [answerId, setAnswerId] = useState<string | null>(null);
  const [stage, setStage] = useState(0);
  const reported = useRef(practiced);
  const questionId = useId();
  const feedbackId = useId();
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  useEffect(() => { if (practiced) reported.current = true; }, [practiced]);
  if (!check) return null;
  const result = answerId ? assessPracticeCheck(check, answerId) : null;
  const correct = result?.correct === true;
  const sequence = check.kind === "break-retest";
  const sweep = check.kind === "sweep";
  const canReveal = correct && ((sequence && stage < 2) || (sweep && stage < 1));

  function chooseAnswer(id: string) {
    const assessment = assessPracticeCheck(check, id);
    if (!assessment) return;
    onAnswer?.(id);
    setAnswerId(id);
    setStage(0);
    if (assessment.correct && !reported.current) {
      reported.current = true;
      onComplete();
    }
  }

  function retry() {
    setAnswerId(null);
    setStage(0);
    optionRefs.current[0]?.focus();
  }

  const revealedExplanation = sequence && stage > 0 ? breakRetestStages[stage].text
    : sweep && stage > 0 ? "A later candle now closes above the marked opposing swing. The local sequence has changed; a larger reversal and a trade outcome are still unproven."
      : result?.feedback;

  return <section className="academy-practice-check" aria-labelledby={`${questionId}-title`}>
    <header className="academy-practice-header">
      <div><p className="academy-practice-eyebrow">Your turn</p><h3 id={`${questionId}-title`}>{check.title}</h3></div>
      {practiced || correct ? <span className="academy-practice-completed"><CheckCircle2 size={16} aria-hidden="true" />Practiced</span> : <span className="academy-practice-duration">One decision</span>}
    </header>
    <div className="academy-practice-canvas">
      <div className="academy-practice-visual-label"><span>{check.kind === "risk" ? "Conditional contract example" : "Hypothetical teaching example"}</span><span>XAUUSD</span></div>
      <Illustration kind={check.kind} reveal={correct} stage={stage} />
      {sequence ? <div className="academy-practice-stages" aria-label="Example conditions">
        {breakRetestStages.map((item, index) => <span key={item.name} data-seen={index <= stage ? "true" : "false"}><span>{index + 1}</span>{item.name}</span>)}
      </div> : null}
    </div>

    <fieldset className="academy-practice-fieldset" aria-describedby={result ? feedbackId : undefined}>
      <legend id={questionId}>{check.question}</legend>
      <div className={`academy-practice-options${check.kind === "candle" ? " academy-practice-options-compact" : ""}`}>
        {check.options.map((option, index) => <button key={option.id} ref={element => { optionRefs.current[index] = element; }} type="button"
          aria-pressed={answerId === option.id} className="academy-practice-option"
          data-result={answerId === option.id ? correct ? "correct" : "reconsider" : undefined}
          onClick={() => chooseAnswer(option.id)}>
          <span className="academy-practice-option-marker" aria-hidden="true">{answerId === option.id && correct ? <Check size={17} /> : String.fromCharCode(65 + index)}</span>
          <span>{option.label}</span>
        </button>)}
      </div>
    </fieldset>

    {result ? <div id={feedbackId} className="academy-practice-feedback" data-correct={correct ? "true" : "false"} role="status" aria-live="polite" aria-atomic="true">
      <div className="academy-practice-feedback-title">{correct ? <CheckCircle2 size={19} aria-hidden="true" /> : <RotateCcw size={18} aria-hidden="true" />}<strong>{correct ? stage > 0 ? "Read what changed." : "You’ve got it." : "Look once more."}</strong></div>
      <p>{revealedExplanation}</p>
      <div className="academy-practice-feedback-actions">
        {canReveal ? <button className="academy-practice-reveal" type="button" onClick={() => setStage(value => value + 1)}>
          {sweep ? "Reveal the shift" : stage === 0 ? "Reveal the retest" : "Reveal the confirmation"}<ChevronRight size={17} aria-hidden="true" />
        </button> : null}
        <button className="academy-practice-retry" type="button" onClick={retry}><RotateCcw size={15} aria-hidden="true" />{correct ? "Try again" : "Choose again"}</button>
      </div>
    </div> : null}
    <details className="academy-practice-rule"><summary>The rule for this exercise</summary><p>{check.rule}</p></details>
  </section>;
}
