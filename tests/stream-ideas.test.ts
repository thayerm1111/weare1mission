import { call, member, idOf, T, T0 } from "./_routes";
import assert from "node:assert/strict";
import test from "node:test";
import { snapshotStreamSource, StreamIdeaSourceError } from "../src/lib/stream-idea-source";
import { streamIdeaFromRow, streamIdeaIsAvailable, streamIdeaText, validStreamLevels, STREAM_IDEA_TTL_MS, STREAM_SOURCE_MAX_AGE_MS } from "../src/lib/stream-ideas";

const session = "5fd13893-df78-4772-8292-92d67410ff6f";
const oldSession = "70db7087-4d88-4c17-a4de-f76ed2643266";
const sourceId = "2a382c21-fcc5-4489-a8d7-6a02577662b4";
const ideaId = "b6d01407-073a-4492-9502-6d7355f72844";
const secondIdeaId = "f5a8c1d4-27cf-4fa5-a6f3-26a5b2ce17a5";
const iso = (at = T0) => new Date(at).toISOString();
const clone = <T>(value: T): T => structuredClone(value);
function atlas() {
  return { created_at: iso(), status: "new", result: null, graded_at: null, expires_at: iso(T0 + 600_000), idea: {
    kind: "enter_now", side: "buy", headline: "Buy the gold retest", entry: { type: "market", price: 2640.1234, trigger: null as string | null, text: "Enter on the confirmed retest." },
    stop: { price: 2638.0001 }, targets: [{ label: "TP1", price: 2644.4567 }, { label: "TP2", price: 2648.1234 }],
    execute: { now: true }, expiresAt: T0 + 600_000,
  } };
}
function genx() {
  return { created_at: iso(), symbol: "XAU/USD", action: "SELL_NOW", entry: 2640.12, stop_loss: 2643.45,
    tp1: 2636.12, tp2: 2633.01, tp3: 2630, status: "active", market_snapshot: { data_status: "live", asOf: iso() }, sl_hit: false, tp1_hit: false, resolved_at: null };
}
function play() {
  return { created_at: iso(), status: "open", hit_tp: null, payload: {
    id: T0, symbol: "EUR/USD", orderType: "Market", as_of: iso(), asOf: iso(T0 - 300_000), status: "open", marketClosed: false,
    signal: { direction: "LONG", status: "setup", gate_decision: "TRADE", entry: 1.123456, stopLoss: 1.120001, takeProfits: [1.127777, 1.130009], setup: "Confirmed support retest", as_of: iso() },
  } };
}
function published(overrides: Record<string, unknown> = {}) {
  return { ...snapshotStreamSource("atlas", sourceId, atlas(), T0), id: ideaId, session_id: session, ...overrides };
}

test("trade levels require a positive stop and strictly ordered directional targets", () => {
  assert.equal(validStreamLevels("buy", 10, 9, [{ label: "TP1", price: 11 }, { label: "TP2", price: 12 }]), true);
  assert.equal(validStreamLevels("sell", 10, 11, [{ label: "TP1", price: 9 }, { label: "TP2", price: 8 }]), true);
  for (const [side, entry, stop, targets] of [
    ["buy", 10, 10, [{ label: "TP1", price: 11 }]], ["buy", 10, 11, [{ label: "TP1", price: 12 }]],
    ["sell", 10, 9, [{ label: "TP1", price: 8 }]], ["buy", 10, 9, [{ label: "TP1", price: 10 }]],
    ["buy", 10, 9, [{ label: "TP1", price: 12 }, { label: "TP2", price: 11 }]],
    ["buy", 10, 9, [{ label: "TP1", price: 11 }, { label: "TP2", price: 11 }]],
    ["buy", Infinity, 9, [{ label: "TP1", price: 11 }]], ["buy", 10, 0, [{ label: "TP1", price: 11 }]],
    ["buy", "10", 9, [{ label: "TP1", price: 11 }]], ["buy", 10, 9, []],
    ["buy", 10, 9, [11, 12, 13, 14].map(price => ({ label: "TP", price }))],
  ]) assert.equal(validStreamLevels(side, entry, stop, targets), false, JSON.stringify({ side, entry, stop, targets }));
});

