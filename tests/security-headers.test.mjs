import assert from "node:assert/strict";
import test from "node:test";
import nextConfig from "../next.config.mjs";

import { createRequire } from "node:module";
const { pathToRegexp } = createRequire(import.meta.url)("next/dist/compiled/path-to-regexp");

test("only the video-only stream embed can be framed by an external HTTPS campaign", async () => {
  const rules = await nextConfig.headers();
  function headersFor(path) {
    const matches = rules.filter(rule => pathToRegexp(rule.source).test(path));
    const result = new Map();
    for (const { key, value } of matches.flatMap(rule => rule.headers)) {
      assert.ok(!result.has(key.toLowerCase()), "no conflicting policy for " + path);
      result.set(key.toLowerCase(), value);
    }
    assert.equal(result.get("x-content-type-options"), "nosniff");
    assert.equal(result.get("referrer-policy"), "strict-origin-when-cross-origin");
    return result;
  }

  for (const path of ["/", "/login", "/portal", "/portal/stream", "/stream", "/stream/embed/admin",
    "/stream/embedded", "/app/index.html", "/api/stream/ideas", "/api/stream/execute", "/images/test.png"]) {
    const headers = headersFor(path);
    assert.equal(headers.get("content-security-policy"), "frame-ancestors 'self'", path);
    assert.equal(headers.get("x-frame-options"), "SAMEORIGIN", path);
  }

  const embed = headersFor("/stream/embed");
  assert.equal(embed.get("content-security-policy"), "frame-ancestors 'self' https:");
  assert.equal(embed.has("x-frame-options"), false);
  assert.match(embed.get("permissions-policy"), /camera=\(\), microphone=\(\)/);
});

test("production does not publish original browser source maps or framework identification", () => {
  assert.equal(nextConfig.productionBrowserSourceMaps, false);
  assert.equal(nextConfig.poweredByHeader, false);
});
