// Price-path checks only. This never assumes a broker order or fill.
type PricePlan = {
  direction: string; entry: number; stopLoss: number; takeProfits: number[];
  status?: string; gate_decision?: string; chased?: boolean;
};
type Saved = {
  signal: PricePlan; as_of?: string; orderType: string; status: string; marketClosed?: boolean;
};

const positive = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x) && x > 0;

export function validLevels(s: PricePlan) {
  if (!s || !positive(s.entry) || !positive(s.stopLoss) || !Array.isArray(s.takeProfits) || !s.takeProfits.length) return false;
  const side = s.direction === "LONG" ? 1 : s.direction === "SHORT" ? -1 : 0;
  return (s.entry - s.stopLoss) * side > 0 && s.takeProfits.every((p, i, all) =>
    positive(p) && (p - (i ? all[i - 1] : s.entry)) * side > 0);
}

export function issuedMs(at?: string) {
  return typeof at === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(at) ? Date.parse(at) : NaN;
}

export function trackable(r: Saved) {
  return r?.signal?.status === "setup" && r.signal.gate_decision === "TRADE" &&
    r.marketClosed === false && !r.signal.chased && typeof r.orderType === "string" && /^(market|limit)$/i.test(r.orderType) &&
    Number.isFinite(issuedMs(r.as_of)) && validLevels(r.signal);
}

export function ticketFresh(at: string | undefined, now: number) {
  const age = now - issuedMs(at);
  return age >= 0 && age < 15 * 60_000;
}

// The instant ticket routes at current price. A pending entry cannot use it.
export function instantPlay(r: Saved, now: number) {
  return r.status === "open" && trackable(r) &&
    /^market$/i.test(r.orderType) && ticketFresh(r.as_of, now);
}

export type CheckBar = { at: number; high: number; low: number };
export type CheckPlan = Saved & { interval: string };
type Outcome = { status: "open"; note: string } | { status: "win"; at: string; hitTp: number } | { status: "loss"; at: string };
const pending = (note: string): Outcome => ({ status: "open", note });

// Same horizons as signalLog. Use a fixed resolution per style so repeated checks
// never silently change bar size. The largest window contains 4,033 bars.
export function checkWindow(plan: CheckPlan, now: number) {
  if (!trackable(plan) || plan.status !== "open") return null;
  const hours = plan.interval === "15min" ? 24 : plan.interval === "1h" ? 96 : plan.interval === "1day" ? 336 : 0;
  const issued = issuedMs(plan.as_of);
  if (!hours || now < issued) return null;
  const step = hours === 24 ? 60_000 : 300_000;
  const start = Math.floor(issued / step) * step;
  const expiry = issued + hours * 3_600_000;
  const end = Math.floor(Math.min(now, expiry) / step) * step;
  return { issued, start, expiry, end, step };
}

export function checkPrices(plan: CheckPlan, rows: CheckBar[], now: number): Outcome {
  const w = checkWindow(plan, now);
  if (!w) return pending("Only confirmed setups with complete levels and a generation time can be checked.");
  const s = plan.signal, long = s.direction === "LONG";
  let entered = /^market$/i.test(plan.orderType);
  const missing = "Price history is incomplete. This play stays unscored.";
  let expected = w.start;
  for (const { at, high, low } of rows) {
    if (at >= w.end) break;
    if (at !== expected || !positive(high) || !positive(low) || low > high) return pending(missing);
    expected += w.step;
    const entryTouched = low <= s.entry && high >= s.entry;
    const stopped = long ? low <= s.stopLoss : high >= s.stopLoss;
    const targets = s.takeProfits.filter(p => long ? high >= p : low <= p).length;
    if (at < w.issued) {
      // The signal was released inside this candle. Its extremes may predate the call.
      if (entered ? stopped || targets > 0 : (long ? low <= s.entry : high >= s.entry))
        return pending("A level was crossed during the generation candle. Timing is unclear, so this play stays unscored.");
      continue;
    }
    if (!entered && !entryTouched) {
      if (long ? high < s.entry : low > s.entry) return pending("Price gapped through the entry. A touch cannot be verified.");
      continue;
    }
    if (targets && (!entered || stopped))
      return pending("Several levels were crossed in one candle. Their order is unclear, so this play stays unscored.");
    entered = true;
    if (stopped) return { status: "loss", at: new Date(at).toISOString() };
    if (targets) return { status: "win", hitTp: targets, at: new Date(at).toISOString() };
  }
  if (expected !== w.end) return pending(missing);
  if (now >= w.expiry) return pending(entered ? "Tracking ended without a target or stop." : "Tracking ended without an entry touch.");
  return pending(entered ? "No target or stop reached on completed candles." : "Waiting for price to touch the limit entry.");
}
