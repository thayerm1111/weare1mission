import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import ts from "typescript";
import {
  applyWatchEvent, FOUNDATION_LESSONS, LearningError, learningSummary,
  mergeWatchedIntervals, normalizeLearningState,
} from "../src/lib/training/advanced-progress";

const require = createRequire(import.meta.url);
const caller = "11111111-1111-4111-8111-111111111111";
const moduleId = "market-structure";
const first = FOUNDATION_LESSONS[0];
const second = FOUNDATION_LESSONS[1];

test("foundation completion uses unique verified coverage and all eight practices, never browser flags", () => {
  const forged = normalizeLearningState({ foundation: Object.fromEntries(FOUNDATION_LESSONS.map(l => [l.id, { watched: true, practiced: true, completed: true, watchedSeconds: l.duration }])) });
  assert.equal(learningSummary(forged, true).foundationCompletedCount, 0);
  assert.equal(learningSummary(forged, true).advancedUnlocked, false);
  const verified = normalizeLearningState({ foundation: Object.fromEntries(FOUNDATION_LESSONS.map(l => [l.id, { intervals: [[0, l.duration]], practiced: true }])) });
  assert.equal(learningSummary(verified, true).foundationCompletedCount, 8);
  assert.equal(learningSummary(verified, true).advancedUnlocked, true);
  assert.equal(learningSummary(verified, false).advancedUnlocked, false);
  verified.foundation[first.id].practiced = false;
  assert.equal(learningSummary(verified, true).advancedUnlocked, false);
});

test("watch events reject skipped time and replayed sessions, while overlapping coverage is counted once", () => {
  let state = normalizeLearningState(null);
  state = applyWatchEvent(state, { action: "watch-start", lessonId: first.id, position: 0, sessionId: "one" }, 1000);
  state = applyWatchEvent(state, { action: "watch-heartbeat", lessonId: first.id, position: first.duration - 1, sessionId: "one", playing: true }, 1100);
  assert.equal(learningSummary(state, true).foundation[first.id].watchedSeconds, 0, "a seek does not count as watching");
  state = applyWatchEvent(state, { action: "watch-start", lessonId: first.id, position: 0, sessionId: "two" }, 2000);
  assert.throws(() => applyWatchEvent(state, { action: "watch-heartbeat", lessonId: first.id, position: 8, sessionId: "one", playing: true }, 10_000), /playback_session_changed/);
  state = applyWatchEvent(state, { action: "watch-heartbeat", lessonId: first.id, position: 8, sessionId: "two", playing: true }, 10_000);
  assert.equal(learningSummary(state, true).foundation[first.id].watchedSeconds, 8);
  state = applyWatchEvent(state, { action: "watch-heartbeat", lessonId: first.id, position: 0, sessionId: "two", playing: true }, 11_000);
  state = applyWatchEvent(state, { action: "watch-heartbeat", lessonId: first.id, position: 8, sessionId: "two", playing: true }, 19_000);
  assert.equal(learningSummary(state, true).foundation[first.id].watchedSeconds, 8);
  assert.deepEqual(mergeWatchedIntervals([[0, 8], [6, 12], [40, 43]], 100, [11, 20]), [[0, 20], [40, 43]]);
});

test("rapid heartbeat requests cannot manufacture elapsed time; paused and expired sessions earn no coverage", () => {
  let state = applyWatchEvent(normalizeLearningState(null), { action: "watch-start", lessonId: first.id, position: 0, sessionId: "one" }, 1000);
  for (let i = 1; i <= 100; i++) state = applyWatchEvent(state, { action: "watch-heartbeat", lessonId: first.id, position: i * .1, sessionId: "one", playing: true }, 1000);
  assert.equal(learningSummary(state, true).foundation[first.id].watchedSeconds, 0);
  state = applyWatchEvent(state, { action: "watch-heartbeat", lessonId: first.id, position: 10, sessionId: "one", playing: false }, 11_000);
  state = applyWatchEvent(state, { action: "watch-heartbeat", lessonId: first.id, position: 20, sessionId: "one", playing: false }, 21_000);
  assert.equal(learningSummary(state, true).foundation[first.id].watchedSeconds, 0);
  assert.throws(() => applyWatchEvent(state, { action: "watch-end", lessonId: first.id, position: 30, sessionId: "one", playing: false }, 200_000), (error: unknown) => error instanceof LearningError && error.code === "playback_session_expired");
});