test("Atlas snapshots preserve engine digits, source expiry and condition; conditional breaks remain copy-only", () => {
  const source = atlas();
  const snapshot = snapshotStreamSource("atlas", sourceId, source, T0);
  assert.equal(snapshot.entry, source.idea.entry.price);
  assert.equal(snapshot.stop, source.idea.stop.price);
  assert.deepEqual(snapshot.targets.map(target => target.price), source.idea.targets.map(target => target.price));
  assert.equal(snapshot.expires_at, source.expires_at);
  assert.equal(snapshot.execution_allowed, true);
  assert.equal(snapshot.order_type, "market");
  const conditional = clone(source);
  conditional.idea.kind = "on_break";
  conditional.idea.entry.type = "stop";
  conditional.idea.entry.trigger = "Wait for a 15-minute close above 2640.1234.";
  conditional.idea.execute.now = false;
  const shared = snapshotStreamSource("atlas", sourceId, conditional, T0);
  assert.equal(shared.execution_allowed, false);
  assert.equal(shared.entry_mode, "conditional");
  assert.equal(shared.entry_condition, conditional.idea.entry.trigger);
  assert.equal(shared.entry, source.idea.entry.price);
});

test("GenX maps persisted levels and explicit limit actions; reference data never becomes executable", () => {
  const row = genx();
  const snapshot = snapshotStreamSource("genx", sourceId, row, T0);
  assert.equal(snapshot.side, "sell");
  assert.equal(snapshot.symbol, "XAU/USD");
  assert.deepEqual(snapshot.targets, [{ label: "TP1", price: 2636.12 }, { label: "TP2", price: 2633.01 }, { label: "TP3", price: 2630 }]);
  assert.equal(snapshot.expires_at, iso(T0 + STREAM_IDEA_TTL_MS));
  row.action = "SELL_LIMIT";
  assert.equal(snapshotStreamSource("genx", sourceId, row, T0).order_type, "limit");
  row.market_snapshot.data_status = "reference";
  assert.equal(snapshotStreamSource("genx", sourceId, row, T0).execution_allowed, false);
  row.action = "WAIT_FOR_SELL_TRIGGER";
  assert.throws(() => snapshotStreamSource("genx", sourceId, row, T0), StreamIdeaSourceError);
});

test("Atlas's later follow result can disable or finish the original executable idea", () => {
  const waiting = snapshotStreamSource("atlas", sourceId, { ...atlas(), result: { state: "waiting", canExecute: false, reached: 0, stopped: false } }, T0);
  assert.equal(waiting.execution_allowed, false);
  assert.equal(waiting.entry_mode, "conditional");
  for (const result of [{ state: "missed" }, { state: "open", reached: 1 }, { state: "open", stopped: true }]) {
    assert.throws(() => snapshotStreamSource("atlas", sourceId, { ...atlas(), result }, T0), StreamIdeaSourceError);
  }
});

test("actual OM AI Plays Market and Limit casing preserves the intended order type and exact forex digits", () => {
  const row = play();
  const snapshot = snapshotStreamSource("plays", String(T0), row, T0);
  assert.equal(snapshot.order_type, "market", "The API returns capitalized Market; this must never turn into a limit order");
  assert.equal(snapshot.entry, 1.123456);
  assert.equal(snapshot.stop, 1.120001);
  assert.deepEqual(snapshot.targets.map(target => target.price), [1.127777, 1.130009]);
  row.payload.orderType = "Limit";
  assert.equal(snapshotStreamSource("plays", String(T0), row, T0).order_type, "limit");
  row.payload.marketClosed = true;
  assert.equal(snapshotStreamSource("plays", String(T0), row, T0).execution_allowed, false);
});

