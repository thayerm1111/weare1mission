import assert from "node:assert/strict";
import test from "node:test";
import { CHAT_COOKIE, chatBrowser } from "../src/lib/stream-chat-identity";

test("a chat block can follow the browser without trusting a display name or audience ID", () => {
  const first = chatBrowser(null, "test-secret");
  assert.match(first.key, /^[a-f0-9]{64}$/);
  assert.ok(!first.cookie.includes(first.key));
  const header = "a=1; " + CHAT_COOKIE + "=" + first.cookie + "; b=2";
  assert.deepEqual(chatBrowser(header, "test-secret"), first);
  assert.notEqual(chatBrowser(null, "test-secret").key, first.key);
  assert.notEqual(chatBrowser(header, "wrong-secret").key, first.key);
  const [id, signature] = first.cookie.split(".");
  for (const invalid of [id, id + "." + "0".repeat(64), id + "." + "é".repeat(64),
    "1".repeat(36) + "." + signature, first.cookie + ".extra", ""]) {
    const rejected = chatBrowser(CHAT_COOKIE + "=" + invalid, "test-secret");
    assert.notEqual(rejected.key, first.key);
    assert.notEqual(rejected.cookie, invalid);
  }
});
