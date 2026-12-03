const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const manifest = require("../media/tool-guides/manifest.json");
const academy = require("../src/lib/training/academy-media.json");

const root = path.resolve(__dirname, "..");
const source = fs.readFileSync(path.join(root, "src/app/videos/[...asset]/route.ts"), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
});

function playback() {
  const issued = [];
  const storage = {
    async createSignedUrl(object, seconds) {
      issued.push({ object, seconds });
      return { data: { signedUrl: "https://storage.example/signed-playback" } };
    },
    async download(object) {
      issued.push({ object });
      return { data: new Blob(["WEBVTT\n"]) };
    },
  };
  const dependencies = {
    "@/lib/training/media-access": { mediaAccessDenied: async () => null },
    "@/lib/mission/media": { serveMissionOverview: () => { throw new Error("Tutorial requests must keep their existing media handler."); } },
    "@/lib/supabase/admin": { createAdminClient: () => ({ storage: { from: bucket => { assert.equal(bucket, "member-tutorials"); return storage; } } }) },
    "../../../../media/tool-guides/manifest.json": manifest,
  };
  const handlers = {};
  new Function("require", "exports", outputText)(id => { assert.ok(id in dependencies); return dependencies[id]; }, handlers);
  const request = (asset, method = "GET") => handlers[method](
    new Request("https://example.org/videos/" + asset, { method, headers: { Range: "bytes=0-1" } }),
    { params: { asset: asset.split("/") } },
  );
  return { issued, request };
}

