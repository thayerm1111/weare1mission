import assert from "node:assert/strict";
import test from "node:test";
import { restrictedChatInsertion, restrictedChatText, restrictedChatTopic } from "../src/lib/stream-chat-filter";

test("chat drafts still catch the original database terms and variants", () => {
  for (const text of [
    "FTC", "is this f.T.c.?", "F T C", "ＦＴＣ", "Federal Trade Commission",
    "unregulated broker", "UN-REGULATED BROKERS!", "broker is unregulated",
    "brokers are not regulated", "broker not regulated", "Unregulated brokerage",
    "Scam!", "scammers", "scammed", "s.c.a.m", "s c a m", "s\u200bca\u200bm",
    "scamming", "scams", "sCám", "scammy", "one\nF.T.C.\ntwo",
  ]) assert.equal(restrictedChatText(text), true, text);
  for (const text of [
    "", "Watch the FT chart", "scampi", "leftcoast",
    "Can you show us camera 2?", "I lost money", "Broker?", "Hello",
  ]) assert.equal(restrictedChatText(text), false, text);
});

test("rejects typed and pasted edits, including cursor and selection changes", () => {
  for (const word of ["FTC", "scam", "unregulated", "F.T.C", "real money", "ponzi", "pyramid", "s.e.c"]) {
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

test("moderates whole words, phrases, agency names and common disguises", () => {
  for (const value of [
    "government", "FTC", "law suit", "lawsuits", "class-action", "letter", "letters", "document",
    "documents", "documentation", "SEC", "regulated", "regulators", "license", "licensed",
    "real money", "fake money", "fake", "Scam", "Pyramid", "Ponzi", "Is this broker regulated?",
    "is this regulated?", "C.F.T.C.", "FCA", "FINRA", "NFA", "ASIC", "CySEC", "F I N R A",
    "Financial Conduct Authority", "Securities and Exchange Commission", "broker registration",
    "The S. E. C.", "s_e_c", "ＳＥＣ", "s\u200bec", "F.T.C.", "RÉGULATED", "un-regulated",
    "real-money?", "R E A L    M O N E Y", "fakeMoney", "p.y.r.a.m.i.d", "ponzischeme",
    "p0nz1", "p0nzi", "pyramid schemes", "sсam", "$cam", "sc@m", "sc4m", "s c a m m e r",
    "scaaam", "scamm", "scammmm", "f4ke", "fraudulent", "F A K E", "d.o.c.u.m.e.n.t.s",
  ]) {
    assert.ok(restrictedChatText(value), value);
    assert.ok(restrictedChatInsertion({ value: "hi ", selectionStart: 3, selectionEnd: 3 }, value), value);
  }
  for (const value of [
    "30 seconds left", "Second entry?", "Session is secure", "Wait for the fakeout",
    "What's the risk?", "I lost money", "What's the drawdown?", "Is this a demo account?",
    "Is this live or demo?", "Is there a stop loss?", "When can I withdraw?", "The audio is lagging",
    "second candle", "The chart looks blurry", "regular trading session", "XAUUSD 2345", "🔥",
  ]) assert.equal(restrictedChatText(value), false, value);
});
