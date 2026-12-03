import assert from "node:assert/strict";
import test from "node:test";
import course from "../src/lib/training/academy-course.json";
import { academyPracticeChecks, academyPracticeFor, assessAcademyPractice } from "../src/lib/training/academy-practice-content";
import {
  breakRetestCandles, breakRetestStages, calculatePracticeLots, PRACTICE_CONTRACT_EXAMPLE,
} from "../src/lib/training/academy-practice";

test("every published Academy lesson has one distinct visual checkpoint and exactly one accepted answer", () => {
  assert.deepEqual(academyPracticeChecks.map(check => check.lessonId), course.map(lesson => lesson.id));
  assert.equal(new Set(academyPracticeChecks.map(check => check.kind)).size, 8);
  for (const check of academyPracticeChecks) {
    assert.equal(new Set(check.options.map(option => option.id)).size, check.options.length);
    assert.equal(check.options.filter(option => assessAcademyPractice(check.lessonId, option.id)?.correct).length, 1);
    assert.equal(new Set(check.options.map(option => option.feedback)).size, check.options.length);
    for (const option of check.options) assert.ok(option.feedback.length > 70, `${check.lessonId}/${option.id} needs an explanation`);
  }
});

test("unknown lessons or answer identifiers never earn practice completion", () => {
  assert.equal(academyPracticeFor("not-a-lesson"), undefined);
  assert.equal(assessAcademyPractice("not-a-lesson", "wait"), null);
  assert.equal(assessAcademyPractice("break-and-retest", "correct"), null);
  assert.equal(assessAcademyPractice("break-and-retest", "enter")?.correct, false);
  assert.equal(assessAcademyPractice("break-and-retest", "wait")?.correct, true);
});

test("the revealed break/retest sequence withholds the confirmation until the final stage", () => {
  for (const candle of breakRetestCandles) {
    assert.ok(candle.high >= Math.max(candle.open, candle.close));
    assert.ok(candle.low <= Math.min(candle.open, candle.close));
  }
  const breakClose = breakRetestCandles[breakRetestStages[0].visible - 1];
  assert.ok(breakClose.close > 60);
  const retestIndex = breakRetestStages[1].visible - 1;
  const retest = breakRetestCandles[retestIndex];
  assert.ok(breakRetestCandles.slice(breakRetestStages[0].visible, retestIndex + 1).some(candle => candle.low <= 60 && candle.low >= 57));
  assert.ok(retest.close <= breakRetestCandles[retestIndex - 1].high, "retreat alone must not already satisfy the confirmation");
  const final = breakRetestCandles[breakRetestStages[2].visible - 1];
  assert.ok(final.close > final.open);
  assert.ok(final.close > 60 && final.close > retest.high);
});

test("the hypothetical size follows contract and distance, rounds down, and rejects an unaffordable minimum", () => {
  assert.equal(calculatePracticeLots(PRACTICE_CONTRACT_EXAMPLE), 0.02);
  assert.equal(calculatePracticeLots({ ...PRACTICE_CONTRACT_EXAMPLE, ouncesPerLot: 10 }), 0.2, "the actual contract assumption changes the result");
  assert.equal(calculatePracticeLots({ ...PRACTICE_CONTRACT_EXAMPLE, stopDistance: 10 }), 0.01);
  assert.equal(calculatePracticeLots({ ...PRACTICE_CONTRACT_EXAMPLE, riskBudget: 14 }), 0.02, "round down to the displayed increment");
  assert.equal(calculatePracticeLots({ ...PRACTICE_CONTRACT_EXAMPLE, minimumLots: 0.03 }), null);
  assert.equal(calculatePracticeLots({ ...PRACTICE_CONTRACT_EXAMPLE, riskBudget: 1 }), null);
  for (const value of [0, -1, NaN, Infinity]) assert.equal(calculatePracticeLots({ ...PRACTICE_CONTRACT_EXAMPLE, stopDistance: value }), null);
});
