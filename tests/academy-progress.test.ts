import test from "node:test";
import assert from "node:assert/strict";
import { academyLessons, academyMedia } from "../src/lib/training/academy";
import { EMPTY_PROGRESS, LEGACY_STORAGE_KEY, STORAGE_KEY, mergeLessonProgress, readAcademyProgress, serializeAcademyProgress } from "../src/lib/training/academy-progress";

const first = academyLessons[0].id;
const second = academyLessons[1].id;
function storage(values: Record<string, string>) {
  return { getItem: (key: string) => values[key] ?? null };
}

test("existing completion and playback migrate without awarding unattempted practice", () => {
  const saved = readAcademyProgress(storage({ [LEGACY_STORAGE_KEY]: JSON.stringify({ version: 1, lastLessonId: second, lessons: { [first]: { position: 43, completed: true }, [second]: { position: 16, completed: false } } }) }));
  assert.equal(saved.version, 2);
  assert.equal(saved.lastLessonId, second);
  assert.deepEqual(saved.lessons[first], { position: 43, watched: true, practiced: false });
  assert.deepEqual(saved.lessons[second], { position: 16, watched: false, practiced: false });
});

test("new progress wins over legacy state and survives serialization", () => {
  const progress = mergeLessonProgress({ ...EMPTY_PROGRESS, lastLessonId: second }, first, { position: 73.25, practiced: true });
  const result = readAcademyProgress(storage({ [STORAGE_KEY]: serializeAcademyProgress(progress), [LEGACY_STORAGE_KEY]: JSON.stringify({ version: 1, lastLessonId: first, lessons: {} }) }));
  assert.deepEqual(result, progress);
});

test("watching, practice, and late playback saves preserve each other and the chosen lesson", () => {
  let progress = mergeLessonProgress(EMPTY_PROGRESS, first, { watched: true, position: 24 });
  assert.equal(progress.lessons[first].practiced, false);
  progress = mergeLessonProgress(progress, first, { practiced: true });
  progress = { ...progress, lastLessonId: second };
  progress = mergeLessonProgress(progress, second, { position: 8 });
  progress = mergeLessonProgress(progress, first, { position: 28 });
  assert.equal(progress.lastLessonId, second);
  assert.deepEqual(progress.lessons[first], { position: 28, watched: true, practiced: true });
  assert.deepEqual(progress.lessons[second], { position: 8, watched: false, practiced: false });
});

test("invalid persisted values are bounded to actual lessons and media durations", () => {
  const lessons: Record<string, unknown> = { unknown: { position: 10, watched: true, practiced: true } };
  academyLessons.forEach((lesson, index) => { lessons[lesson.id] = { position: index === 0 ? -100 : index === 1 ? "30" : 999999, watched: "true", practiced: index === 2 }; });
  const result = readAcademyProgress(storage({ [STORAGE_KEY]: JSON.stringify({ version: 2, lastLessonId: "unknown", lessons }) }));
  assert.equal(result.lastLessonId, first);
  assert.equal(result.lessons.unknown, undefined);
  assert.equal(result.lessons[first].position, 0);
  assert.equal(result.lessons[second].position, 0);
  assert.equal(result.lessons[academyLessons[2].id].position, academyMedia[2].duration);
  assert.equal(result.lessons[first].watched, false);
  assert.equal(result.lessons[academyLessons[2].id].practiced, true);
});

test("malformed current data can recover old progress; unavailable storage is reported", () => {
  const old = JSON.stringify({ version: 1, lastLessonId: first, lessons: { [first]: { position: 12, completed: false } } });
  for (const invalid of ["{", "null", "[]", '{"version":99,"lessons":{}}', '{"version":2,"lessons":[]}']) {
    assert.equal(readAcademyProgress(storage({ [STORAGE_KEY]: invalid, [LEGACY_STORAGE_KEY]: old })).lessons[first].position, 12);
  }
  assert.deepEqual(readAcademyProgress(storage({ [STORAGE_KEY]: "bad" })), EMPTY_PROGRESS);
  assert.throws(() => readAcademyProgress({ getItem: () => { throw new Error("blocked"); } }), /blocked/);
});

test("unknown lesson updates are ignored and non-finite positions cannot corrupt a save", () => {
  assert.equal(mergeLessonProgress(EMPTY_PROGRESS, "unknown", { watched: true }), EMPTY_PROGRESS);
  for (const position of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    const result = mergeLessonProgress(EMPTY_PROGRESS, first, { position, practiced: true });
    assert.deepEqual(result.lessons[first], { position: 0, watched: false, practiced: true });
    assert.doesNotThrow(() => JSON.parse(serializeAcademyProgress(result)));
  }
});
