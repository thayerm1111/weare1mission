import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import {
  countStreamViewers,
  streamViewerKey,
  streamViewersTopic,
  subscribeStreamViewers,
} from "../src/lib/stream-viewers";

const firstSession = "5fd13893-df78-4772-8292-92d67410ff6f";
const secondSession = "70db7087-4d88-4c17-a4de-f76ed2643266";
const topic = `stream-viewers:${firstSession}`;
const key = "2a382c21-fcc5-4489-a8d7-6a02577662b4";
const otherKey = "b6d01407-073a-4492-9502-6d7355f72844";
const flush = async () => { await Promise.resolve(); await Promise.resolve(); };
type State = Record<string, { watching?: unknown; viewer_id?: unknown; presence_ref?: unknown }[]>;
type ChannelOptions = { config: { presence: { key: string } } };
type Push = { kind: "track" | "untrack"; payload?: unknown; resolve: (value: string) => void; reject: (reason: Error) => void };
const playing = (viewerId = key, presenceRef = "active-connection") => ({ watching: true, viewer_id: viewerId, presence_ref: presenceRef });

function audience(t: TestContext) {
  let state: State = {};
  let onSync = () => {};
  let onStatus = (_status: string) => {};
  const pushes: Push[] = [];
  const counts: (number | null)[] = [];
  const removals: unknown[] = [];
  const created: { topic: string; options: ChannelOptions }[] = [];
  const push = (kind: Push["kind"], payload?: unknown) => new Promise<string>((resolve, reject) => {
    pushes.push({ kind, payload, resolve, reject });
  });
  const channel = {
    on(event: string, filter: { event: string }, callback: () => void) {
      assert.equal(event, "presence");
      assert.equal(filter.event, "sync");
      onSync = callback;
      return channel;
    },
    subscribe(callback: typeof onStatus) { onStatus = callback; return channel; },
    presenceState() { return state; },
    track(payload: unknown) { return push("track", payload); },
    untrack() { return push("untrack"); },
  };
  const client = {
    channel(name: string, options: ChannelOptions) { created.push({ topic: name, options }); return channel; },
    removeChannel(removed: unknown) { removals.push(removed); return Promise.resolve("ok"); },
    removeAllChannels() { assert.fail("Viewer cleanup must preserve chat and other channels"); },
    realtime: { disconnect() { assert.fail("Viewer cleanup must preserve the shared connection"); } },
  };
  const subscription = subscribeStreamViewers(client as unknown as Parameters<typeof subscribeStreamViewers>[0], topic, key, count => counts.push(count));
  t.after(() => subscription.dispose());
  return {
    subscription, pushes, counts, removals, created, channel,
    status(status: string) { onStatus(status); },
    sync(next: State) { state = next; onSync(); },
  };
}

function browserStorage(t: TestContext, initial: string | null = null, inaccessible = false) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  let value = initial;
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem() { if (inaccessible) throw Error("Storage blocked"); return value; },
      setItem(_key: string, next: string) { if (inaccessible) throw Error("Storage blocked"); value = next; },
    },
  });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else Reflect.deleteProperty(globalThis, "localStorage");
  });
  return () => value;
}

