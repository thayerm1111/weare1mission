/** Same directional test for the alert, scanner and page. Never improve a ratio by moving a stop or target. */
export const CALL_MIN_R = 1.5;
export const PULLBACK_MS = 5 * 60_000;
type Side = "buy" | "sell";
const price = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n > 0;

export function clearsCallFloor(side: Side, at: number | null, stop: number | null, target: number | null): boolean {
  if ((side !== "buy" && side !== "sell") || !price(at) || !price(stop) || !price(target)) return false;
  const sign = side === "buy" ? 1 : -1;
  const risk = sign * (at - stop), reward = sign * (target - at);
  return risk > 0 && reward > 0 && reward + Number.EPSILON * at * 4 >= CALL_MIN_R * risk;
}

/** WAIT_FOR_*_TRIGGER stays on the confirmation path. A touch alone can only fill an explicit limit. */
export function limitTouchAllowed(row: {
  action: string; side: Side; stop: number | null; tp1: number | null; quality_ok: boolean | null;
  entry_low: number | null; entry_high: number | null;
}, at: number): boolean {
  return row.quality_ok === true && row.action === (row.side === "buy" ? "BUY_LIMIT" : "SELL_LIMIT")
    && price(row.entry_low) && price(row.entry_high) && row.entry_low <= at && at <= row.entry_high
    && clearsCallFloor(row.side, at, row.stop, row.tp1);
}

export type CallInput = {
  armed: boolean; confState: string; lp: number | null;
  entryLow: number | null; entryHigh: number | null; stop: number | null; tp1: number | null;
  armedAtMs: number; nowMs: number;
};
type Decision = { do: "enter" | "arm" | "invalidate" | "wait"; reason: string };

/** A confirmation lasts at most five minutes. Check its age before price, including after a stalled feed. */
export function decideCall(o: CallInput, buffer: number): Decision {
  if (o.confState === "INVALIDATED") return { do: "invalidate", reason: "invalidated" };
  const age = o.nowMs - o.armedAtMs;
  if (o.armed && !(age >= 0 && age <= PULLBACK_MS)) return { do: "invalidate", reason: "arm_expired_5min" };
  if (!o.armed && o.confState !== "CONFIRMED") return { do: "wait", reason: "pending:" + o.confState };
  if (!price(o.lp) || o.confState === "BUSY" || o.confState === "NO_DATA") {
    return { do: "wait", reason: o.armed ? "armed_waiting" : "no_price" };
  }
  if (!price(o.stop) || !price(o.tp1) || !price(o.entryLow) || !price(o.entryHigh) || o.entryHigh < o.entryLow) {
    return { do: "wait", reason: "bad_levels" };
  }
  const buy = o.tp1 > o.stop;
  if (buy ? o.lp <= o.stop : o.lp >= o.stop) return { do: "wait", reason: "through_stop" };
  if (buy ? o.lp >= o.tp1 : o.lp <= o.tp1) return { do: "wait", reason: "through_target" };
  // A collapse toward the stop can look like great R:R. It isn't a confirmed entry at that level.
  const tolerance = Math.max(buffer, (o.entryHigh - o.entryLow) * 0.15);
  if (buy ? o.lp < o.entryLow - tolerance : o.lp > o.entryHigh + tolerance) return { do: "wait", reason: "lost_zone" };
  if (clearsCallFloor(buy ? "buy" : "sell", o.lp, o.stop, o.tp1)) {
    return { do: "enter", reason: o.armed ? "pullback_to_entry" : "confirmed_rr_ok" };
  }
  return o.armed ? { do: "wait", reason: "armed_waiting" } : { do: "arm", reason: "chased_below_floor" };
}
