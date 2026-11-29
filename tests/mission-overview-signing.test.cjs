const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const ts = require("typescript");
const { createClient } = require("@supabase/supabase-js");

const root = path.resolve(__dirname, "..");
const hash = "a".repeat(64);
const object = hash + "/init.mp4";
const storageUrl = "https://storage.example";
const fakeKey = "isolated-test-key";
const auth = { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false };

function load(file, dependencies, globals = {}) {
  const filename = path.join(root, file);
  const compiled = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    fileName: filename,
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
  }).outputText;
  const mod = { exports: {} };
  const context = vm.createContext({ Request, Response, Headers, Buffer, console, ...globals });
  vm.runInContext(`(function(require,module,exports){${compiled}\n})`, context, { filename })(name => {
    assert.ok(name in dependencies, "Unexpected signing dependency: " + name);
    return dependencies[name];
  }, mod, mod.exports);
  return mod.exports;
}

test("overview signing bypasses an already cached expired response and stays fresh after the next 15-minute window", async () => {
  let now = Date.parse("2026-11-29T19:00:00Z"), issued = 0;
  const cache = new Map(), expirations = new Map();
  // This models Next's persistent fetch cache. The real installed SDK constructs its requests.
  const fetchThroughCache = async (input, init = {}) => {
    const url = new URL(String(input));
    assert.equal(url.origin, storageUrl);
    if (init.method === "POST") {
      assert.equal(url.pathname, "/storage/v1/object/sign/member-tutorials/" + object);
      const lifetime = JSON.parse(init.body).expiresIn;
      assert.equal(lifetime, 900);
      const cacheKey = url.href + init.body;
      if (init.cache !== "no-store" && cache.has(cacheKey)) return Response.json(cache.get(cacheKey));
      const token = "isolated-signature-" + (++issued);
      expirations.set(token, now + lifetime * 1000);
      const body = { signedURL: "/object/sign/member-tutorials/" + object + "?token=" + token };
      if (init.cache !== "no-store") cache.set(cacheKey, body);
      return Response.json(body);
    }
    const valid = (expirations.get(url.searchParams.get("token")) ?? 0) > now;
    return new Response(valid ? "verified-media" : "expired", { status: valid ? 200 : 400 });
  };

  // A stale signature exists even though the outer route response itself is not cached.
  const unscoped = createClient(storageUrl, fakeKey, { auth, global: { fetch: fetchThroughCache } }).storage.from("member-tutorials");
  const original = await unscoped.createSignedUrl(object, 900);
  assert.equal((await fetchThroughCache(original.data.signedUrl)).status, 200);
  now += 16 * 60 * 1000;
  const stale = await unscoped.createSignedUrl(object, 900);
  assert.equal((await fetchThroughCache(stale.data.signedUrl)).status, 400, "Control reproduces an expired cached signing response");

  const storage = load("src/lib/mission/storage.ts", {
    "@supabase/supabase-js": { createClient },
    "@/lib/supabase/config": { SUPABASE_URL: storageUrl },
  }, { process: { env: { SUPABASE_SERVICE_ROLE_KEY: fakeKey } }, fetch: fetchThroughCache });
  const media = load("src/lib/mission/media.ts", {
    "node:fs/promises": {},
    "node:path": path,
    "@/lib/mission/storage": storage,
    "../../../media/one-mission/manifest.json": { assets: { "init.mp4": { sha256: hash, size: 14, contentType: "video/mp4" } } },
  });
  for (const method of ["GET", "HEAD"]) {
    const response = await media.serveMissionOverview(new Request("https://example.org/videos/one-mission/init.mp4", { method }), ["init.mp4"]);
    assert.equal(response.status, 307);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const delivered = await fetchThroughCache(response.headers.get("location"));
    assert.equal(delivered.status, 200, "The approved media URL must still be usable after earlier URLs expire");
    assert.equal(await delivered.text(), "verified-media");
    now += 16 * 60 * 1000;
  }
  assert.equal(issued, 3, "Both overview requests reached the signer instead of reusing the stale cache entry");
});
