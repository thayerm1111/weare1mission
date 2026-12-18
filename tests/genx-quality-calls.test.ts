import { test } from "node:test";
import assert from "node:assert/strict";
import { actOnGoldConfirmation, type AlertRow } from "../src/lib/genx/watchTick";
import { clearsCallFloor, limitTouchAllowed } from "../src/lib/genx/entryQuality";
import { fakeDb } from "./_genfx_fakedb";

const now = Date.UTC(2026, 11, 17, 12);
const row: AlertRow = {
  id: "watch", dedupe_key: "quick:buy:4100:4101", mode: "quick", side: "buy", action: "BUY_LIMIT",
  entry: 4100, entry_low: 4100, entry_high: 4101, stop: 4095, tp1: 4110, tp2: null, tp3: null,
  watch: 4100, invalidation: 4095, confidence: 70, trigger_tf: "5min", state: "forming",
  created_at: new Date(now - 30_000).toISOString(), quality_ok: true, enter_sent_at: null,
};

function trial(alert = row, fail = false) {
  const db = fakeDb({ genx_alerts: [{ ...alert }] }, { fail: () => fail });
  const posts: string[] = [], orders: string[] = [];
  const check = (snapshot: AlertRow, at: number, price: number, state = "CONFIRMED") =>
    actOnGoldConfirmation(db as never, snapshot, { state, price }, true, {
      now: at, publish: async msg => { posts.push(msg); return { ok: true }; },
      gold: async () => { orders.push("gold"); return undefined as never; },
      follower: async () => { orders.push("follower"); return undefined as never; },
    });
  return { check, posts, orders, read: () => ({ ...db.tables.genx_alerts[0] }) as AlertRow };
}

test("concurrent scans announce only WAIT on a chase, then a single call upon a valid pullback", async () => {
  const t = trial();
  await Promise.all([t.check(row, now, 4103), t.check(row, now, 4103)]);
  assert.equal(t.posts.length, 1);
  assert.match(t.posts[0], /WAIT/);
  assert.doesNotMatch(t.posts[0], /ENTER NOW/);
  assert.equal(t.orders.length, 0);
  assert.equal(t.read().state, "forming");
  assert.equal((await t.check(row, now + 100, 4100)).result, "unclaimed");
  const armed = t.read();
  await Promise.all([t.check(armed, now + 5000, 4100), t.check(armed, now + 5000, 4100)]);
  assert.equal(t.read().state, "entered");
  assert.equal(t.read().enter_sent_at, new Date(now + 5000).toISOString());
  assert.equal(t.posts.filter(p => p.includes("ENTER NOW")).length, 1);
  assert.deepEqual(t.orders, ["gold", "follower"]);
});

test("expired pullbacks, rejected quality and failed claims cannot place", async () => {
  const expired = { ...row, enter_sent_at: new Date(now - 300_001).toISOString() };
  for (const [alert, fail] of [[expired, false], [{ ...row, quality_ok: false }, false], [row, true]] as const) {
    const t = trial(alert, fail);
    await t.check(alert, now, 4100);
    assert.equal(t.orders.length, 0);
    assert.equal(t.posts.some(p => p.includes("ENTER NOW")), false);
    if (alert === expired) assert.match(t.posts[0], /Expired/);
  }
});

test("limits require an in-band price and at least 1.5R to the actual trigger", () => {
  assert.equal(limitTouchAllowed(row, 4100), true);
  assert.equal(limitTouchAllowed({ ...row, action: "WAIT_FOR_BUY_TRIGGER" }, 4100), false);
  assert.equal(limitTouchAllowed({ ...row, quality_ok: false }, 4100), false);
  assert.equal(limitTouchAllowed(row, 4096), false);
  assert.equal(clearsCallFloor("buy", 4100, 4095, 4107.5), true);
  assert.equal(clearsCallFloor("sell", 1.082, 1.084, 1.079), true);
  assert.equal(clearsCallFloor("sell", 1.08199, 1.084, 1.079), false);
  for (const p of [NaN, -1, 4095, 4094, 4110, 4111, 4102]) assert.equal(clearsCallFloor("buy", p, 4095, 4110), false);
  assert.equal(clearsCallFloor("sell", 4100, 4095, 4110), false);
});

test("the gold page must pass its quality gate before arming a limit", async () => {
  const { registerZone } = await import("../src/lib/genx/zoneSetups");
  const db = fakeDb({ genx_alerts: [] });
  const setup = { action: "BUY_LIMIT", entry: 4110, stop_loss: 4105, tp1: 4120, confidence_score: 61 };
  assert.match(await registerZone(db as never, "quick", setup, 4112), /quality_blocked/);
  assert.equal(db.tables.genx_alerts.length, 0);
  assert.equal(await registerZone(db as never, "quick", { ...setup, confidence_score: 65 }, 4112), "registered");
  assert.equal(await registerZone(db as never, "quick", { ...setup, confidence_score: 65, action: "WAIT_FOR_BUY_TRIGGER" }, 4112), "needs_confirmation");
  assert.equal(db.tables.genx_alerts[0].state, "replaced");
});

test("aggressive gold strategies retain their own detectors and must still clear the trigger floor", async () => {
  const { detectRangeFade } = await import("../src/lib/genx/rangeFade");
  const { detectBreakdownRetest } = await import("../src/lib/genx/breakdownRetest");
  const bars = Array.from({ length: 320 }, (_, i) => ({ t: String(i), o: 4120, h: 4121, l: 4119, c: 4120 }));
  bars[100].h = 4140;
  bars[150].l = 4100;
  const fade = detectRangeFade([...bars, { t: "320", o: 4138, h: 4140, l: 4135, c: 4136 }]);
  bars[307].l = 4115;
  const retest = detectBreakdownRetest([...bars,
    { t: "320", o: 4119, h: 4120, l: 4111, c: 4112 },
    { t: "321", o: 4112, h: 4113, l: 4109, c: 4111 },
    { t: "322", o: 4111, h: 4113, l: 4110, c: 4112 },
    { t: "323", o: 4113, h: 4115, l: 4110, c: 4111 },
  ]);
  for (const signal of [fade, retest]) {
    assert.ok(signal.ok, !signal.ok ? signal.reason : "");
    const { entry, stop, tp1 } = signal.setup;
    assert.equal(clearsCallFloor("sell", entry, stop, tp1), true);
    assert.equal(clearsCallFloor("sell", (entry + tp1) / 2, stop, tp1), false);
  }
});
