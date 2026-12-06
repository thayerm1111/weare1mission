import test from "node:test";
import assert from "node:assert/strict";
import { goldRows, goldQuote, latestRealYield, parseGoldCalendar } from "../src/lib/gold/data";
import { activeGoldMember } from "../src/lib/gold/store";

test("provider candle cutoff is fixed and excludes a cached forming candle", () => {
  const rows = ["2026-12-03 13:00:00", "2026-12-03 13:05:00"].map(datetime => ({ datetime, open: "4200", high: "4202", low: "4199", close: "4201" }));
  const bars = goldRows(rows, 300_000, Date.parse("2026-12-03T13:09:25Z"));
  assert.equal(bars.length, 1);
  assert.equal(bars[0].t, Date.parse("2026-12-03T13:00:00Z"));
});
test("fresh minute-bucketed quotes use stream receipt time and preserve provider time", () => {
  const now = Date.parse("2026-12-06T20:47:55Z");
  const row = { price: "4200.5", received_at: "2026-12-06T20:47:53.109Z", tick_at: "2026-12-06T20:47:00Z" };
  assert.deepEqual(goldQuote(row, 4200, now), { price: 4200.5, at: Date.parse(row.received_at), providerAt: Date.parse(row.tick_at), source: "reference_stream" });
  assert.equal(goldQuote({ ...row, received_at: "2026-12-06T20:47:30Z" }, 4200, now), null);
  assert.equal(goldQuote({ ...row, tick_at: "2026-12-06T20:46:00Z" }, 4200, now), null);
  assert.equal(goldQuote({ ...row, tick_at: "2026-12-06T20:48:00Z" }, 4200, now), null);
  assert.equal(goldQuote({ ...row, received_at: "2026-12-06T20:48:00Z" }, 4200, now), null);
  assert.equal(goldQuote({ ...row, tick_at: "invalid" }, 4200, now), null);
  assert.equal(goldQuote({ ...row, price: "4500" }, 4200, now), null);
});
test("empty, malformed or cross-week calendar does not claim verified coverage", () => {
  const now = Date.parse("2026-12-03T13:00:00Z");
  assert.equal(parseGoldCalendar([], now).available, false);
  assert.equal(parseGoldCalendar({}, now).available, false);
  assert.equal(parseGoldCalendar([{ title: "US event", country: "USD", impact: "High", date: "invalid" }], now).available, false);
  const result = parseGoldCalendar([
    { title: "US event", country: "USD", impact: "High", date: "2026-12-03T13:30:00Z" },
    { title: "Next week", country: "USD", impact: "High", date: "2026-12-10T13:30:00Z" },
  ], now);
  assert.equal(result.available, false);
});
test("calendar derives coverage from event week, not download time", () => {
  const now = Date.parse("2026-12-10T13:00:00Z");
  const result = parseGoldCalendar([{ title: "US CPI", country: "USD", impact: "High", date: "2026-12-03T08:30:00-05:00" }], now);
  assert.equal(result.events[0].at, Date.parse("2026-12-03T13:30:00Z"));
  assert.equal(result.events[0].impact, "high");
  assert.ok(result.coverageEnd! < now);
});
test("daily real yields preserve their observation date and reject stale/future data", () => {
  const now = Date.parse("2026-12-06T14:00:00Z");
  assert.deepEqual(latestRealYield("observation_date,DFII10\n2026-12-03,2.95\n2026-12-04,.\n", now), { value: 2.95, at: Date.parse("2026-12-03T00:00:00Z") });
  assert.equal(latestRealYield("DATE,DFII10\n2026-10-01,2.3", now), null);
  assert.equal(latestRealYield("DATE,DFII10\n2027-01-01,2.3", now), null);
  assert.equal(latestRealYield("<html>Access denied</html>", now), null);
});
test("member expiry and corrupt expiry block a new paper activation", () => {
  const now = Date.parse("2026-12-06T14:00:00Z");
  assert.equal(activeGoldMember({ status: "active", access_expires_at: "2026-12-05T00:00:00Z" }, now), false);
  assert.equal(activeGoldMember({ status: "active", access_expires_at: "bad" }, now), false);
  assert.equal(activeGoldMember({ status: "pending" }, now), false);
  assert.equal(activeGoldMember({ status: "active", access_expires_at: null }, now), true);
});
