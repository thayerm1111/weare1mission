import { call, T, member, idOf, fail, spends } from "./_routes";
import { test } from "node:test";
import assert from "node:assert/strict";
import { memberProfileIsActive } from "../src/lib/memberAccess";

test("tool membership reflects current approval, expiration and the existing admin privilege", () => {
  const now = Date.now();
  assert.equal(memberProfileIsActive(null, now), false);
  assert.equal(memberProfileIsActive({ status: "active", access_expires_at: "invalid" }, now), false);
  assert.equal(memberProfileIsActive({ status: "active", access_expires_at: new Date(now).toISOString() }, now), false);
  assert.equal(memberProfileIsActive({ status: "active", access_expires_at: new Date(now + 1).toISOString() }, now), true);
  assert.equal(memberProfileIsActive({ status: "active" }, now), true);
  assert.equal(memberProfileIsActive({ role: "admin", status: "pending" }, now), true);
});

test("user-facing generators and new order paths reject inactive callers before reading markets or billing", async () => {
  const cases = [
    ["strata/generate", {}], ["genx", {}], ["genfx", { pair: "EURUSD" }], ["om-signal", {}], ["om-scan", {}],
    ["flow/execute", { source: "play" }], ["flow/broker", { action: "connect" }], ["flow/autorun", { action: "enable" }],
    ["command-center/trade", { action: "take_setup" }], ["command-center/broker", { action: "connect" }],
    ["command-center/pass", {}], ["genfx/desk", { action: "arm", pair: "EURUSD", accountId: "99", enabled: true }],
  ] as const;
  const token = member("inactive-tools", { credits: 500 });
  const profile = T("profiles").find(row => row.id === idOf(token))!;
  for (const [status, expiry] of [["pending", null], ["suspended", null], ["active", new Date(Date.now() - 1).toISOString()]] as const) {
    Object.assign(profile, { status, access_expires_at: expiry });
    for (const route of ["strata", "floor/setup"]) {
      assert.equal((await call(route, "GET", "/api/" + route, token)).status, 403, route);
    }
    for (const [route, body] of cases) {
      const r = await call(route, "POST", "/api/" + route, token, body);
      assert.equal(r.status, 403, route + " " + status + ": " + r.text);
    }
  }
  assert.deepEqual(spends(token), []);
  const stop = await call("flow/autorun", "POST", "/api/flow/autorun", token, { action: "disable" });
  assert.equal(stop.json.ok, true, stop.text);
});

test("a missing profile and a failed membership read cannot grant access", async () => {
  const token = member("missing-profile");
  T("profiles").splice(T("profiles").findIndex(row => row.id === idOf(token)), 1);
  const read = () => call("strata/generate", "POST", "/api/strata/generate", token);
  assert.equal((await read()).status, 403);
  // The native app and the server-rendered portal must show the pending gate.
  const me = await call("me", "GET", "/api/me", token);
  assert.equal(me.json.membership, "pending", me.text);
  const { getProfile } = await import("../src/lib/auth");
  const { requestAsyncStorage } = require("next/dist/client/components/request-async-storage.external.js");
  const request = { headers: new Headers({ authorization: "Bearer " + token }), cookies: { getAll: () => [] } };
  const profile = await requestAsyncStorage.run(request, () => getProfile());
  assert.equal(profile?.status, "pending");
  fail.tables.add("profiles");
  try { assert.equal((await read()).status, 503); }
  finally { fail.tables.delete("profiles"); }
  assert.equal((await call("strata/generate", "POST", "/api/strata/generate", null)).status, 401);
});
