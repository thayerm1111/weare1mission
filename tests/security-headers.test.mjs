import assert from "node:assert/strict";
import test from "node:test";
import nextConfig from "../next.config.mjs";

test("all routes reject external framing while allowing the installed same-origin app", async () => {
  const rules = await nextConfig.headers();
  const siteRule = rules.find((rule) => rule.source === "/:path*");
  assert.ok(siteRule, "the policy must cover pages and directly requested assets");
  const headers = new Map(siteRule.headers.map(({ key, value }) => [key.toLowerCase(), value]));
  const ancestors = headers.get("content-security-policy")
    ?.split(";")
    .map((directive) => directive.trim())
    .find((directive) => directive.startsWith("frame-ancestors "))
    ?.split(/\s+/)
    .slice(1);

  assert.deepEqual(ancestors, ["'self'"], "same-origin PWA frames remain allowed; external sites do not");
  assert.equal(headers.get("x-frame-options"), "SAMEORIGIN");
  assert.equal(headers.get("x-content-type-options"), "nosniff");
  assert.equal(headers.get("referrer-policy"), "strict-origin-when-cross-origin");
});

test("production does not publish original browser source maps or framework identification", () => {
  assert.equal(nextConfig.productionBrowserSourceMaps, false);
  assert.equal(nextConfig.poweredByHeader, false);
});
