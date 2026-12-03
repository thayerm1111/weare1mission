import { call, T, member, idOf, fail, spends } from "./_routes";
import { test } from "node:test";
import assert from "node:assert/strict";
import { hasPassOrPreview } from "../src/lib/ccPass";

const protectedReads = [
  ["command-center/replay", "GET"], ["command-center/replay", "POST"],
  ["command-center/bars", "GET"], ["command-center/context", "GET"],
  ["command-center/snapshot", "GET"], ["command-center/teach", "POST"],
  ["floor/atlas-ticks", "GET"], ["floor/atlas-usdjpy", "GET"],
  ["floor/market-intelligence", "GET"], ["floor/intel", "GET"], ["floor/ticker", "GET"],
  ["om-brief", "POST"], ["om-weekly", "GET"], ["om-weekly", "POST"],
] as const;

async function expectDenied(token: string | null, status: number) {
  for (const [route, method] of protectedReads) {
    const answer = await call(route, method, "/api/" + route, token, method === "POST" ? { lesson: "market structure" } : undefined);
    assert.equal(answer.status, status, `${method} ${route}: ${answer.text}`);
    assert.ok(answer.json.error, `${route} must return an error, not a market payload`);
  }
}

test("direct tool feeds and Atlas replay reject anonymous and unapproved accounts", async () => {
  await expectDenied(null, 401);
  const token = member("private-tool-reads", { credits: 500 });
  const profile = T("profiles").find(row => row.id === idOf(token))!;
  for (const [status, expiry] of [
    ["pending", null], ["suspended", null],
    ["active", new Date(Date.now() - 1).toISOString()], ["active", "invalid"],
  ] as const) {
    Object.assign(profile, { status, access_expires_at: expiry });
    await expectDenied(token, 403);
    const preview = await call("command-center/pass", "POST", "/api/command-center/pass?preview=1", token);
    assert.equal(preview.status, 403, preview.text);
    const passState = await call("command-center/pass", "GET", "/api/command-center/pass", token);
    assert.equal(passState.json.preview, false, "inactive accounts must not be offered an unavailable preview");
    assert.equal(passState.json.active, false);
  }
  assert.deepEqual(spends(token), []);
  assert.equal(T("cc_lessons").length, 0, "denied requests cannot teach Atlas");
  assert.equal(T("cc_voice_sessions").filter(row => row.user_id === idOf(token)).length, 0);
});

test("missing membership and profile lookup failures cannot expose cached tool content", async () => {
  const token = member("private-tool-profile");
  T("profiles").splice(T("profiles").findIndex(row => row.id === idOf(token)), 1);
  await expectDenied(token, 403);
  fail.tables.add("profiles");
  try { await expectDenied(token, 503); }
  finally { fail.tables.delete("profiles"); }
});

test("approved native-token members can use replay and a cached feed is reauthorized on each request", async () => {
  const token = member("private-tool-approved");
  const replay = await call("command-center/replay", "GET", "/api/command-center/replay", token);
  assert.equal(replay.status, 200, replay.text);
  assert.equal(replay.json.replay, true);
  const idea = await call("command-center/replay", "POST", "/api/command-center/replay", token, { action: "generate" });
  assert.equal(idea.status, 200, idea.text);
  assert.equal(idea.json.replay, true);
  assert.equal(idea.json.saved, false);

  T("market_live_ticks").push({ symbol: "XAU/USD", price: 4100, received_at: new Date().toISOString(), tick_at: null });
  const feed = await call("floor/atlas-ticks", "GET", "/api/floor/atlas-ticks", token);
  assert.equal(feed.status, 200, feed.text);
  assert.equal(feed.json.ticks[0].price, 4100);
  const profile = T("profiles").find(row => row.id === idOf(token))!;
  profile.status = "suspended";
  const denied = await call("floor/atlas-ticks", "GET", "/api/floor/atlas-ticks", token);
  assert.equal(denied.status, 403, "cached quotes must not skip the current membership check");
  profile.status = "active";
  assert.equal((await call("floor/atlas-ticks", "GET", "/api/floor/atlas-ticks", token)).status, 200);
  assert.deepEqual(spends(token), [], "authorization must not change billing");
});

test("a claimed Command Center preview stops authorizing market data when membership changes", async () => {
  const token = member("private-tool-preview");
  const userId = idOf(token);
  const claim = await call("command-center/pass", "POST", "/api/command-center/pass?preview=1", token);
  assert.equal(claim.status, 200, claim.text);
  assert.deepEqual(await hasPassOrPreview(userId), { ok: true, preview: true });
  const profile = T("profiles").find(row => row.id === userId)!;
  profile.status = "suspended";
  assert.deepEqual(await hasPassOrPreview(userId), { ok: false, preview: false });
  profile.status = "active";
  profile.access_expires_at = new Date(Date.now() - 1).toISOString();
  assert.deepEqual(await hasPassOrPreview(userId), { ok: false, preview: false });
  profile.access_expires_at = null;
  fail.tables.add("profiles");
  try { assert.deepEqual(await hasPassOrPreview(userId), { ok: false, preview: false }); }
  finally { fail.tables.delete("profiles"); }
  assert.deepEqual(await hasPassOrPreview(userId), { ok: true, preview: true });
  assert.deepEqual(spends(token), []);
});
