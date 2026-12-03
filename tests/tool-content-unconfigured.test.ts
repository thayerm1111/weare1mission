import { test, mock } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";

// This file runs in its own test process: simulate a deployment with no auth config.
process.env.NEXT_PUBLIC_SUPABASE_URL = "";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "";
process.env.SUPABASE_SERVICE_ROLE_KEY = "";

test("tools fail closed when authentication is not configured", async () => {
  let outgoing = 0;
  const fetch = mock.method(globalThis, "fetch", async () => {
    outgoing++;
    throw new Error("An unconfigured tool must not query providers");
  });
  try {
    for (const [route, method] of [
      ["floor/intel", "GET"], ["floor/ticker", "GET"],
      ["om-brief", "POST"], ["om-weekly", "GET"], ["om-weekly", "POST"],
      ["command-center/replay", "GET"], ["command-center/replay", "POST"],
    ] as const) {
      const handler = require(path.join(__dirname, "../src/app/api", route, "route.ts"))[method];
      const response: Response = await handler(new Request("https://example.test/api/" + route, { method }));
      assert.equal(response.status, 503, `${method} ${route}`);
      assert.equal((await response.json()).error, "membership_unavailable");
    }
    assert.equal(outgoing, 0);
  } finally { fetch.mock.restore(); }
});
