import assert from "node:assert/strict";
import test from "node:test";
import { restrictedChatInsertion, restrictedChatText, restrictedChatTopic } from "../src/lib/stream-chat-filter";

test("chat drafts catch the same terms and variants as stream_chat_restricted", () => {
  for (const text of [
    "FTC", "is this f.T.c.?", "F T C", "ＦＴＣ", "Federal Trade Commission",
    "unregulated broker", "UN-REGULATED BROKERS!", "broker is unregulated",
    "brokers are not regulated", "broker not regulated", "Unregulated brokerage",
    "Scam!", "scammers", "scammed", "s.c.a.m", "s c a m", "s\u200bca\u200bm",
    "scamming", "scams", "sCám", "scammy", "one\nF.T.C.\ntwo",
  ]) assert.equal(restrictedChatText(text), true, text);
  for (const text of [
    "", "Watch the FT chart", "Is this broker regulated?", "scampi", "leftcoast",
    "Can you show us camera 2?", "is this regulated?", "I lost money", "Broker?", "Hello",
  ]) assert.equal(restrictedChatText(text), false, text);
});

test("rejects typed and pasted edits, including cursor and selection changes", () => {
  for (const word of ["FTC", "scam", "unregulated broker", "F.T.C", "broker is not regulated"]) {
    const prefix = word.slice(0, -1);
    const atEnd = { value: prefix, selectionStart: prefix.length, selectionEnd: prefix.length };
    assert.equal(restrictedChatText(prefix), false);
    assert.equal(restrictedChatInsertion(atEnd, word.slice(-1)), true);
    assert.equal(restrictedChatInsertion({ value: "hello ", selectionStart: 6, selectionEnd: 6 }, word), true);
  }
  const mid = { value: "hi FC!", selectionStart: 4, selectionEnd: 4 };
  assert.equal(restrictedChatInsertion(mid, "t"), true);
  assert.equal(restrictedChatInsertion(mid, "x"), false);
  assert.equal(restrictedChatInsertion({ value: "sxxxm", selectionStart: 1, selectionEnd: 4 }, "ca"), true);
  assert.equal(restrictedChatInsertion({ value: "FT!C", selectionStart: 2, selectionEnd: 3 }, "X"), false);
});

test("topic filter covers edits and server submissions without substring matches", () => {
  for (const value of ["Regulatory!", "regulators", "regulation", "regulations", "license",
    "LICENSES?", "licensed", "licensing", "licences", "licence", "unlicensed", "licensure",
    "li.c.e.n.s.e", "l i c e n c e", "l\u200Bicense", "ＲＥＧＵＬＡＴＯＲＹ"]) {
    assert.ok(restrictedChatTopic(value), value);
    assert.ok(restrictedChatText(value), value);
    assert.ok(restrictedChatInsertion({ value: "hi ", selectionStart: 3, selectionEnd: 3 }, value));
  }
  for (const value of ["regular session", "sublicense", "regulatoryXYZ", "price action", "licens"]) {
    assert.equal(restrictedChatText(value), false, value);
  }
  assert.ok(restrictedChatInsertion({ value: "licnse", selectionStart: 3, selectionEnd: 3 }, "e"));
});