test("legitimate playback at normal and double speed earns bounded coverage", () => {
  let state = applyWatchEvent(normalizeLearningState(null), { action: "watch-start", lessonId: first.id, position: 0, sessionId: "one" }, 0);
  state = applyWatchEvent(state, { action: "watch-heartbeat", lessonId: first.id, position: 8, sessionId: "one", playing: true }, 8000);
  state = applyWatchEvent(state, { action: "watch-heartbeat", lessonId: first.id, position: 24, sessionId: "one", playing: true }, 16_000);
  state = applyWatchEvent(state, { action: "watch-end", lessonId: first.id, position: 28, sessionId: "one", playing: false }, 20_000);
  assert.equal(learningSummary(state, true).foundation[first.id].watchedSeconds, 28);
  assert.equal(state.current_session, null);
});

test("authenticated resume starts at missing verified coverage instead of a browser completion flag", () => {
  const state = normalizeLearningState({ foundation: {
    [first.id]: { intervals: [[0, 24], [35, 100]], practiced: true, position: 200, watched: true },
    [second.id]: { intervals: [[0, second.duration]], practiced: true },
  } });
  const summary = learningSummary(state, true);
  assert.equal(summary.foundation[first.id].resumePosition, 24, "resume at the first uncovered interval");
  assert.equal(summary.foundation[first.id].watched, false);
  assert.equal(summary.foundation[second.id].resumePosition, 0, "completed videos can be replayed from the start");
  assert.equal(summary.foundation[FOUNDATION_LESSONS[2].id].resumePosition, 0, "unverified browser history earns no resume coverage");
});

const fixture = {
  id: moduleId, number: 1, title: "Structure", subtitle: "Read the evidence", description: "A synthetic lesson for security tests.", estimatedMinutes: 20,
  objectives: ["Read a swing"],
  chapters: [{ id: "one", title: "The chart", narration: "The protected chapter text.", keyPoints: ["Observe price"], visual: { type: "chart", labels: ["High"] } }],
  questions: [1, 2, 3].map(n => ({ id: `q${n}`, prompt: `Question ${n}`, options: ["First", "Second", "Third"], correctIndex: 1, explanation: `SECRET_EXPLANATION_${n}` })),
  assignment: { title: "Journal", prompt: "Describe evidence", deliverables: ["Chart"], rubric: ["Clear rule"] },
  replay: {
    title: "Decide before revealing", brief: "This is a hypothetical chart.",
    candles: [{ open: 10, high: 12, low: 9, close: 11 }], future: [{ open: 9998, high: 10001, low: 9997, close: 9999 }],
    levels: [{ label: "Known high", price: 12 }], options: ["Wait", "Enter", "Exit"], correctIndex: 0, explanation: "SECRET_REPLAY_REASON",
  },
  sources: [{ title: "Official source", url: "https://www.cmegroup.com/" }],
  media: { objectKey: `advanced-v1/${moduleId}.mp4`, captionsKey: `advanced-v1/${moduleId}.vtt`, duration: 120, chapters: [{ title: "The chart", start: 0 }], poster: `/images/academy/advanced/${moduleId}.jpg` },
};