test("a webview without randomUUID or storage can join a live audience", t => {
  browserStorage(t, null, true);
  const previous = Object.getOwnPropertyDescriptor(crypto, "randomUUID");
  Object.defineProperty(crypto, "randomUUID", { configurable: true, value: undefined });
  t.after(() => {
    if (previous) Object.defineProperty(crypto, "randomUUID", previous);
    else Reflect.deleteProperty(crypto, "randomUUID");
  });
  const id = streamViewerKey(topic);
  assert.match(id, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  const { created } = audience(t);
  assert.notEqual(created[0].options.config.presence.key, id);
});

test("each valid broadcast has a stable audience topic independent of URL query parameters", () => {
  assert.equal(streamViewersTopic(`https://relay.example/live/${firstSession}/index.m3u8`), topic);
  assert.equal(streamViewersTopic(`https://relay.example/live/${firstSession}/index.m3u8?cache=123`), topic);
  assert.equal(streamViewersTopic(`https://relay.example/live/${secondSession}/index.m3u8`), `stream-viewers:${secondSession}`);
  for (const url of ["not a URL", `/live/${firstSession}/index.m3u8`, "https://relay.example/live/not-a-session/index.m3u8", `https://relay.example/live/${firstSession}/part000001.ts`, `https://relay.example/other/${firstSession}/index.m3u8`]) {
    assert.equal(streamViewersTopic(url), null, url);
  }
});

test("refreshes and tabs share an anonymous key for one broadcast, with rotation for a new session", t => {
  const stored = browserStorage(t);
  const first = streamViewerKey(topic);
  assert.match(first, /^[\da-f-]{36}$/);
  assert.equal(streamViewerKey(topic), first);
  const nextTopic = `stream-viewers:${secondSession}`;
  const second = streamViewerKey(nextTopic);
  assert.notEqual(second, first);
  assert.equal(streamViewerKey(nextTopic), second);
  assert.deepEqual(JSON.parse(stored()!), { topic: nextTopic, key: second });
});

test("blocked storage and corrupt saved identity do not prevent someone from watching", t => {
  browserStorage(t, "{not valid JSON");
  const first = streamViewerKey(topic);
  assert.match(first, /^[\da-f-]{36}$/);
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage")!;
  Object.defineProperty(globalThis, "localStorage", { configurable: true, get() { throw Error("Storage blocked"); } });
  try {
    const fallback = streamViewerKey(topic);
    assert.match(fallback, /^[\da-f-]{36}$/);
    assert.notEqual(fallback, first);
  } finally { Object.defineProperty(globalThis, "localStorage", previous); }
});

test("counts browsers with any playing tab, excluding paused and untracked observers", () => {
  assert.equal(countStreamViewers({}), 0);
  assert.equal(countStreamViewers({
    firstTab: [playing(key, "tab-1")],
    secondTab: [playing(key, "tab-2")],
    otherBrowser: [playing(otherKey, "tab-3")],
    pausedBrowser: [{ ...playing(firstSession, "tab-4"), watching: false }],
    hostObserver: [],
    invalidFlag: [{ ...playing(firstSession, "tab-5"), watching: "true" }, { watching: 1 }, {}],
  }), 2);
  assert.equal(countStreamViewers({ pausedTab: [{ ...playing(), watching: false }], playingTab: [playing()] }), 1);
});

test("stale metadata without a live presence reference never keeps departed viewers counted", () => {
  assert.equal(countStreamViewers({
    departedConnection: [{ viewer_id: key, watching: true }],
    invalidReference: [{ viewer_id: key, watching: true, presence_ref: "" }],
    stillWatching: [playing(otherKey)],
    invalidIdentity: [playing("not-an-anonymous-id", "active-invalid-id"), { watching: true, presence_ref: "missing-id" }],
  }), 1);
  assert.equal(countStreamViewers({ departedConnection: [{ viewer_id: key, watching: true }] }), 0);
});

test("a host or passive observer reads the audience without tracking itself", async t => {
  const a = audience(t);
  a.status("SUBSCRIBED");
  a.pushes[0].resolve("ok");
  await flush();
  assert.deepEqual(a.counts, [], "Do not claim zero before the initial presence snapshot");
  a.sync({ guest: [playing()], member: [playing(otherKey, "member-connection")] });
  assert.deepEqual(a.counts, [2]);
  a.subscription.setWatching(false);
  assert.deepEqual(a.pushes.map(p => p.kind), ["untrack"]);
  assert.equal(a.created.length, 1);
  assert.equal(a.created[0].topic, topic);
  assert.match(a.created[0].options.config.presence.key, /^[\da-f-]{36}$/);
  assert.notEqual(a.created[0].options.config.presence.key, key);
});

test("two connections from one browser use distinct Presence keys and the same anonymous viewer ID", t => {
  const first = audience(t);
  const second = audience(t);
  for (const a of [first, second]) {
    a.subscription.setWatching(true);
    a.status("SUBSCRIBED");
    assert.deepEqual(a.pushes[0].payload, { viewer_id: key, watching: true });
  }
  assert.notEqual(first.created[0].options.config.presence.key, second.created[0].options.config.presence.key);
});

test("playback before subscription is retained and duplicate playing events do not add viewers", async t => {
  const a = audience(t);
  a.subscription.setWatching(true);
  a.subscription.setWatching(true);
  assert.equal(a.pushes.length, 0);
  a.status("SUBSCRIBED");
  assert.deepEqual(a.pushes.map(p => [p.kind, p.payload]), [["track", { viewer_id: key, watching: true }]]);
  a.pushes[0].resolve("ok");
  await flush();
  assert.deepEqual(a.counts, []);
  a.sync({ connection: [playing()] });
  assert.deepEqual(a.counts, [1]);
  a.subscription.setWatching(true);
  assert.equal(a.pushes.length, 1);
});

test("pause and resume update presence while another playing tab keeps its browser counted", async t => {
  const a = audience(t);
  a.subscription.setWatching(true);
  a.status("SUBSCRIBED");
  a.pushes[0].resolve("ok");
  await flush();
  a.sync({ firstConnection: [playing(key, "first-tab")], secondConnection: [playing(key, "second-tab")] });
  a.subscription.setWatching(false);
  a.pushes[1].resolve("ok");
  await flush();
  a.sync({ secondConnection: [playing(key, "second-tab")] });
  assert.equal(a.counts.at(-1), 1);
  a.sync({});
  assert.equal(a.counts.at(-1), 0);
  a.subscription.setWatching(true);
  a.pushes[2].resolve("ok");
  await flush();
  a.sync({ connection: [playing()] });
  assert.equal(a.counts.at(-1), 1);
  assert.deepEqual(a.pushes.map(p => p.kind), ["track", "untrack", "track"]);
});

test("a disconnect makes the count unknown and reconnect restores the latest playback state", async t => {
  const a = audience(t);
  a.subscription.setWatching(true);
  a.status("SUBSCRIBED");
  a.pushes[0].resolve("ok");
  await flush();
  a.sync({ connection: [playing()] });
  a.status("CHANNEL_ERROR");
  assert.equal(a.counts.at(-1), null);
  a.status("SUBSCRIBED");
  assert.equal(a.pushes[1].kind, "track");
  a.pushes[1].resolve("ok");
  await flush();
  assert.equal(a.counts.at(-1), null, "Reconnection must wait for a fresh audience snapshot");
  a.sync({ connection: [playing()] });
  assert.equal(a.counts.at(-1), 1);
  a.status("TIMED_OUT");
  a.subscription.setWatching(false);
  assert.equal(a.pushes.length, 2, "No presence pushes while disconnected");
  a.status("SUBSCRIBED");
  assert.equal(a.pushes[2].kind, "untrack");
  a.sync({});
  assert.equal(a.counts.at(-1), 0);
});

test("a late failed play acknowledgement cannot override a newer pause", async t => {
  const a = audience(t);
  a.subscription.setWatching(true);
  a.status("SUBSCRIBED");
  a.subscription.setWatching(false);
  a.pushes[1].resolve("ok");
  await flush();
  a.sync({});
  const before = [...a.counts];
  a.pushes[0].resolve("timed out");
  await flush();
  assert.deepEqual(a.counts, before);
  assert.equal(a.pushes.length, 2);
});

test("a rejected push from a lost connection cannot invalidate the recovered audience", async t => {
  const a = audience(t);
  a.subscription.setWatching(true);
  a.status("SUBSCRIBED");
  a.status("CHANNEL_ERROR");
  a.status("SUBSCRIBED");
  a.pushes[1].resolve("ok");
  await flush();
  a.sync({ connection: [playing()] });
  const before = [...a.counts];
  a.pushes[0].reject(Error("Old socket closed"));
  await flush();
  assert.deepEqual(a.counts, before);
  assert.equal(a.counts.at(-1), 1);
});

test("a failed current presence update retries, and pausing cancels a pending play retry", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const a = audience(t);
  a.subscription.setWatching(true);
  a.status("SUBSCRIBED");
  a.sync({});
  a.pushes[0].resolve("timed out");
  await flush();
  assert.equal(a.counts.at(-1), null);
  t.mock.timers.tick(4000);
  assert.equal(a.pushes[1].kind, "track");
  a.pushes[1].reject(Error("Connection busy"));
  await flush();
  a.subscription.setWatching(false);
  assert.equal(a.pushes[2].kind, "untrack");
  a.pushes[2].resolve("ok");
  await flush();
  t.mock.timers.tick(8000);
  assert.equal(a.pushes.length, 3);
});

test("cleanup removes only its own channel, is idempotent, and ignores obsolete callbacks", async t => {
  const a = audience(t);
  a.subscription.setWatching(true);
  a.status("SUBSCRIBED");
  a.subscription.dispose();
  a.subscription.dispose();
  a.subscription.setWatching(true);
  a.status("SUBSCRIBED");
  a.sync({ connection: [playing()] });
  a.pushes[0].reject(Error("Disposed socket"));
  await flush();
  assert.deepEqual(a.removals, [a.channel]);
  assert.deepEqual(a.counts, []);
  assert.equal(a.pushes.length, 1);
});
