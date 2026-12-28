import { member } from "./_routes";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { joinDetails, readPass, signPass, streamAddress } from "../src/lib/stream-admission";
import { OWNER_ID } from "../src/lib/sports/gate";
import { POST as attendance } from "../src/app/api/stream/attendance/route";
import { POST as roster } from "../src/app/api/stream/attendees/route";
import { POST as chat } from "../src/app/api/stream/chat/route";
import { POST as playback } from "../src/app/api/stream/playback/route";

const { requestAsyncStorage } = require("next/dist/client/components/request-async-storage.external.js");
const origin = "https://site.invalid";
const address = "192.0.2.25";
const details = { name: "Zoë   O’Connor", email: "Guest@Example.invalid" };
function submit(handler: (request: Request) => Promise<Response>, body: object, token = "", site = origin): Promise<Response> {
  const headers = new Headers({ "content-type": "application/json", origin: site, "x-vercel-forwarded-for": address });
  if (token) headers.set("authorization", "Bearer " + token);
  const cookies = { getAll: () => [], set: () => {} };
  return requestAsyncStorage.run({ headers, cookies, mutableCookies: cookies }, () => handler(new Request(origin, {
    method: "POST", headers, body: JSON.stringify(body),
  })));
}

test("validates full names, email, trusted ingress addresses and purpose-specific passes", () => {
  assert.deepEqual(joinDetails(details), { name: "Zoë O’Connor", email: "guest@example.invalid" });
  for (const name of ["", "One", "A .", "Name @ Site", "姓 <script>"]) assert.equal(joinDetails({ ...details, name }), null);
  for (const email of ["guest@", "x@@a.org", "guest at site", "a@b..net"]) assert.equal(joinDetails({ ...details, email }), null);
  assert.equal(streamAddress(new Request(origin, { headers: { "x-vercel-forwarded-for": address, "x-forwarded-for": "203.0.113.1" } })), address);
  const id = randomUUID(), pass = signPass(id,"room","key");
  assert.equal(readPass(pass,"room","key"), id);
  assert.equal(readPass(pass,"room","wrong"), null);
  assert.equal(readPass(pass,"video:example","key"), null);
  assert.equal(readPass(signPass("host","room","key"),"room","key"), null);
});

test("only the verified host can list, remove or unblock attendees, including in the waiting room", async () => {
  const ordinary = member("viewer"), host = member("stream-host", { id: OWNER_ID });
  for (const token of ["",ordinary]) {
    for (const action of ["list","remove","meeting","permanent","unblock"]) {
      assert.equal((await submit(roster, { action, tab: "history", id: randomUUID() }, token)).status, 403);
    }
    assert.equal((await submit(attendance, { action: "host" }, token)).status, 403);
    assert.equal((await submit(chat, { action: "send", id: randomUUID(), body:"🔥" }, token)).status, 403);
  }
  assert.equal((await submit(roster, { action: "list", tab: "history" }, host, "https://outside.example")).status, 403);
  assert.equal((await submit(roster, { action: "list", tab: "history" }, host)).status, 200);
});

test("join never trusts a client IP or session, and video credentials cannot send chat", async t => {
  const session = randomUUID(), id = randomUUID();
  const saved = globalThis.fetch;
  const relay = "https://relay.example";
  const old = process.env.STREAM_RELAY_URL;
  process.env.STREAM_RELAY_URL = relay;
  t.after(() => { globalThis.fetch = saved; if (old) process.env.STREAM_RELAY_URL = old; else delete process.env.STREAM_RELAY_URL; });
  let removed = false;
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.href === relay + "/status") return Response.json({ live: true, playbackUrl: relay + "/live/" + session + "/index.m3u8" });
    if (url.pathname.endsWith("/rpc/stream_admission")) {
      const args = JSON.parse(String(init?.body));
      assert.equal(args.p_session, session);
      assert.equal(args.p_ip, address);
      return Response.json(removed ? {denied:"remove"} : {id});
    }
    if (url.pathname.endsWith("/stream_attendees")) {
      assert.equal(url.searchParams.get("id"), "eq." + id);
      assert.equal(url.searchParams.get("session_id"), "eq." + session);
      assert.equal(url.searchParams.get("removed"), "is.null");
      return Response.json(removed ? [] : [{id}]);
    }
    return saved(input, init);
  };
  const result = await submit(attendance, { ...details, action:"join", ip:"203.0.113.1", session: randomUUID() });
  assert.equal(result.status,200);
  const joined = await result.json();
  assert.deepEqual(Object.keys(joined).sort(), ["live","pass","playbackUrl"]);
  assert.equal(new URL(joined.playbackUrl).searchParams.get("adaptive"), "1");
  const pass = new URL(joined.playbackUrl).searchParams.get("pass");
  assert.equal((await submit(playback, { pass, session })).status,200);
  assert.equal((await submit(playback, { pass, session:randomUUID() })).status,403);
  assert.equal((await submit(chat, { action:"send", id:randomUUID(), body:"🚀", pass })).status,403);
  removed = true;
  assert.equal((await submit(attendance, {action:"check",pass:joined.pass})).status,403);
  assert.equal((await submit(playback, { pass, session })).status,403);
});

test("chat rejects filtered topics before any message or account block is written", async () => {
  for (const body of ["S. E. C.", "real money", "FTC", "lawsuit", "FAKE", "document", "s.c.a.m", "p0nzi", "regulated", "pyramid"]) {
    const result = await submit(chat, { action: "send", id: randomUUID(), body });
    assert.equal(result.status, 400, body);
    const notice = await result.json();
    assert.match(notice.error, /filtered/);
    assert.equal(notice.blocked, undefined);
  }
  for (const body of ["Thirty seconds", "How much can I lose?", "Is this live or demo?"]) {
    assert.equal((await submit(chat, { action: "send", id: randomUUID(), body })).status, 403, body);
  }
});