test("old, future-dated, expired, completed, missed and target-hit sources cannot be republished", () => {
  for (const created_at of [iso(T0 - STREAM_SOURCE_MAX_AGE_MS - 1), iso(T0 + 30_001), "not-a-date"]) {
    assert.throws(() => snapshotStreamSource("atlas", sourceId, { ...atlas(), created_at }, T0), StreamIdeaSourceError);
  }
  assert.throws(() => snapshotStreamSource("atlas", sourceId, { ...atlas(), expires_at: iso(T0) }, T0), StreamIdeaSourceError);
  for (const status of ["tp1", "tp2", "tp3", "stopped", "invalidated", "expired", "missed"]) {
    assert.throws(() => snapshotStreamSource("atlas", sourceId, { ...atlas(), status }, T0), StreamIdeaSourceError, status);
  }
  for (const patch of [{ sl_hit: true }, { tp1_hit: true }, { resolved_at: iso() }]) {
    assert.throws(() => snapshotStreamSource("genx", sourceId, { ...genx(), ...patch }, T0), StreamIdeaSourceError);
  }
  assert.throws(() => snapshotStreamSource("plays", String(T0), { ...play(), hit_tp: 1 }, T0), StreamIdeaSourceError);
});

test("saving an old OM play today cannot reset its original generation age", () => {
  const row = play();
  row.payload.as_of = iso(T0 - STREAM_SOURCE_MAX_AGE_MS - 1000);
  row.payload.signal.as_of = row.payload.as_of;
  assert.throws(() => snapshotStreamSource("plays", String(T0), row, T0), StreamIdeaSourceError);
});

test("malformed order types or missing first targets fail closed rather than changing the trade meaning", () => {
  const unknownAtlas = atlas();
  unknownAtlas.idea.entry.type = "unknown";
  assert.throws(() => snapshotStreamSource("atlas", sourceId, unknownAtlas, T0), StreamIdeaSourceError);
  const unknownPlay = play();
  unknownPlay.payload.orderType = "stop-market";
  assert.throws(() => snapshotStreamSource("plays", String(T0), unknownPlay, T0), StreamIdeaSourceError);
  assert.throws(() => snapshotStreamSource("genx", sourceId, { ...genx(), tp1: null }, T0), StreamIdeaSourceError,
    "TP2 must never be silently relabeled as TP1");
});

test("unconfirmed, neutral or chased OM plays cannot be shared as a released trade", () => {
  for (const patch of [{ direction: "NEUTRAL" }, { status: "no_trade" }, { gate_decision: "NO_TRADE" }, { chased: true }]) {
    const row = play();
    Object.assign(row.payload.signal, patch);
    assert.throws(() => snapshotStreamSource("plays", String(T0), row, T0), StreamIdeaSourceError);
  }
});

test("public row mapping rejects corrupt levels and exposes only the public snapshot", () => {
  const row = published({ private_note: "not public", user_id: "private-account" });
  const idea = streamIdeaFromRow(row);
  assert.ok(idea);
  assert.equal(idea.sessionId, session);
  assert.equal(idea.sourceId, sourceId);
  assert.equal(idea.entry, row.entry);
  assert.equal("private_note" in idea, false);
  assert.equal("user_id" in idea, false);
  for (const patch of [{ id: "forged" }, { session_id: "none" }, { source: "untrusted" }, { symbol: "<script>" }, { entry: "2640.12" }, { stop: NaN }, { targets: [{ label: "TP1", price: 1 }] }, { execution_allowed: "yes" }]) {
    assert.equal(streamIdeaFromRow({ ...row, ...patch }), null, JSON.stringify(patch));
  }
});

test("withdrawn, expired and previous-session snapshots are unavailable, while copying preserves raw prices", () => {
  const idea = streamIdeaFromRow(published())!;
  assert.equal(streamIdeaIsAvailable(idea, session, T0), true);
  assert.equal(streamIdeaIsAvailable(idea, oldSession, T0), false);
  assert.equal(streamIdeaIsAvailable(idea, null, T0), false);
  assert.equal(streamIdeaIsAvailable({ ...idea, revokedAt: iso() }, session, T0), false);
  assert.equal(streamIdeaIsAvailable({ ...idea, expiresAt: iso() }, session, T0), false);
  const text = streamIdeaText(idea);
  assert.match(text, /Reference entry: 2640\.1234/);
  assert.match(text, /Stop loss: 2638\.0001/);
  assert.match(text, /TP1: 2644\.4567/);
  assert.ok(!text.includes("2,640"));
});

