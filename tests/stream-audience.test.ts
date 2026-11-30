import assert from "node:assert/strict";
import test from "node:test";
import { audienceRequest, audienceSessionQuery, audienceViewer, audienceViewerHash, STREAM_AUDIENCE_COOKIE } from "../src/lib/stream-audience";
import { getLiveStreamSession } from "../src/lib/stream-session";

const session = "5fd13893-df78-4772-8292-92d67410ff6f";
const otherSession = "70db7087-4d88-4c17-a4de-f76ed2643266";
const browser = "2a382c21-fcc5-4489-a8d7-6a02577662b4";
const otherBrowser = "b6d01407-073a-4492-9502-6d7355f72844";
const secret = "test-only-stream-audience-secret";

test("view requests accept anonymous session/browser UUIDs, never arbitrary identity fields", () => {
  assert.deepEqual(audienceRequest({ sessionId: session.toUpperCase(), viewerKey: browser.toUpperCase() }), { sessionId: session, viewerKey: browser });
  for (const value of [null, [], {}, { sessionId: session, viewerKey: "email@example.com" }, { sessionId: "fake-stream", viewerKey: browser }]) {
    assert.equal(audienceRequest(value), null);
  }
  assert.equal(audienceSessionQuery(session.toUpperCase()), session);
  assert.equal(audienceSessionQuery(null), null);
  assert.equal(audienceSessionQuery("undefined"), null);
});

test("signed browser cookie deduplicates refreshes and new tabs even when the page key changes", () => {
  const first = audienceViewer(null, browser, secret);
  assert.equal(first.id, browser);
  const second = audienceViewer(`unrelated=value; ${STREAM_AUDIENCE_COOKIE}=${first.cookie}; another=value`, otherBrowser, secret);
  assert.deepEqual(second, first);
  assert.equal(audienceViewer(null, browser, secret).cookie, first.cookie, "Two initial tabs with the same local identity get the same cookie");
});

test("forged and malformed cookies cannot override the request's valid browser identity", () => {
  const signed = audienceViewer(null, browser, secret).cookie;
  for (const invalid of [signed.replace(browser, otherBrowser), `${browser}.${"é".repeat(43)}`, `${signed}.`, `${signed}.extra`, `${browser}.short`, "not-a-cookie"]) {
    const resolved = audienceViewer(`${STREAM_AUDIENCE_COOKIE}=${invalid}`, otherBrowser, secret);
    assert.equal(resolved.id, otherBrowser);
  }
  assert.equal(audienceViewer(`${STREAM_AUDIENCE_COOKIE}=${signed}`, otherBrowser, "wrong-secret").id, otherBrowser);
});

test("stored visitor digests are per-session, non-identifying, and stable for duplicate visits", () => {
  const first = audienceViewerHash(session, browser, secret);
  assert.match(first, /^[a-f0-9]{64}$/);
  assert.equal(audienceViewerHash(session, browser, secret), first);
  assert.notEqual(audienceViewerHash(otherSession, browser, secret), first);
  assert.notEqual(audienceViewerHash(session, otherBrowser, secret), first);
  assert.notEqual(audienceViewerHash(session, browser, "wrong-secret"), first);
  assert.ok(!first.includes(browser));
});

test("live session resolver requires an authoritative fresh relay response and trusted playback URL", async t => {
  const oldFetch = globalThis.fetch;
  const oldRelay = process.env.STREAM_RELAY_URL;
  process.env.STREAM_RELAY_URL = "https://relay.example";
  t.after(() => {
    globalThis.fetch = oldFetch;
    if (oldRelay === undefined) delete process.env.STREAM_RELAY_URL;
    else process.env.STREAM_RELAY_URL = oldRelay;
  });
  let body: unknown = { live: true, playbackUrl: `https://relay.example/live/${session}/index.m3u8` };
  let calls = 0;
  globalThis.fetch = async (url, init) => {
    calls++;
    assert.equal(String(url), "https://relay.example/status");
    assert.equal(init?.cache, "no-store");
    assert.ok(init?.signal instanceof AbortSignal);
    return new Response(JSON.stringify(body), { status: 200 });
  };
  assert.deepEqual(await getLiveStreamSession({ fresh: true }), { live: true, sessionId: session });
  assert.deepEqual(await getLiveStreamSession(), { live: true, sessionId: session });
  assert.equal(calls, 2, "Execution requests cannot reuse a cached live session");
  body = { live: false };
  assert.deepEqual(await getLiveStreamSession(), { live: false, sessionId: null });
  for (const invalid of [{ live: true, playbackUrl: `https://evil.example/live/${session}/index.m3u8` }, { live: true, playbackUrl: "https://relay.example/live/fake/index.m3u8" }, { live: "false" }, {}, null]) {
    body = invalid;
    await assert.rejects(getLiveStreamSession());
  }
  globalThis.fetch = async () => new Response("Unavailable", { status: 503 });
  await assert.rejects(getLiveStreamSession(), /unavailable/);
  globalThis.fetch = async () => { throw new Error("Network unreachable"); };
  await assert.rejects(getLiveStreamSession(), /Network unreachable/);
});