type Options = { anonymous?: boolean; active?: boolean; expired?: boolean; complete?: boolean; dbFailure?: boolean; conflictOnce?: boolean; admin?: boolean; unconfigured?: boolean };
function harness(options: Options = {}) {
  let row: Record<string, unknown> | null = options.complete ? {
    user_id: caller, revision: 0,
    foundation: Object.fromEntries(FOUNDATION_LESSONS.map(l => [l.id, { intervals: [[0, l.duration]], practiced: true }])), advanced: {}, current_session: null,
  } : null;
  let contentReads = 0, writes = 0, signatures = 0, downloads = 0;
  let conflict = options.conflictOnce;
  const database = { from(table: string) {
    const filters: Record<string, unknown> = {};
    let insert: Record<string, unknown> | undefined;
    let update: Record<string, unknown> | undefined;
    const chain = {
      select() { return chain; },
      eq(key: string, value: unknown) { filters[key] = value; return chain; },
      insert(value: Record<string, unknown>) { insert = value; return chain; },
      update(value: Record<string, unknown>) { update = value; return chain; },
      async maybeSingle() {
        if (options.dbFailure) return { data: null, error: { code: "503" } };
        if (table === "profiles") {
          assert.equal(filters.id, caller);
          return { data: { role: options.admin ? "admin" : "member", status: options.active === false ? "pending" : "active", access_expires_at: options.expired ? "2020-01-01T00:00:00Z" : null }, error: null };
        }
        if (table === "academy_course_modules") { contentReads++; assert.equal(filters.module_id, moduleId); return { data: { content: structuredClone(fixture) }, error: null }; }
        assert.equal(table, "academy_learning_progress");
        if (insert) {
          assert.equal(insert.user_id, caller, "caller identity is obtained from authentication");
          if (row) return { data: null, error: { code: "23505" } };
          row = structuredClone(insert); writes++;
          return { data: { revision: row.revision }, error: null };
        }
        assert.equal(filters.user_id, caller, "every service-role read and update is scoped to the authenticated caller");
        if (update) {
          assert.ok(row);
          if (conflict) {
            conflict = false;
            const state = normalizeLearningState(row);
            state.foundation[first.id].practiced = true;
            row = { ...row, foundation: state.foundation, revision: Number(row.revision) + 1 };
            return { data: null, error: null };
          }
          if (filters.revision !== row.revision) return { data: null, error: null };
          row = { ...row, ...structuredClone(update) }; writes++;
          return { data: { revision: row.revision }, error: null };
        }
        return { data: structuredClone(row), error: null };
      },
    };
    return chain;
  }, storage: { from(bucket: string) {
    assert.equal(bucket, "member-tutorials");
    return {
      async createSignedUrl(key: string, ttl: number) { signatures++; assert.equal(key, fixture.media.objectKey); assert.equal(ttl, 60); return { data: { signedUrl: "https://storage.example/short-lived-token" }, error: null }; },
      async download(key: string) { downloads++; assert.equal(key, fixture.media.captionsKey); return { data: new Blob(["WEBVTT\n\n00:00.000 --> 00:01.000\nPrivate lesson"], { type: "text/vtt" }), error: null }; },
    };
  } } };
  const client = { ...database, auth: { async getUser() { return { data: { user: options.anonymous ? null : { id: caller } }, error: null }; } } };
  const mocks: Record<string, unknown> = {
    "server-only": {}, "node:crypto": require("node:crypto"),
    "@/lib/supabase/server": { createClient: () => options.unconfigured ? null : client },
    "@/lib/supabase/admin": { createAdminClient: () => database },
    "@/lib/memberAccess": require("../src/lib/memberAccess"),
    "./academy-practice-content": require("../src/lib/training/academy-practice-content"),
    "./media-access": require("../src/lib/training/media-access"),
    "./advanced-progress": require("../src/lib/training/advanced-progress"),
  };
  const source = readFileSync(new URL("../src/lib/training/advanced-server.ts", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const module = { exports: {} as typeof import("../src/lib/training/advanced-server") };
  new Function("require", "module", "exports", compiled)((name: string) => {
    assert.ok(name in mocks, `Unexpected dependency ${name}`);
    return mocks[name];
  }, module, module.exports);
  const request = (body: unknown, origin = "https://weare1mission.com") => new Request("https://weare1mission.com/api/academy/learning", {
    method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify(body),
  });
  return {
    api: module.exports,
    get: () => module.exports.getLearningProgress(),
    foundation: (body: unknown, origin?: string) => module.exports.postLearningProgress(request(body, origin)),
    advanced: () => module.exports.getAdvancedModule(moduleId),
    postAdvanced: (body: unknown, origin?: string) => module.exports.postAdvancedModule(request(body, origin), moduleId),
    media: (asset = "film", method = "GET") => module.exports.getAdvancedMedia(new Request(`https://weare1mission.com/api/academy/learning/media/${moduleId}/${asset}`, { method, headers: { range: "bytes=0-1" } }), moduleId, asset),
    state: () => ({ row: structuredClone(row), contentReads, writes, signatures, downloads }),
  };
}

test("advanced text, assessment and media all enforce membership plus foundation, including admins and HEAD", async () => {
  for (const [options, expected] of [
    [{ anonymous: true }, 401], [{ active: false, complete: true }, 403], [{ expired: true, complete: true }, 403],
    [{ complete: false }, 403], [{ admin: true, complete: false }, 403], [{ unconfigured: true }, 503],
  ] as const) {
    const h = harness(options);
    assert.equal((await h.advanced()).status, expected);
    assert.equal((await h.postAdvanced({ action: "replay", optionIndex: 0 })).status, expected);
    for (const method of ["GET", "HEAD"]) {
      assert.equal((await h.media("film", method)).status, expected);
      assert.equal((await h.media("captions", method)).status, expected);
    }
    assert.equal(h.state().contentReads, 0);
    assert.equal(h.state().signatures, 0);
    assert.equal(h.state().downloads, 0);
  }
});

test("pending users can record foundation practice but forged identities and client completion fields cannot unlock advanced", async () => {
  const h = harness({ active: false });
  const bad = await h.foundation({ action: "practice", lessonId: first.id, optionId: "a", user_id: "victim", watched: true });
  assert.equal(bad.status, 200);
  assert.equal((await bad.json()).correct, false);
  assert.equal(h.state().writes, 0);
  const good = await h.foundation({ action: "practice", lessonId: first.id, optionId: "b", user_id: "victim", watched: true });
  const result = await good.json();
  assert.equal(result.correct, true);
  assert.equal(result.foundation[first.id].practiced, true);
  assert.equal(result.foundation[first.id].watched, false);
  assert.equal(result.advancedUnlocked, false);
  assert.equal(h.state().row?.user_id, caller);
});

test("initial advanced response does not leak answer keys, explanations, future candles or storage keys", async () => {
  const h = harness({ complete: true });
  const response = await h.advanced();
  assert.equal(response.status, 200);
  assert.match(response.headers.get("cache-control") ?? "", /private, no-store/);
  const text = await response.text();
  assert.match(text, /The protected chapter text/);
  assert.doesNotMatch(text, /correctIndex|SECRET_EXPLANATION|SECRET_REPLAY_REASON|9999|"future"|objectKey|captionsKey/);
  const data = JSON.parse(text);
  assert.equal(data.module.media.src, `/api/academy/learning/media/${moduleId}/film`);
});

test("assessment grades on server, replay reveals only after submission, and assignment is explicitly self-reviewed", async () => {
  const h = harness({ complete: true });
  assert.equal((await h.postAdvanced({ action: "assessment", answers: { q1: 1 }, passed: true })).status, 400);
  const failed = await (await h.postAdvanced({ action: "assessment", answers: { q1: 0, q2: 0, q3: 0 }, passed: true })).json();
  assert.equal(failed.score, 0);
  assert.equal(failed.passed, false);
  const passed = await (await h.postAdvanced({ action: "assessment", answers: { q1: 1, q2: 1, q3: 1 } })).json();
  assert.equal(passed.score, 100);
  assert.equal(passed.passed, true);
  assert.equal(passed.progress.completed, false);
  const replay = await (await h.postAdvanced({ action: "replay", optionIndex: 0 })).json();
  assert.equal(replay.passed, true);
  assert.equal(replay.future[0].close, 9999);
  assert.equal((await h.postAdvanced({ action: "assignment", text: "Done" })).status, 400);
  const assignment = await (await h.postAdvanced({ action: "assignment", text: "Evidence and invalidation, plus a review of execution costs. ".repeat(4) })).json();
  assert.equal(assignment.reviewStatus, "self_review");
  assert.equal(assignment.progress.completed, true);
  const retake = await (await h.postAdvanced({ action: "assessment", answers: { q1: 0, q2: 0, q3: 0 } })).json();
  assert.equal(retake.progress.assessmentPassed, true, "a later practice attempt does not erase a passed assessment");
});

test("private playback signs only gated requests and serves GET/HEAD captions without public caching", async () => {
  const h = harness({ complete: true });
  for (const method of ["GET", "HEAD"]) {
    const film = await h.media("film", method);
    assert.equal(film.status, 307);
    assert.equal(film.headers.get("location"), "https://storage.example/short-lived-token");
    assert.match(film.headers.get("cache-control") ?? "", /private, no-store/);
    const captions = await h.media("captions", method);
    assert.equal(captions.status, 200);
    assert.equal((await captions.text()).startsWith("WEBVTT"), method === "GET");
  }
  assert.equal(h.state().signatures, 2);
});

test("cross-origin cookie writes and unavailable membership checks fail closed before mutation", async () => {
  const h = harness({ complete: true });
  assert.equal((await h.foundation({ action: "practice", lessonId: first.id, optionId: "b" }, "https://attacker.example")).status, 403);
  assert.equal((await h.postAdvanced({ action: "replay", optionIndex: 0 }, "https://attacker.example")).status, 403);
  assert.equal(h.state().writes, 0);
  assert.equal(h.state().contentReads, 0);
  const unavailable = harness({ dbFailure: true });
  assert.equal((await unavailable.get()).status, 503);
  assert.equal((await unavailable.advanced()).status, 503);
  assert.equal(unavailable.state().signatures, 0);
});

test("revision CAS retries preserve a concurrent practice save", async () => {
  const h = harness({ conflictOnce: true });
  await h.foundation({ action: "watch-start", lessonId: first.id, position: 0 });
  const result = await (await h.foundation({ action: "practice", lessonId: second.id, optionId: "rising" })).json();
  assert.equal(result.foundation[first.id].practiced, true);
  assert.equal(result.foundation[second.id].practiced, true);
  assert.equal(h.state().row?.revision, 3);
});
