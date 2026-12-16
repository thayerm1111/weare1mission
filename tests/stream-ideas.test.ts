import { call, member, idOf, setNow, T, T0 } from "./_routes";
import assert from "node:assert/strict";
import test from "node:test";
import { OWNER_ID } from "../src/lib/sports/gate";
import { AuthClient } from "@supabase/supabase-js";
import { manualDelegateAccess } from "../src/lib/stream-manual-access";
import { snapshotStreamDraft, snapshotStreamSource, StreamIdeaSourceError } from "../src/lib/stream-idea-source";
import { streamIdeaFromRow, streamIdeaIsAvailable, streamIdeaSource, streamIdeaText, validStreamLevels,
  STREAM_IDEA_LABELS, STREAM_IDEA_TTL_MS, STREAM_SOURCE_MAX_AGE_MS, type StreamIdeaDraft } from "../src/lib/stream-ideas";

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

const admin = member("stream-owner", { role: "admin", id: OWNER_ID });
const delegate = member("Delegate");
const second = member("second");
const pending = member("pending");
const unconfirmed = member("unconfirmed");
const roster = {
  "delegate@example.test": idOf(delegate),
  "second@example.test": idOf(second),
  "pending@example.test": "email-link",
};
process.env.STREAM_MANUAL_SENDERS = JSON.stringify(roster);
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
  const result = await originalFetch(input, init);
  if (url.pathname === "/auth/v1/user" && result.ok) {
    const user = await result.json();
    if (user.id !== idOf(unconfirmed)) user.email_confirmed_at = iso();
    return Response.json(user);
  }
  return result;
};
const post = (body: unknown, token: string | null = admin) => call("stream/ideas", "POST", "/api/stream/ideas", token, body);
function reset() {
  T("stream_trade_ideas").length = 0;
  T("cc_ideas").length = 0;
  T("genx_signals").length = 0;
  T("genfx_signals").length = 0;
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

function draft(overrides: Partial<StreamIdeaDraft> = {}): StreamIdeaDraft {
  return { symbol: "EUR/USD", side: "buy", entry: 1.123456, stop: 1.120001,
    targets: [{ label: "TP1", price: 1.127777 }, { label: "TP2", price: 1.130009 }],
    orderType: "market", headline: "My EUR/USD call", entryCondition: "Wait for the support retest.", generatedAt: iso(), ...overrides };
}

test("every generated tool and personal-call source has a validated, public reference snapshot", () => {
  for (const source of Object.keys(STREAM_IDEA_LABELS)) {
    assert.ok(streamIdeaSource(source));
    const snapshot = snapshotStreamDraft(source, sourceId, draft(), T0);
    assert.equal(snapshot.source, source);
    assert.equal(snapshot.execution_allowed, false);
    assert.equal(snapshot.entry_mode, "conditional");
    const idea = streamIdeaFromRow({ ...snapshot, id: ideaId, session_id: session });
    assert.ok(idea);
    assert.match(streamIdeaText(idea), new RegExp(STREAM_IDEA_LABELS[source]));
    assert.equal(idea.entry, 1.123456);
    assert.deepEqual(idea.targets.map(target => target.price), [1.127777, 1.130009]);
  }
  for (const source of ["unknown", "__proto__", "toString", null, 7]) assert.equal(streamIdeaSource(source), false);
  assert.equal(streamIdeaFromRow({ ...snapshotStreamDraft("gold", sourceId, draft(), T0), id: ideaId,
    session_id: session, execution_allowed: true }), null, "paper tools cannot become executable through a malformed row");
});

test("drafts preserve original generation, expiry, labels and exact buy or sell levels", () => {
  const originalExpiry = iso(T0 + 90_000);
  const buy = snapshotStreamDraft("strata", "strata:generated-123", draft({ expiresAt: originalExpiry }), T0);
  assert.equal(buy.generated_at, iso());
  assert.equal(buy.expires_at, originalExpiry);
  const sell = snapshotStreamDraft("manual", sourceId, draft({ symbol: " gbp / jpy ", side: "sell", entry: 193.456,
    stop: 193.789, targets: [{ label: "First target", price: 193.123 }, { label: "Runner", price: 192.987 }], orderType: "limit" }), T0);
  assert.equal(sell.symbol, "GBP/JPY");
  assert.equal(sell.side, "sell");
  assert.equal(sell.order_type, "limit");
  assert.equal(sell.expires_at, iso(T0 + STREAM_IDEA_TTL_MS));
  assert.deepEqual(sell.targets, [{ label: "First target", price: 193.123 }, { label: "Runner", price: 192.987 }]);
});

test("draft validation rejects malformed, oversized, stale, future or expired call details", () => {
  for (const patch of [
    { side: "hold" }, { symbol: "<EUR/USD>" }, { symbol: "A".repeat(25) }, { entry: "1.123456" },
    { entry: Infinity }, { entry: 1e15 }, { stop: 0 }, { stop: 1.13 }, { targets: [] },
    { targets: [{ label: "TP1", price: 1.11 }] }, { targets: [{ label: "TP1", price: 1e15 }] },
    { orderType: "stop" }, { entryCondition: {} }, { headline: ["Not text"] },
    { generatedAt: 1 }, { generatedAt: "unknown" }, { generatedAt: iso(T0 - STREAM_SOURCE_MAX_AGE_MS - 1) },
    { generatedAt: iso(T0 + 30_001) }, { expiresAt: "unknown" }, { expiresAt: iso(T0) },
  ]) assert.throws(() => snapshotStreamDraft("manual", sourceId, { ...draft(), ...patch }, T0), StreamIdeaSourceError, JSON.stringify(patch));
  for (const value of [null, [], "call"]) assert.throws(() => snapshotStreamDraft("manual", sourceId, value, T0), StreamIdeaSourceError);
  assert.throws(() => snapshotStreamDraft("manual", "not-a-uuid", draft(), T0), StreamIdeaSourceError);
  assert.throws(() => snapshotStreamDraft("strata", "contains/a/slash", draft(), T0), StreamIdeaSourceError);
  const clean = snapshotStreamDraft("manual", sourceId, draft({ headline: "  Personal\ncall\u0000  ", entryCondition: "  Retest\tfirst  " }), T0);
  assert.equal(clean.headline, "Personal call");
  assert.equal(clean.entry_condition, "Retest first");
});

test("manual delegates can send copy-only drafts but cannot use any host or tool actions", async () => {
  for (const token of [delegate, second]) {
    reset();
    const access = await call("stream/ideas", "GET", "/api/stream/ideas?capabilities=1", token);
    assert.equal(access.json.canSendManual, true);
    assert.equal(access.json.canShare, false);
    assert.ok(!access.text.includes("@example.test"));
    const body = { source: "manual", sourceId, draft: { ...draft(), execution_allowed: true } };
    const sent = await post(body, token);
    assert.equal(sent.status, 200, sent.text);
    assert.equal(sent.json.idea.executionAllowed, false);
    const revoke = { action: "withdraw", id: sent.json.idea.id };
    for (const other of [revoke, { ...body, ...revoke }, { source: "atlas", sourceId },
      { ...body, source: "strata" }, { ...body, action: "other" }]) {
      assert.equal((await post(other, token)).status, 403);
    }
    assert.equal((await call("stream/publish", "POST", "/api/stream/publish", token)).status, 403);
    assert.equal((await call("stream/zoom", "GET", "/api/stream/zoom", token)).status, 403);
    assert.equal((await call("stream/chat", "POST", "/api/stream/chat", token, { action: "pause", paused: true })).status, 403);
    assert.equal(T("stream_trade_ideas").length, 1);
    assert.ok(!T("stream_trade_ideas")[0].revoked_at);
    relay = { live: false };
    assert.equal((await post(body, token)).status, 409);
  }
});

test("a reserved email requires a signed inbox login for that account", async () => {
  const user = { email: "Pending@example.test", id: idOf(pending), email_confirmed_at: iso() };
  const check = (method: string, overrides = {}) => manualDelegateAccess(user, {
    getClaims: async () => ({ data: { claims: { sub: user.id, email: user.email, amr: [{ method }], ...overrides } }, error: null }),
  } as unknown as Parameters<typeof manualDelegateAccess>[1]);
  assert.equal(await manualDelegateAccess(user, { getClaims: async () => { throw Error("unavailable"); } }), "verify");
  assert.equal(await check("password"), "verify");
  assert.equal(await check("otp", { phone: "+15555555555" }), "verify");
  assert.equal(await check("magiclink", { sub: idOf(regular) }), "verify");
  assert.equal(await check("magiclink", { email: "other@example.test" }), "verify");
  assert.equal(await check("magiclink"), "send");
  assert.equal(await check("otp"), "send");
});

test("a verified inbox session can send only personal calls and loses access after password login", async t => {
  reset();
  const body = { source: "manual", sourceId, draft: draft() };
  let method = "magiclink";
  t.mock.method(AuthClient.prototype, "getClaims", async () => ({
    data: { claims: { email: "pending@example.test", sub: idOf(pending), amr: [{ method }] } },
    error: null,
  }));
  const access = await call("stream/ideas", "GET", "/api/stream/ideas?capabilities=1", pending);
  assert.equal(access.json.canSendManual, true);
  assert.equal(access.json.canShare, false);
  assert.equal((await call("stream/publish", "POST", "/api/stream/publish", pending)).status, 403);
  const sent = await post(body, pending);
  assert.equal(sent.status, 200, sent.text);
  assert.equal(sent.json.idea.executionAllowed, false);
  assert.equal((await post({ ...body, action: "withdraw", id: sent.json.idea.id }, pending)).status, 403);
  assert.equal((await post({ ...body, source: "strata" }, pending)).status, 403);
  method = "password";
  assert.equal((await post({ ...body, amr: ["magiclink"] }, pending)).status, 403);
  assert.equal(T("stream_trade_ideas").length, 1);
});

test("manual posting fails closed for mismatched IDs, unconfirmed emails, and invalid configuration", async () => {
  reset();
  const body = { source: "manual", sourceId, draft: draft(), email: "delegate@example.test", id: idOf(delegate) };
  try {
    for (const [token, config] of [
      [regular, JSON.stringify({ "stream-member@example.test": idOf(delegate) })],
      [unconfirmed, JSON.stringify({ "unconfirmed@example.test": idOf(unconfirmed) })],
      [delegate, JSON.stringify({ ...roster, "extra@example.test": idOf(regular) })],
      [delegate, JSON.stringify({ "other@example.test": idOf(delegate) })],
      [delegate, "{"], [delegate, ""],
    ]) {
      process.env.STREAM_MANUAL_SENDERS = config;
      assert.equal((await post(body, token)).status, 403);
    }
    assert.equal(T("stream_trade_ideas").length, 0);
  } finally { process.env.STREAM_MANUAL_SENDERS = JSON.stringify(roster); }
});

test("only owner and manual delegates may publish personal calls, without execution flags or private fields", async () => {
  reset();
  const body = { source: "manual", sourceId, draft: { ...draft(), execution_allowed: true, executionAllowed: true,
    entryMode: "market", user_id: "secret-account", private_note: "keep private" }, execution_allowed: true };
  assert.equal((await post(body, null)).status, 403);
  assert.equal((await post(body, regular)).status, 403);
  assert.equal((await post(body, peer)).status, 403);
  assert.equal((await post(body, pending)).status, 403);
  assert.equal(T("stream_trade_ideas").length, 0);
  const response = await post(body);
  assert.equal(response.status, 200, response.text);
  assert.equal(response.json.sent, true);
  assert.equal(response.json.idea.source, "manual");
  assert.equal(response.json.idea.executionAllowed, false);
  assert.equal(response.json.idea.entryCondition, draft().entryCondition);
  assert.equal("private_note" in response.json.idea, false);
  assert.equal("user_id" in T("stream_trade_ideas")[0], false);
  assert.equal("private_note" in T("stream_trade_ideas")[0], false);
});

test("new call publication rejects invalid levels, unknown identities and oversized bodies without writing", async () => {
  reset();
  for (const body of [
    { source: "manual", sourceId, draft: draft({ stop: 2 }) },
    { source: "manual", sourceId: "not-uuid", draft: draft() },
    { source: "unknown", sourceId, draft: draft() },
    { source: "toString", sourceId, draft: draft() },
    { source: "strata", sourceId },
    { source: "strata", sourceId, draft: null },
    { source: "manual", sourceId, draft: draft({ headline: "a".repeat(8200) }) },
  ]) assert.equal((await post(body)).status, 400, JSON.stringify(body).slice(0, 200));
  assert.equal(T("stream_trade_ideas").length, 0);
});

test("transient full-level tool results can be shared as references without a persisted engine row", async () => {
  reset();
  for (const source of Object.keys(STREAM_IDEA_LABELS).filter(source => source !== "manual")) {
    const response = await post({ source, sourceId: `result:${source}:1`, draft: draft() });
    assert.equal(response.status, 200, `${source}: ${response.text}`);
    assert.equal(response.json.idea.source, source);
    assert.equal(response.json.idea.executionAllowed, false);
    assert.equal(response.json.idea.stop, draft().stop);
  }
  assert.equal(T("stream_trade_ideas").length, Object.keys(STREAM_IDEA_LABELS).length - 1);
});

test("draft retries return the original publication and cannot alter prices or refresh timestamps", async () => {
  reset();
  const body = { source: "manual", sourceId, draft: draft() };
  const first = await post(body);
  assert.equal(first.status, 200, first.text);
  try {
    setNow(T0 + 1000);
    const retry = await post(body);
    assert.equal(retry.status, 200, retry.text);
    assert.equal(retry.json.alreadySent, true);
    assert.deepEqual(retry.json.idea, first.json.idea);
    assert.equal(T("stream_trade_ideas").length, 1);
    assert.equal((await post({ ...body, draft: { ...body.draft, entry: 1.124 } })).status, 409);
    assert.equal((await post({ ...body, draft: { ...body.draft, generatedAt: iso(T0 + 1000) } })).status, 409);
    assert.equal(T("stream_trade_ideas")[0].published_at, iso());
    assert.equal(T("stream_trade_ideas")[0].expires_at, first.json.idea.expiresAt);
  } finally { setNow(T0); }
  T("stream_trade_ideas")[0].revoked_at = iso();
  assert.equal((await post(body)).status, 409, "a withdrawn call cannot be revived by resending the same identity");
  assert.equal(T("stream_trade_ideas").length, 1);
});

test("a draft cannot be sent while offline or revive an expired publication", async () => {
  reset();
  const body = { source: "manual", sourceId, draft: draft() };
  relay = { live: false };
  assert.equal((await post(body)).status, 409);
  assert.equal(T("stream_trade_ideas").length, 0);
  relay = { live: true, playbackUrl: `https://relay.example/live/${session}/index.m3u8` };
  assert.equal((await post(body)).status, 200);
  try {
    setNow(T0 + STREAM_IDEA_TTL_MS + 1);
    assert.equal((await post(body)).status, 409);
    assert.equal(T("stream_trade_ideas").length, 1);
  } finally { setNow(T0); }
});

test("draft retries recognize equivalent PostgREST timestamps and JSONB target object ordering", async () => {
  reset();
  const body = { source: "manual", sourceId, draft: draft() };
  const first = await post(body);
  assert.equal(first.status, 200, first.text);
  const stored = T("stream_trade_ideas")[0];
  stored.generated_at = iso().replace(".000Z", ".000000+00:00");
  stored.targets = stored.targets.map((target: { label: string; price: number }) => ({ price: target.price, label: target.label }));
  const retry = await post(body);
  assert.equal(retry.status, 200, retry.text);
  assert.equal(retry.json.alreadySent, true);
  assert.equal(retry.json.idea.id, first.json.idea.id);
  assert.equal(Date.parse(retry.json.idea.generatedAt), T0);
  assert.equal(T("stream_trade_ideas").length, 1);
});

test("saved GenX FX shares the administrator's immutable FX prices and rejects another owner's signal", async () => {
  reset();
  const fx = { ...genx(), symbol: "GBP/JPY", entry: 193.456, stop_loss: 193.789, tp1: 193.123, tp2: 192.987, tp3: null };
  T("genfx_signals").push({ ...fx, id: sourceId, user_id: idOf(peer) });
  assert.equal((await post({ source: "genfx", sourceId })).status, 404);
  T("genfx_signals")[0].user_id = idOf(admin);
  const response = await post({ source: "genfx", sourceId, entry: 100, stop: 99 });
  assert.equal(response.status, 200, response.text);
  assert.equal(response.json.idea.symbol, "GBP/JPY");
  assert.equal(response.json.idea.entry, fx.entry);
  assert.equal(response.json.idea.stop, fx.stop_loss);
  assert.equal(response.json.idea.executionAllowed, true);
  assert.equal(response.json.idea.source, "genfx");
});

test("Atlas preserves a persisted non-gold instrument when supplied", () => {
  const row = atlas();
  const snapshot = snapshotStreamSource("atlas", sourceId, { ...row, idea: { ...row.idea, symbol: "EUR/USD" } }, T0);
  assert.equal(snapshot.symbol, "EUR/USD");
  const instrument = snapshotStreamSource("atlas", sourceId, { ...row, idea: { ...row.idea, instrument: "GBP/JPY" } }, T0);
  assert.equal(instrument.symbol, "GBP/JPY");
});
