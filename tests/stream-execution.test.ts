import assert from "node:assert/strict";
import { test } from "node:test";
import {
  planStreamOrder, readStreamPreview, signStreamPreview, streamAccountKey, streamExecutionReservationKey,
  streamIdeaFingerprint, validateStreamIdeaForExecution,
  type StreamPreviewIntent,
} from "../src/lib/stream-execution";
import { submitStreamIdeaOnce, type StreamSubmissionPort } from "../src/lib/stream-execution-submit";
import type { StreamExecutionResult } from "../src/lib/stream-execution-types";
import type { StreamTradeIdea } from "../src/lib/stream-ideas";

const now = Date.parse("2026-11-30T03:50:00Z");
const idea: StreamTradeIdea = {
  id: "11111111-1111-4111-8111-111111111111", sessionId: "22222222-2222-4222-8222-222222222222",
  source: "plays", sourceId: "33333333-3333-4333-8333-333333333333", symbol: "XAUUSD", side: "buy",
  entry: 4000, stop: 3990, targets: [{ label: "TP1", price: 4020 }, { label: "TP2", price: 4030 }],
  orderType: "market", entryMode: "market", entryCondition: null, headline: "Gold idea",
  generatedAt: new Date(now - 1000).toISOString(), publishedAt: new Date(now).toISOString(),
  expiresAt: new Date(now + 15 * 60_000).toISOString(), revokedAt: null, executionAllowed: true,
};
const account = { equity: 10_000, currency: "USD", riskPct: 1 };
const intent: StreamPreviewIntent = {
  v: 1, userId: "viewer-a", ideaId: idea.id, sessionId: idea.sessionId,
  accountKey: "connection:live:account-a", fingerprint: streamIdeaFingerprint(idea),
  reservationKey: streamExecutionReservationKey({ env: "live", accountId: "account-a" }, { broker: "tradelocker", server: "test-server" }),
  targetIndex: 0, ticketRiskPct: 1, effectiveRiskPct: 1, lots: 0.09,
  estimatedLoss: 99, limitPrice: 4001, expiresAt: now + 45_000,
};
const secret = "a-test-only-key-that-is-not-a-production-key";

test("review token binds the viewer, idea, account, levels and size", () => {
  const token = signStreamPreview(intent, secret);
  assert.deepEqual(readStreamPreview(token, secret, intent.userId, idea.id, now), intent);
  assert.throws(() => readStreamPreview(token, secret, "another-member", idea.id, now));
  assert.throws(() => readStreamPreview(token, secret, intent.userId, "another-idea", now));
  const tampered = token.split(".");
  tampered[0] = Buffer.from(JSON.stringify({ ...intent, lots: 100 })).toString("base64url");
  assert.throws(() => readStreamPreview(tampered.join("."), secret, intent.userId, idea.id, now));
});

test("expired, malformed, overlong, and wrongly signed review tokens cannot execute", () => {
  const token = signStreamPreview(intent, secret);
  assert.throws(() => readStreamPreview(token, secret, intent.userId, idea.id, intent.expiresAt));
  assert.throws(() => readStreamPreview(token, "other-key", intent.userId, idea.id, now));
  for (const bad of [null, {}, "x.y.z", "x".repeat(2401), token + ".extra"]) {
    assert.throws(() => readStreamPreview(bad, secret, intent.userId, idea.id, now));
  }
});

test("review fingerprint changes when any executable trade level or permission changes", () => {
  for (const changed of [
    { ...idea, stop: 3991 }, { ...idea, orderType: "limit" as const },
    { ...idea, targets: [{ label: "TP1", price: 4019 }] },
    { ...idea, executionAllowed: false }, { ...idea, expiresAt: new Date(now).toISOString() },
  ]) assert.notEqual(streamIdeaFingerprint(changed), streamIdeaFingerprint(idea));
});