test("all tutorials and academy films use the media route and have public posters", () => {
  const names = Object.keys(manifest);
  assert.equal(academy.length, 8);
  assert.equal(names.filter(name => name.endsWith(".mp4")).length, 6 + academy.length);
  for (const name of names) {
    assert.equal(fs.existsSync(path.join(root, "public/videos", name)), false, name);
    if (name.startsWith("tool-guides/academy-")) continue;
    const poster = name.startsWith("tool-guides/") ? name.replace(/\.[^.]+$/, ".webp") : "welcome-v1-poster.webp";
    assert.equal(fs.existsSync(path.join(root, "public/videos", poster)), true, poster);
  }
  for (const film of academy) {
    assert.ok(manifest[film.src.replace(/^\/videos\//, "")], film.src);
    assert.ok(manifest[film.captions.replace(/^\/videos\//, "")], film.captions);
    assert.equal(fs.existsSync(path.join(root, "public", film.poster)), true, film.poster);
    assert.ok(["9/16", "16/9"].includes(film.aspectRatio), `${film.lessonId}: supported native video proportions`);
    assert.equal(film.chapters.length, 6);
    assert.ok(film.chapters.every((chapter, index) => chapter.start >= 0 && chapter.start < film.duration
      && (index === 0 || chapter.start > film.chapters[index - 1].start)), film.lessonId);
  }
});

test("all published tutorials can be fetched and sought without a cookie or bearer token", async () => {
  const p = playback();
  for (const [name, digest] of Object.entries(manifest)) {
    const object = digest + "/" + path.basename(name);
    for (const method of ["GET", "HEAD"]) {
      const response = await p.request(name, method);
      if (name.endsWith(".mp4")) {
        // The method-preserving redirect lets the native player send its original byte range to storage.
        assert.equal(response.status, 307);
        assert.equal(response.headers.get("location"), "https://storage.example/signed-playback");
        assert.match(response.headers.get("cache-control"), /no-store/);
        assert.deepEqual(p.issued.at(-1), { object, seconds: 900 });
      } else {
        assert.equal(response.status, 200);
        assert.equal(response.headers.get("content-type"), "text/vtt; charset=utf-8");
        assert.equal(response.headers.get("content-length"), String("WEBVTT\n".length));
        assert.equal(await response.text(), method === "HEAD" ? "" : "WEBVTT\n");
        assert.deepEqual(p.issued.at(-1), { object });
      }
    }
  }
});

test("public media requests cannot expose storage objects outside the release manifest", async () => {
  const p = playback();
  for (const name of ["tool-guides/unpublished.mp4", "internal/notes.vtt", "toString", "tool-guides/../welcome-v1.mp4"]) {
    const response = await p.request(name);
    assert.equal(response.status, 404);
    assert.equal(response.headers.get("location"), null);
  }
  assert.deepEqual(p.issued, []);
});

test("Next's production runtime refreshes media signatures even when an expired signing response is already cached", async () => {
  const originalFetch = globalThis.fetch;
  const originalAsyncLocalStorage = globalThis.AsyncLocalStorage;
  globalThis.AsyncLocalStorage ??= require("node:async_hooks").AsyncLocalStorage;
  const { AppRouteRouteModule } = require("next/dist/compiled/next-server/app-route.runtime.prod.js");
  const { NextRequest } = require("next/dist/server/web/spec-extension/request");
  const { IncrementalCache, CacheHandler } = require("next/dist/server/lib/incremental-cache");
  const { createClient } = require("@supabase/supabase-js");

  // Only the storage transport and cache persistence are test doubles. Next's
  // route configuration, fetch policy/keying, and the Supabase signing POST run
  // through their installed production implementations.
  const entries = new Map();
  class MemoryStorage extends CacheHandler {
    async get(key) { return entries.get(key) ?? null; }
    async set(key, value) { entries.set(key, { value, lastModified: Date.now() }); }
  }
  const prerenderManifest = {
    version: 4, routes: {}, dynamicRoutes: {}, notFoundRoutes: [],
    preview: { previewModeId: "media-cache-test", previewModeSigningKey: "unused", previewModeEncryptionKey: "unused" },
  };
  const incrementalCache = new IncrementalCache({
    dev: false, appDir: true, fetchCache: true, requestHeaders: {},
    getPrerenderManifest: () => prerenderManifest, CurCacheHandler: MemoryStorage,
    experimental: { ppr: false },
  });
  let now = Math.floor(Date.now() / 1000);
  let signedRequests = 0;
  globalThis.fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input.url);
    assert.equal(url.origin, "https://storage.example.test");
    assert.match(url.pathname, /^\/storage\/v1\/object\/sign\/member-tutorials\//);
    assert.equal(init.method, "POST");
    const { expiresIn } = JSON.parse(init.body);
    assert.equal(expiresIn, 900);
    signedRequests += 1;
    const token = Buffer.from(JSON.stringify({ iat: now, exp: now + expiresIn, serial: signedRequests })).toString("base64url");
    return Response.json({ signedURL: url.pathname.replace("/storage/v1", "") + "?token=" + token });
  };

  try {
    const userland = {};
    const dependencies = {
      "@/lib/training/media-access": { mediaAccessDenied: async () => null },
    "@/lib/mission/media": { serveMissionOverview: () => { throw new Error("Unexpected mission asset"); } },
      "@/lib/supabase/admin": {
        createAdminClient: () => createClient("https://storage.example.test", "test-service-key", {
          auth: { autoRefreshToken: false, persistSession: false },
        }),
      },
      "../../../../media/tool-guides/manifest.json": manifest,
    };
    new Function("require", "exports", outputText)(id => { assert.ok(id in dependencies); return dependencies[id]; }, userland);
    function moduleFor(exports) {
      return new AppRouteRouteModule({
        userland: exports, resolvedPagePath: "/app/videos/[...asset]/route.ts",
        definition: { kind: "APP_ROUTE", page: "/videos/[...asset]/route", pathname: "/videos/[...asset]", filename: "route", bundlePath: "app/videos/[...asset]/route" },
      });
    }
    const asset = academy[0].src.replace(/^\/videos\//, "");
    async function request(route, method = "GET") {
      const context = {
        params: { asset: asset.split("/") }, prerenderManifest,
        renderOpts: { supportsDynamicResponse: true, originalPathname: "/videos/[...asset]/route", incrementalCache, experimental: { ppr: false } },
      };
      const response = await route.handle(new NextRequest("https://example.org/videos/" + asset, { method, headers: { Range: "bytes=0-1" } }), context);
      await context.renderOpts.waitUntil;
      assert.equal(response.status, 307);
      assert.match(response.headers.get("cache-control"), /no-store/);
      return JSON.parse(Buffer.from(new URL(response.headers.get("location")).searchParams.get("token"), "base64url").toString());
    }

    // Reproduce the original defect, including a cache entry surviving release:
    // force-dynamic and a no-store RESPONSE alone did not prevent POST caching.
    const oldExports = { ...userland };
    delete oldExports.fetchCache;
    delete oldExports.revalidate;
    const oldRoute = moduleFor(oldExports);
    const original = await request(oldRoute);
    now += 901;
    const expired = await request(oldRoute);
    assert.deepEqual(expired, original);
    assert.ok(expired.exp < now);
    assert.equal(signedRequests, 1);
    assert.ok(entries.size > 0, "the regression harness must exercise the real persistent fetch cache");

    const currentRoute = moduleFor(userland);
    for (const method of ["GET", "HEAD", "GET"]) {
      const before = signedRequests;
      const fresh = await request(currentRoute, method);
      assert.equal(signedRequests, before + 1, "every media request must reach the signing service");
      assert.equal(fresh.iat, now);
      assert.ok(fresh.exp > now, "an expired cached signature must never be reused");
      now += 901;
    }
  } finally {
    globalThis.fetch = originalFetch;
    if (originalAsyncLocalStorage === undefined) delete globalThis.AsyncLocalStorage;
    else globalThis.AsyncLocalStorage = originalAsyncLocalStorage;
  }
});
