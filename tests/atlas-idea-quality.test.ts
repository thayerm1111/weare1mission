import assert from "node:assert/strict";
import test from "node:test";
import { screenAtlasIdea } from "../command-center/engines/ideaQuality";
import type { AtlasIdea } from "../command-center/engines/idea";

const context: Parameters<typeof screenAtlasIdea>[1] = {
  now: 5000, stale: false, open: true, blockers: [], newsLock: false, setup: "watching",
  trend: { dir: 1, unanimous: true }, score: 19,
};
function candidate(side: "buy" | "sell" = "buy"): AtlasIdea {
  const d = side === "buy" ? 1 : -1;
  const stop = 3000 - 10 * d;
  const target = 3000 + 15 * d;
  return {
    id: null, at: 4800, snapshotAt: 4700, snapshotId: 1, expiresAt: 10000,
    version: "idea-3", options: { style: "auto" }, kind: "enter_now", source: "forced_read", side,
    headline: "Enter now", badge: "Call", reasoning: "Enter now", say: "Enter now", price: 3000,
    style: "quick", strategy: null, bias: null, poi: null, targeting: null, invalidation: null,
    confirmations: [], waitingFor: [], warnings: [], paths: [], alternative: null,
    entry: { price: 3000, low: 2999, high: 3001, type: "market", level: null, trigger: null, text: "Enter now", distancePips: 0, confirm: "none" },
    stop: { price: stop, what: "Stop", pips: 100 },
    targets: [{ label: "TP1", price: target, r: 1.5, pips: 150, basis: "level", what: "Target" }],
    rr: { first: 1.5, best: 1.5 }, confidence: null,
    engine: { headline: "Enter now", state: "watching", say: "Enter now" }, watch: null,
    execute: { now: true, via: "manual", manual: { side, style: "quick", stop, takeProfit: target }, approved: null, note: "Enter now" },
  };
}

test("flat, opposing, missing or split evidence yields a non-actionable wait across cards, voice and tickets", () => {
  const c = candidate();
  for (const extra of [{ score: 0 }, { score: -1 }, { score: null }, { score: NaN }, { trend: null },
    { trend: { dir: 1 as const, unanimous: false } }, { trend: { dir: -1 as const, unanimous: true } }]) {
    const out = screenAtlasIdea(c, { ...context, ...extra });
    assert.equal(out.kind, "stand_aside");
    assert.equal(out.execute.now, false);
    for (const field of [out.side, out.entry, out.stop, out.watch, out.execute.via, out.execute.manual, out.execute.approved]) assert.equal(field, null);
    assert.equal(out.targets.length, 0);
    assert.equal(out.price, 3000);
    assert.ok(out.waitingFor.length);
    assert.doesNotMatch(JSON.stringify(out), /enter now/i);
  }
  assert.ok(c.execute.manual);
});

test("strong agreement permits manual review and never upgrades a ticket", () => {
  for (const side of ["buy", "sell"] as const) {
    const dir = side === "buy" ? 1 : -1;
    const c = candidate(side);
    const out = screenAtlasIdea(c, { ...context, trend: { dir, unanimous: true }, score: 19 * dir });
    assert.equal(out.screen.reason, "aligned");
    assert.equal(out.execute.via, "manual");
    assert.deepEqual(out.execute.manual, c.execute.manual);
    assert.equal(out.execute.approved, null);
    assert.match(out.badge, /MANUAL REVIEW/);
    assert.doesNotMatch(out.entry!.text, /enter now/i);
  }
});

test("closed, stale, blocked, news or chaotic markets suppress even a confirmed setup", () => {
  const c = { ...candidate(), source: "setup_engine" as const };
  assert.equal(screenAtlasIdea(c, { ...context, score: null, trend: null, setup: "trade_ready" }).screen.reason, "setup");
  const cases: Partial<typeof context>[] = [
    { open: false }, { stale: true }, { now: 10000 }, { now: 4200 }, { newsLock: true }, { setup: "blocked" },
    { blockers: [{ code: "feed_divergence", detail: "" }] }, { blockers: [{ code: "chaotic", detail: "" }] },
  ];
  for (const extra of cases) assert.equal(screenAtlasIdea(c, { ...context, ...extra }).kind, "stand_aside");
});

test("stale entry zones, crossed levels or measured reward below risk cannot pass using a rounded R label", () => {
  const c = candidate();
  for (const change of [{ price: 3001, targets: [{ ...c.targets[0], price: 3010 }] }, { price: 3002 }, { entry: null }, { stop: { ...c.stop!, price: 2999 } }, { targets: [] },
    ...[NaN, 2999, 3009.99].map(price => ({ targets: [{ ...c.targets[0], price }] }))]) {
    assert.equal(screenAtlasIdea({ ...c, ...change }, context).screen.reason, "levels");
  }
});
