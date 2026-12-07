import test from "node:test";
import assert from "node:assert/strict";
import { atlasStreamDraft, genxStreamDraft, playsStreamDraft, toolStreamDraft } from "../src/lib/stream-tool-drafts";

const generatedAt = "2026-12-07T02:00:00.000Z";
const expiresAt = "2026-12-07T02:12:00.000Z";
const valid = { symbol: "EUR/USD", side: "LONG", entry: 1.084567, stop: 1.082345, targets: [1.086789, 1.089123], generatedAt };

test("tool snapshots preserve the exact source precision, timestamp and expiry", () => {
  const draft = toolStreamDraft({ ...valid, expiresAt, headline: "Original scan", entryCondition: "Wait for a completed candle.", orderType: "limit" });
  assert.deepEqual(draft, { symbol: "EUR/USD", side: "buy", entry: 1.084567, stop: 1.082345,
    targets: [{ label: "TP1", price: 1.086789 }, { label: "TP2", price: 1.089123 }], generatedAt, expiresAt,
    orderType: "limit", headline: "Original scan", entryCondition: "Wait for a completed candle." });
  assert.equal("executionAllowed" in draft!, false);
});

test("missing or malformed levels and timestamps never become shareable calls", () => {
  for (const patch of [
    { side: "NEUTRAL" }, { side: "bullish" }, { entry: undefined }, { entry: "1.084567" }, { stop: null },
    { stop: 1.1 }, { targets: [] }, { targets: [1.08] }, { targets: [1.09, 1.088] },
    { targets: [1.09, null, 1.095] }, { generatedAt: undefined }, { generatedAt: "invalid" },
    { generatedAt: 1000 }, { expiresAt: "tomorrow" },
  ]) assert.equal(toolStreamDraft({ ...valid, ...patch }), null, JSON.stringify(patch));
});

test("optional trailing targets can be absent without moving labels or reversing a sell call", () => {
  const draft = toolStreamDraft({ ...valid, side: "SELL", entry: 190.123, stop: 190.456, targets: [{ label: "TP1", price: 189.987 }, null, undefined] });
  assert.equal(draft?.side, "sell");
  assert.deepEqual(draft?.targets, [{ label: "TP1", price: 189.987 }]);
});

const genx = { action: "WAIT_FOR_SELL_TRIGGER", entry: 4200, stop_loss: 4208, tp1: 4190, tp2: 4180, tp3: null,
  trigger_condition: "Wait for the support retest to fail.", scalp: { side: "buy", entry: 4188, stop: 4184, target: 4195, reason: "Short move toward the main entry." } };

test("main and scalp calls retain their own opposing side and exact levels", () => {
  const main = genxStreamDraft(genx, { symbol: "XAUUSD", generatedAt });
  const scalp = genxStreamDraft(genx, { symbol: "XAUUSD", generatedAt, scalp: true });
  assert.equal(main?.side, "sell"); assert.equal(main?.entry, 4200); assert.equal(main?.stop, 4208);
  assert.deepEqual(main?.targets.map(t => t.price), [4190, 4180]);
  assert.match(main?.entryCondition ?? "", /Conditional setup.*support retest/);
  assert.equal(scalp?.side, "buy"); assert.equal(scalp?.entry, 4188); assert.equal(scalp?.stop, 4184);
  assert.deepEqual(scalp?.targets.map(t => t.price), [4195]);
  assert.match(scalp?.headline ?? "", /scalp/);
  assert.equal(genxStreamDraft({ ...genx, scalp: null }, { symbol: "XAUUSD", generatedAt, scalp: true }), null);
});

test("GenX stop calls retain a stop trigger and never imply an immediate market entry", () => {
  const draft = genxStreamDraft({ ...genx, action: "SELL_STOP" }, { symbol: "XAUUSD", generatedAt });
  assert.match(draft?.entryCondition ?? "", /^Stop-entry trigger required/);
  assert.equal(genxStreamDraft({ ...genx, action: "WAIT" }, { symbol: "XAUUSD", generatedAt }), null);
});

test("GenX FX keeps pair precision and source name", () => {
  const draft = genxStreamDraft({ action: "BUY_LIMIT", entry: valid.entry, stop_loss: valid.stop,
    tp1: valid.targets[0], tp2: valid.targets[1], tp3: null, trigger_condition: "Wait for the pullback." },
  { symbol: "EURUSD", generatedAt, label: "GenX FX" });
  assert.equal(draft?.entry, valid.entry); assert.equal(draft?.symbol, "EURUSD");
  assert.equal(draft?.orderType, "limit"); assert.match(draft?.headline ?? "", /^GenX FX/);
});

test("unconfirmed Plays preserve their explicit conditions and original source time", () => {
  const play = { id: Date.parse(generatedAt) + 5000, asOf: generatedAt, symbol: "EUR/USD", orderType: "Limit", status: "open", marketClosed: true,
    signal: { direction: "LONG", entry: valid.entry, stopLoss: valid.stop, takeProfits: valid.targets,
      status: "no_trade", no_trade_reason: "Wait for the 15m close." } };
  const draft = playsStreamDraft(play);
  assert.equal(draft?.generatedAt, generatedAt);
  assert.equal(draft?.entry, valid.entry);
  assert.equal(draft?.orderType, "limit");
  assert.match(draft?.entryCondition ?? "", /Market closed.*Wait for the 15m close/);
  assert.match(draft?.headline ?? "", /Conditional reference/);
  assert.equal(playsStreamDraft({ ...play, status: "win" }), null);
});

test("Atlas preserves labeled targets, trigger, original issue time and original expiry", () => {
  const idea = { kind: "conditional", side: "buy", at: Date.parse(generatedAt), expiresAt: Date.parse(expiresAt),
    entry: { type: "stop", price: 4200, text: "After the breakout.", trigger: "Wait for a close above 4200." }, stop: { price: 4194 },
    targets: [{ label: "TP1", price: 4210 }, { label: "TP2", price: 4220 }], headline: "Atlas gold breakout" };
  const draft = atlasStreamDraft(idea);
  assert.equal(draft?.generatedAt, generatedAt); assert.equal(draft?.expiresAt, expiresAt);
  assert.deepEqual(draft?.targets, idea.targets); assert.match(draft?.entryCondition ?? "", /Stop-entry.*close above 4200/);
  assert.equal(atlasStreamDraft({ ...idea, kind: "stand_aside" }), null);
  assert.equal(atlasStreamDraft({ ...idea, symbol: "GBPJPY" })?.symbol, "GBPJPY");
});