const admin = member("stream-admin", { role: "admin" });
const regular = member("stream-member");
const peer = member("another-admin", { role: "admin" });
let relay: unknown = { live: true, playbackUrl: `https://relay.example/live/${session}/index.m3u8` };
let relayUnavailable = false;
process.env.STREAM_RELAY_URL = "https://relay.example";
const originalFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof URL ? input.href : typeof input === "string" ? input : input.url);
  if (url.host === "relay.example") {
    if (relayUnavailable) throw Error("Relay unavailable");
    return new Response(JSON.stringify(relay), { status: 200 });
  }
  return originalFetch(input, init);
};
const post = (body: unknown, token: string | null = admin) => call("stream/ideas", "POST", "/api/stream/ideas", token, body);
function reset() {
  T("stream_trade_ideas").length = 0;
  T("cc_ideas").length = 0;
  T("genx_signals").length = 0;
  T("user_signals").length = 0;
  relayUnavailable = false;
  relay = { live: true, playbackUrl: `https://relay.example/live/${session}/index.m3u8` };
}

test("publication requires admin authorization and the exact source must belong to that administrator", async () => {
  reset();
  T("cc_ideas").push({ ...atlas(), id: sourceId, user_id: idOf(peer) });
  assert.equal((await post({ source: "atlas", sourceId }, null)).status, 403);
  assert.equal((await post({ source: "atlas", sourceId }, regular)).status, 403);
  assert.equal((await post({ source: "atlas", sourceId })).status, 404);
  assert.equal(T("stream_trade_ideas").length, 0);
});

test("publication loads persisted source levels and ignores price overrides from the browser", async () => {
  reset();
  const source = atlas();
  T("cc_ideas").push({ ...source, id: sourceId, user_id: idOf(admin) });
  const response = await post({ source: "atlas", sourceId, entry: 1, stop: 0.5, targets: [{ label: "TP1", price: 10 }], execution_allowed: false });
  assert.equal(response.status, 200, response.text);
  assert.equal(response.json.sent, true);
  assert.equal(response.json.idea.entry, source.idea.entry.price);
  assert.equal(response.json.idea.stop, source.idea.stop.price);
  assert.deepEqual(response.json.idea.targets.map((t: {price: number}) => t.price), source.idea.targets.map(t => t.price));
  assert.equal(response.json.idea.sessionId, session);
  assert.equal(T("stream_trade_ideas").length, 1);
});

test("offline or unreachable relay fails closed and does not publish a trade", async () => {
  reset();
  T("cc_ideas").push({ ...atlas(), id: sourceId, user_id: idOf(admin) });
  relay = { live: false };
  assert.equal((await post({ source: "atlas", sourceId })).status, 409);
  relayUnavailable = true;
  assert.equal((await post({ source: "atlas", sourceId })).status, 503);
  assert.equal(T("stream_trade_ideas").length, 0);
});

test("guest reads the latest publication even when withdrawn; an earlier idea never silently reappears", async () => {
  reset();
  T("stream_trade_ideas").push(
    published({ published_at: iso(T0 - 1000) }),
    published({ id: secondIdeaId, published_at: iso(), revoked_at: iso(), private_note: "not public" }),
    published({ id: sourceId, session_id: oldSession, published_at: iso(T0 + 1000) }),
  );
  const response = await call("stream/ideas", "GET", "/api/stream/ideas", null);
  assert.equal(response.status, 200, response.text);
  assert.equal(response.json.idea.id, secondIdeaId);
  assert.equal(response.json.idea.revokedAt, iso());
  assert.equal("private_note" in response.json.idea, false);
  assert.equal(streamIdeaIsAvailable(response.json.idea, session, T0), false);
});

test("capability lookup exposes admin sharing only to an administrator", async () => {
  reset();
  assert.equal((await call("stream/ideas", "GET", "/api/stream/ideas?capabilities=1", null)).json.canShare, false);
  assert.equal((await call("stream/ideas", "GET", "/api/stream/ideas?capabilities=1", regular)).json.canShare, false);
  assert.equal((await call("stream/ideas", "GET", "/api/stream/ideas?capabilities=1", admin)).json.canShare, true);
});
