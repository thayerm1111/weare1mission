'use strict';

// Signal generation only. The caller must independently check the executable
// quote age, news, trading permissions and equity, and atomically reserve the
// key per broker account before submitting anything.
const STEP = 300_000;
const HOUR = 12 * STEP;
const HISTORY = 55;
const skip = reason => ({ ok: false, reason });
const price = n => Number.isFinite(n) && n > 0;

/**
 * bars: ascending XAUUSD { t, o, h, l, c } records with UTC millisecond opens.
 * now: UTC milliseconds. Both sides of the current quote are required.
 * The most recent 5 minutes are deliberately a wait period after confirmation.
 * A still-forming bar and the wait bar play no role in the signal.
 */
function evaluate({ bars, now, ask, bid } = {}) {
  if (!Number.isSafeInteger(now) || now < 1e12 || now > 8.64e15)
    return skip('Invalid clock. UTC milliseconds required.');
  const slot = Math.floor(now / STEP) * STEP;
  const day = new Date(slot).getUTCDay();
  const hour = Math.floor(slot / HOUR) % 24;
  if (day === 0 || day === 6 || hour < 6 || hour >= 17)
    return skip('Outside the weekday 06:00–17:00 UTC entry session.');
  if (!price(ask) || !price(bid) || ask < bid)
    return skip('Invalid two-sided gold quote.');
  if (!Array.isArray(bars) || bars.length < HISTORY)
    return skip('Waiting for 55 complete five-minute bars.');

  const end = slot - 2 * STEP;
  let last = bars.length - 1;
  // Ignore any wait and developing bars. Reject impossible timestamps instead
  // of inadvertently reading seconds as milliseconds or silently sorting.
  for (; last >= 0; last--) {
    const t = bars[last]?.t;
    if (!Number.isSafeInteger(t) || t % STEP || t > slot ||
        (last < bars.length - 1 && t >= bars[last + 1].t))
      return skip('Invalid or out-of-order five-minute timestamps.');
    if (t <= end) break;
  }
  if (last < HISTORY - 1 || bars[last].t !== end)
    return skip('Missing the completed confirmation bar or its history.');
  const a = bars.slice(last - HISTORY + 1, last + 1);
  for (let i = 0; i < HISTORY; i++) {
    const b = a[i];
    if (!b || b.t !== end - (HISTORY - 1 - i) * STEP)
      return skip('Gap or duplicate in five-minute history.');
    if (![b.o, b.h, b.l, b.c].every(price) ||
        b.l > Math.min(b.o, b.c) || b.h < Math.max(b.o, b.c))
      return skip('Invalid five-minute candle.');
  }

  const q = a.length - 1;
  const bar = a[q];
  const dir = Math.sign(bar.c - bar.o);
  if (!dir) return skip('Waiting for a directional retest candle.');
  const buy = dir > 0;
  const extreme = (start, stop, high) => high
    ? Math.max(...a.slice(start, stop).map(b => b.h))
    : Math.min(...a.slice(start, stop).map(b => b.l));

  // A UTC hourly close is the close of the five-minute bar opening at :55.
  // Use only hours completed by the time of the retest confirmation.
  const h1End = Math.floor((end + STEP) / HOUR) * HOUR;
  const h1 = q - (end + STEP - h1End) / STEP;
  if (dir * (a[h1].c - a[h1 - 12].c) <= 0)
    return skip('The last two completed hourly closes do not confirm direction.');

  // Look for the most recent close beyond the prior two-hour range.
  let k, level;
  for (k = q - 1; k >= q - 6; k--) {
    level = extreme(k - 24, k, buy);
    if (dir * (a[k].c - level) > 0) break;
  }
  if (k < q - 6) return skip('Waiting for a two-hour range breakout.');
  if (dir * (a[k].c - a[k - 48].c) <= 0)
    return skip('Four-hour momentum opposes the breakout.');
  const touched = b => buy ? b.l <= level : b.h >= level;
  if (a.slice(k + 1, q).some(touched))
    return skip('The first retest already passed.');
  if (!touched(bar) || dir * (bar.c - level) <= 0)
    return skip('Waiting for a first retest that closes beyond the level.');

  // Liquidity sweep proxy. Within the hour through the breakout, a wick
  // must have swept the previous 30-minute low (buy) or high (sell), with
  // both open and close back on the inside of that boundary.
  let sweep;
  for (let j = k; j > k - 12; j--) {
    const edge = extreme(j - 6, j, !buy);
    if (dir * ((buy ? a[j].l : a[j].h) - edge) < 0 &&
        dir * (a[j].o - edge) > 0 && dir * (a[j].c - edge) > 0) {
      sweep = a[j].t;
      break;
    }
  }
  if (sweep === undefined) return skip('No confirming liquidity sweep before breakout.');

  let atr = 0;
  for (let j = q - 13; j <= q; j++)
    atr += Math.max(a[j].h, a[j - 1].c) - Math.min(a[j].l, a[j - 1].c);
  atr /= 14;
  if (!price(atr)) return skip('Invalid average true range.');
  if (ask - bid > 0.25 * atr) return skip('Spread exceeds one quarter of the average true range.');
  if (dir * ((buy ? bid : ask) - level) <= 0)
    return skip('Current quote has fallen back inside the broken range.');
  const entry = buy ? ask : bid;
  if (Math.abs(entry - bar.c) > 0.5 * atr)
    return skip('Current entry is too far from the confirmation close.');
  const distance = Math.max(1.5 * atr, dir * (entry - (buy ? bar.l : bar.h)) + 0.25 * atr);
  const sl = entry - dir * distance;
  const tp = entry + 2 * dir * distance;
  if (distance > 3 * atr || !price(sl) || !price(tp) ||
      dir * (entry - sl) <= 0 || dir * (tp - entry) <= 0)
    return skip('Stop or target outside valid limits.');

  return {
    ok: true, side: buy ? 'buy' : 'sell', entry, sl, tp,
    key: 'xau-m5-v2-' + slot, expiresAt: slot + STEP,
    level, atr, sweepAt: sweep, breakoutAt: a[k].t, confirmedAt: end + STEP,
    reason: 'Hourly trend and four-hour momentum agree. Liquidity sweep, breakout and first retest confirmed.'
  };
}

module.exports = { evaluate };