test("ended, superseded, withdrawn, expired and unconfirmed ideas are refused", () => {
  assert.doesNotThrow(() => validateStreamIdeaForExecution(idea, idea.sessionId, idea.id, now));
  assert.throws(() => validateStreamIdeaForExecution(idea, null, idea.id, now));
  assert.throws(() => validateStreamIdeaForExecution(idea, "next-broadcast", idea.id, now));
  assert.throws(() => validateStreamIdeaForExecution(idea, idea.sessionId, "new-idea", now));
  assert.throws(() => validateStreamIdeaForExecution({ ...idea, revokedAt: new Date(now).toISOString() }, idea.sessionId, idea.id, now));
  assert.throws(() => validateStreamIdeaForExecution(idea, idea.sessionId, idea.id, now + 900_000));
  assert.throws(() => validateStreamIdeaForExecution({ ...idea, executionAllowed: false }, idea.sessionId, idea.id, now));
});

test("market ticket preserves all levels and sizes at the worst approved fill", () => {
  const plan = planStreamOrder(idea, account, 4000.3, 1, 2);
  assert.equal(plan.stop, idea.stop);
  assert.equal(plan.target, idea.targets[1].price);
  assert.equal(plan.entry, idea.entry);
  assert.equal(plan.limitPrice, 4001);
  assert.equal(plan.riskPct, 1, "saved account risk overrides ticket percentage");
  assert.equal(plan.lots, 0.09);
  assert.equal(plan.estimatedLoss, 99);
});

test("a market idea cannot be chased beyond its price cap or crossed brackets", () => {
  assert.throws(() => planStreamOrder(idea, account, 4001.01, 0, 1));
  assert.throws(() => planStreamOrder(idea, account, 3990, 0, 1));
  assert.throws(() => planStreamOrder(idea, account, 4020, 0, 1));
  assert.throws(() => planStreamOrder(idea, account, null, 0, 1));
});

test("a confirmed BUY limit remains an exact pending entry instead of becoming market", () => {
  const limit = { ...idea, orderType: "limit" as const, entryMode: "conditional" as const };
  const plan = planStreamOrder(limit, account, 4003, 0, 1);
  assert.equal(plan.orderType, "limit");
  assert.equal(plan.limitPrice, 4000);
  assert.equal(plan.target, 4020);
  assert.equal(plan.lots, 0.1);
  assert.throws(() => planStreamOrder(limit, account, 4000, 0, 1));
  assert.throws(() => planStreamOrder(limit, account, 3998, 0, 1));
  assert.throws(() => planStreamOrder(limit, account, 4020, 0, 1));
});

test("a confirmed SELL limit keeps the mirrored side checks and exact levels", () => {
  const sell = { ...idea, side: "sell" as const, orderType: "limit" as const,
    stop: 4010, targets: [{ label: "TP1", price: 3980 }] };
  assert.equal(planStreamOrder(sell, account, 3997, 0, 1).limitPrice, 4000);
  assert.throws(() => planStreamOrder(sell, account, 4000, 0, 1));
  assert.throws(() => planStreamOrder(sell, account, 3980, 0, 1));
});

test("minimum broker size is refused when it exceeds the member's risk", () => {
  assert.throws(() => planStreamOrder(idea, { equity: 100, currency: "USD", riskPct: 0.5 }, 4000, 0, 0.5), /minimum size/);
  const larger = planStreamOrder(idea, { equity: 1800, currency: "USD", riskPct: 5 }, 4000, 0, 5);
  assert.equal(larger.riskPct, 2, "existing small-account risk cap applies");
  assert.ok(larger.estimatedLoss <= 1800 * .02);
});

test("unsupported sizing, account currencies, precision and unreviewed targets fail closed", () => {
  assert.throws(() => planStreamOrder({ ...idea, symbol: "BTCUSD" }, account, 4000, 0, 1));
  assert.throws(() => planStreamOrder({ ...idea, symbol: "GBPJPY" }, account, 4000, 0, 1));
  assert.throws(() => planStreamOrder(idea, { ...account, currency: "EUR" }, 4000, 0, 1));
  assert.throws(() => planStreamOrder(idea, account, 4000, 3, 1));
  assert.throws(() => planStreamOrder(idea, account, 4000, 0, 50));
  assert.throws(() => planStreamOrder({ ...idea, stop: 3990.001 }, account, 4000, 0, 1));
});

