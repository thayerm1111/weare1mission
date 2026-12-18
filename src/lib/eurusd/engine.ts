// Research only. No broker client, order interface or instrument parameter.
export type Bar = [time: number, open: number, high: number, low: number, close: number];
type Plan = { side: 1 | -1; at: number; reference: number; distance: number };
type Position = Plan & { entry: number; stop: number; target: number };
export type Trade = Position & { end: number; exit: number; pips: number; r: number; reason: string };
export const COST = 1.2; // assumed round trip, pips
export const RISK = 0.001;
export const FRAME = 300;
export const VERSION = "eur-m5-1";
export type Book = {
  version: string; enabled: boolean; last: number; reason: string;
  day: number; starts: number; losses: number; cooldown: number;
  pending: Plan | null; position: Position | null; trades: Trade[];
  count: number; wins: number; net: number; totalR: number; peakR: number; drawdown: number;
  frozen: boolean; gaps: number; pausedAt: number;
};
export function fresh(): Book {
  return { version: VERSION, enabled: true, last: 0, reason: "Waiting for the first completed candle.",
    day: 0, starts: 0, losses: 0, cooldown: 0, pending: null, position: null,
    trades: [], count: 0, wins: 0, net: 0, totalR: 0, peakR: 0, drawdown: 0, frozen: false, gaps: 0, pausedAt: 0 };
}
export function valid([t,o,h,l,c]: Bar) {
  return Number.isSafeInteger(t) && t > 0 && t % FRAME === 0 &&
    [o,h,l,c].every(p => Number.isFinite(p) && p > 0 && p < 10) &&
    l <= Math.min(o,c) && h >= Math.max(o,c);
}
function mean(b: Bar[], length: number) {
  return b.slice(-length).reduce((s,x) => s+x[4],0)/length;
}
// Advance by exactly one completed candle. The signal bar must be available
// BEFORE its scheduled simulated fill. Never backfill decisions after downtime.
export function step(s: Book, b: Bar[], now: number, cost = COST) {
  const bar = b.at(-1);
  if (!bar || !valid(bar) || bar[0] <= s.last || bar[0]+FRAME > now) return;
  const [t,o,h,l,c] = bar;
  const gap = s.last && t-s.last !== FRAME;
  s.last = t;
  if (s.frozen) return;
  if (gap && (s.position || s.pending)) {
    s.gaps++; s.pending = null; s.enabled = false; s.pausedAt = now;
    if (s.position) { s.frozen = true; s.reason = "Price history missing during a trade. Review the open simulation."; return; }
  }
  const day = Math.floor(t/86400);
  if (day !== s.day) { s.day = day; s.starts = s.losses = 0; }
  const time = t%86400;
  if (s.pending && s.pending.at <= t) {
    const plan = s.pending;
    s.pending = null;
    if (!s.enabled || t !== plan.at || Math.abs(o-plan.reference) > plan.distance*0.35) {
      s.reason = "Skipped entry because the fill window or price changed."; return;
    }
    const move = plan.side*plan.distance;
    s.position = { ...plan, entry:o, stop:o-move, target:o+2*move };
    s.starts++;
  }
  if (s.position) {
    const p = s.position, buy = p.side === 1;
    let reason = "", exit = c;
    // Adverse gaps fill at the open. On ambiguous bars, the stop wins.
    if (buy ? l <= p.stop : h >= p.stop) {
      reason = "Stop"; exit = buy ? Math.min(o,p.stop) : Math.max(o,p.stop);
    } else if (buy ? h >= p.target : l <= p.target) {
      reason = "Target"; exit = p.target;
    } else if (time >= 20*3600 || t-p.at >= 47*FRAME) reason = "Time exit";
    if (!reason) { s.reason = "Tracking one simulated position."; return; }
    const pips = (exit-p.entry)*p.side*10000-cost, r = pips/(p.distance*10000+cost);
    s.trades.unshift({ ...p, end:t+FRAME, exit, pips, r, reason });
    s.trades.length = Math.min(s.trades.length,200);
    s.count++; s.net += pips; s.totalR += r;
    s.peakR = Math.max(s.peakR,s.totalR); s.drawdown = Math.max(s.drawdown,s.peakR-s.totalR);
    if (pips < 0) s.losses++; else if (pips > 0) s.wins++;
    s.position = null; s.cooldown = t + 4*FRAME; s.reason = reason + " · cooling down.";
    return;
  }
  if (!s.enabled) { s.reason = "Entries paused."; return; }
  if (s.pending) { s.reason = "Awaiting the scheduled paper fill."; return; }
  if (s.starts >= 4 || s.losses >= 2) { s.reason = "Daily limit reached. Next check tomorrow UTC."; return; }
  if (t < s.cooldown) { s.reason = "Waiting between trades."; return; }
  if (time < 3600 || time >= 19*3600 || [0,6].includes(new Date(t*1000).getUTCDay())) {
    s.reason = "Outside the weekday entry window."; return;
  }
  if (now >= t + 2*FRAME || t < s.pausedAt) { s.reason = "Late candle. Waiting for fresh data."; return; }
  const w = b.slice(-97);
  if (w.length !== 97 || !w.every((x,i)=>valid(x) && x[0] === t-(96-i)*FRAME)) {
    s.reason = "Waiting for 97 consecutive five-minute candles."; return;
  }
  const range = w.slice(-14).reduce((a,x)=>a+x[2]-x[3],0)/14;
  if (range < 0.00015 || range > 0.0008 || h-l > 2.5*range) {
    s.reason = "Range too quiet or unusually volatile."; return;
  }
  const slow = mean(w,96), fast = mean(w,24), side = fast>slow ? 1 : -1;
  if (Math.abs(fast-slow) < range || side*(c-w[0][4]) <= 0 || side*(c-fast) <= 0) {
    s.reason = "Waiting for the two-hour and eight-hour trends to align."; return;
  }
  if (side*(c-o) <= 0 || side*(w[95][4]-w[95][1]) >= 0) {
    s.reason = "Trend aligned. Waiting for a pullback and a close back with the trend."; return;
  }
  s.pending = { at:t+2*FRAME, side, reference:c, distance: Math.max(0.0008,3*range) };
  s.reason = "Pullback confirmed. Waiting one full bar before the paper entry.";
}
