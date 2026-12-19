'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { evaluate } = require('../src/lib/ore/strategy.cjs');

const STEP = 300_000;
const slot = Date.parse('2026-12-17T13:00:00.000Z');

function setup(side = 'buy') {
  const bars = Array.from({ length: 55 }, (_, i) => ({
    t: slot + (i - 56) * STEP, o: 3000, l: 2999, h: 3001, c: 3000
  }));
  bars[43].c = 3000.5; // Last closed hourly candle at 11:55 UTC.
  bars[48].l = 2998; // Sell-side sweep before the breakout.
  Object.assign(bars[52], { o: 3000, h: 3002, l: 2999.5, c: 3001.8 });
  Object.assign(bars[53], { o: 3001.8, h: 3002, l: 3001.2, c: 3001.4 });
  Object.assign(bars[54], { o: 3001, h: 3001.8, l: 3000.6, c: 3001.6 });
  if (side === 'sell') {
    for (const bar of bars) {
      const { o, h, l, c } = bar;
      Object.assign(bar, { o: 6000 - o, h: 6000 - l, l: 6000 - h, c: 6000 - c });
    }
    return { bars, now: slot, bid: 2998.3, ask: 2998.5 };
  }
  return { bars, now: slot, bid: 3001.5, ask: 3001.7 };
}

function expectNo(input, message) {
  const result = evaluate(input);
  assert.equal(result.ok, false);
  assert.match(result.reason, message);
  assert.equal(result.key, undefined);
}

for (const side of ['buy', 'sell']) {
  test(side + ' uses the executable side of the quote and targets 2R', () => {
    const input = setup(side);
    const signal = evaluate(input);
    assert.ok(signal.ok, signal.reason);
    const d = side === 'buy' ? 1 : -1;
    assert.equal(signal.side, side);
    assert.equal(signal.entry, d === 1 ? input.ask : input.bid);
    assert.equal(signal.sweepAt, input.bars[48].t);
    assert.equal(signal.breakoutAt, input.bars[52].t);
    assert.equal(signal.confirmedAt, slot - STEP);
    const risk = d * (signal.entry - signal.sl);
    assert.ok(risk >= 1.5 * signal.atr - 1e-9 && risk <= 3 * signal.atr + 1e-9);
    assert.ok(Math.abs(d * (signal.tp - signal.entry) - 2 * risk) < 1e-9);
    assert.equal(signal.expiresAt, slot + STEP);
  });
}

test('same slot and bars always yield the same key, no lookahead or mutation', () => {
  const x = setup();
  const a = evaluate(x);
  x.bars.push({ t: slot - STEP, o: 20, h: 7000, l: 3, c: 5 });
  x.bars.push({ t: slot, o: 10, h: 7000, l: 2, c: 6 });
  x.now += STEP - 1;
  const snapshot = JSON.stringify(x);
  assert.deepEqual(evaluate(x), a);
  assert.equal(JSON.stringify(x), snapshot);
  x.ask += 0.01;
  assert.equal(evaluate(x).key, a.key);
});

test('no signal on a stale candle or when confirmation has just closed', () => {
  const x = setup();
  expectNo({ ...x, now: slot + STEP }, /Missing/);
  expectNo({ ...x, now: slot - STEP }, /Missing/);
});

test('a developing hourly reversal cannot replace the last two closed hourly bars', () => {
  const x = setup();
  x.bars[43].c = 2999.5;
  x.bars.push({ t: slot - STEP, o: 3000, h: 4000, l: 3000, c: 4000 });
  expectNo(x, /hourly/);
});

test('the hourly bar ending at the confirmation close is available immediately', () => {
  const x = setup();
  x.now += STEP;
  x.bars.forEach(b => { b.t += STEP; });
  x.bars[42].c = 3000.8;
  x.bars[30].c = 3001;
  assert.equal(evaluate(x).ok, true);
});

test('a 4-hour move against the signal is rejected', () => {
  const x = setup();
  Object.assign(x.bars[4], { c: 3003, h: 3004 });
  expectNo(x, /Four-hour/);
});

test('a mere equal low is not a sweep, and a wick that failed to reclaim is rejected', () => {
  const x = setup();
  x.bars[48].l = 2999;
  expectNo(x, /liquidity sweep/);
  x.bars[48].l = 2998;
  x.bars[48].c = 2998.5;
  expectNo(x, /liquidity sweep/);
});

test('a second touch, missing retest and no breakout are rejected', () => {
  const x = setup();
  x.bars[53].l = 3001;
  expectNo(x, /already passed/);
  x.bars[53].l = 3001.2;
  Object.assign(x.bars[54], { l: 3001.1, o: 3001.2 });
  expectNo(x, /first retest/);
  x.bars[52].c = 3001;
  expectNo(x, /range breakout/);
});

test('bad ask or bid, excessive spread, drift and return inside the level are rejected', () => {
  const x = setup();
  for (const ask of [null, undefined, '3001.6', 0, NaN, 3001.4, Infinity])
    expectNo({ ...x, ask }, /quote/);
  expectNo({ ...x, bid: 3001.2, ask: 3002.1 }, /Spread/);
  expectNo({ ...x, bid: 3003, ask: 3003.2 }, /too far/);
  expectNo({ ...x, bid: 3001, ask: 3001.2 }, /inside/);
});

test('missing, out-of-order, malformed and future candles fail closed', () => {
  const x = setup();
  expectNo({}, /clock/);
  expectNo({ ...x, now: slot / 1000 }, /clock/);
  expectNo({ ...x, bars: [] }, /55/);
  expectNo({ ...x, bars: x.bars.concat({ t: slot + STEP }) }, /timestamps/);
  x.bars[5].t = x.bars[4].t;
  expectNo(x, /Gap or duplicate/);
  x.bars[5].t += STEP;
  x.bars[4].l = 3001;
  expectNo(x, /Invalid five/);
  x.bars[4] = null;
  expectNo(x, /Gap/);
});

test('weekend and off-session times are excluded', () => {
  for (const time of ['2026-12-19T13:00Z', '2026-12-17T05:55Z', '2026-12-17T17:00Z'])
    expectNo({ ...setup(), now: Date.parse(time) }, /session/);
});