test("same numeric account id in another connection or environment has a distinct identity", () => {
  const key = streamAccountKey({ connId: "a", env: "live", accountId: "100" });
  assert.notEqual(key, streamAccountKey({ connId: "a", env: "demo", accountId: "100" }));
  assert.notEqual(key, streamAccountKey({ connId: "b", env: "live", accountId: "100" }));
});

test("duplicate logins to the same physical account share one execution reservation", () => {
  const account = { env: "live", accountId: "100" };
  const key = streamExecutionReservationKey(account, { broker: "tradelocker", server: "Genesis" });
  assert.equal(key, streamExecutionReservationKey(account, { broker: "TradeLocker", server: " genesis " }));
  assert.notEqual(key, streamExecutionReservationKey({ ...account, env: "demo" }, { broker: "tradelocker", server: "Genesis" }));
  assert.notEqual(key, streamExecutionReservationKey(account, { broker: "tradelocker", server: "Another server" }));
});

function fakeSubmission(send: StreamSubmissionPort["send"], failSave = false) {
  let reserved = false;
  let stored: StreamExecutionResult | null = null;
  let sends = 0;
  const port: StreamSubmissionPort = {
    reserve: async () => { if (reserved) return null; reserved = true; return { id: "receipt" }; },
    existing: async () => stored,
    send: async id => { sends++; return send(id); },
    finish: async (_id, _state, result) => { if (failSave) throw new Error("storage unavailable"); stored = result; },
  };
  return { port, sends: () => sends };
}

test("concurrent confirmation clicks can send only one broker order", async () => {
  const fake = fakeSubmission(async () => {
    await new Promise(resolve => setTimeout(resolve, 5));
    return { ok: true, orderId: "order-a", positionId: "position-a", qty: .09, note: "" };
  });
  const results = await Promise.all([submitStreamIdeaOnce(fake.port, "account-a"), submitStreamIdeaOnce(fake.port, "account-a")]);
  assert.equal(fake.sends(), 1);
  assert.equal(results.filter(r => r.status === "placed").length, 1);
  await submitStreamIdeaOnce(fake.port, "account-a");
  assert.equal(fake.sends(), 1);
});

test("unknown broker outcomes keep the receipt and cannot be sent again", async () => {
  const fake = fakeSubmission(async () => { throw new Error("network timeout after send"); });
  const first = await submitStreamIdeaOnce(fake.port, "account-a");
  assert.equal(first.status, "pending");
  assert.equal(first.ok, false);
  assert.match(first.message, /will not be sent again/);
  await submitStreamIdeaOnce(fake.port, "account-a");
  assert.equal(fake.sends(), 1);
});

test("an accepted pending limit is not described as a confirmed trade", async () => {
  const fake = fakeSubmission(async () => ({ ok: true, orderId: "order-a", positionId: null, qty: .1, note: "" }));
  const result = await submitStreamIdeaOnce(fake.port, "account-a");
  assert.equal(result.status, "pending");
  assert.equal(result.ok, true);
  assert.match(result.message, /limit order/);
});

test("a failed acknowledgement write cannot release the unique submission lock", async () => {
  const fake = fakeSubmission(async () => ({ ok: true, orderId: "order-a", positionId: "position-a", qty: .1, note: "" }), true);
  assert.equal((await submitStreamIdeaOnce(fake.port, "account-a")).status, "placed");
  assert.equal((await submitStreamIdeaOnce(fake.port, "account-a")).status, "pending");
  assert.equal(fake.sends(), 1);
});

test("validation failure before submission is a refusal, not an uncertain fill", async () => {
  const fake = fakeSubmission(async () => { throw Object.assign(new Error("expired"), { noOrderSent: true, userMessage: "The idea expired. No order was sent." }); });
  const result = await submitStreamIdeaOnce(fake.port, "account-a");
  assert.equal(result.status, "refused");
  assert.equal(result.message, "The idea expired. No order was sent.");
});

test("a failed durable reservation never reaches the broker", async () => {
  const fake = fakeSubmission(async () => ({ ok: true, orderId: "order-a", positionId: null, qty: .1, note: "" }));
  fake.port.reserve = async () => { throw new Error("database unavailable"); };
  await assert.rejects(() => submitStreamIdeaOnce(fake.port, "account-a"));
  assert.equal(fake.sends(), 0);
});
