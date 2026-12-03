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
