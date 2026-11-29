const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

const root = path.resolve(__dirname, "..");
const source = fs.readFileSync(path.join(root, "src/lib/mission/media.ts"), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
});
const playlist = '#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:10.000000,\nsegment000.m4s\n#EXT-X-ENDLIST\n';
const assets = {
  "init.mp4": { sha256: "a".repeat(64), size: 1000, contentType: "video/mp4" },
  "segment000.m4s": { sha256: "b".repeat(64), size: 2000, contentType: "video/mp4" },
};

function media({ configured = true, signingError = false, missingPlaylist = false, emptyManifest = false, invalidPlaylist = false } = {}) {
  const issued = [];
  const dependencies = {
    "node:fs/promises": { readFile: async (filename, encoding) => {
      assert.equal(filename, path.join(process.cwd(), "media/one-mission/overview.m3u8"));
      assert.equal(encoding, "utf8");
      if (missingPlaylist) throw new Error("ENOENT");
      return invalidPlaylist ? "unavailable" : playlist;
    } },
    "node:path": path,
    "../../../media/one-mission/manifest.json": { assets: emptyManifest ? {} : assets },
    "@/lib/supabase/admin": { createAdminClient: () => configured ? ({ storage: { from: bucket => {
      assert.equal(bucket, "member-tutorials");
      return { createSignedUrl: async (object, seconds) => {
        issued.push({ object, seconds });
        return signingError ? { error: { message: "Object not found" } } : { data: { signedUrl: "https://storage.example/overview?signature=" + issued.length } };
      } };
    } } }) : null },
  };
  const handlers = {};
  new Function("require", "exports", outputText)(id => {
    assert.ok(id in dependencies, id);
    return dependencies[id];
  }, handlers);
  return { issued, request: (parts, method = "GET") => handlers.serveMissionOverview(new Request("https://example.org/videos/one-mission/overview", { method }), parts) };
}

test("the public overview playlist has correct HLS MIME and HEAD metadata without storage credentials", async () => {
  const p = media({ configured: false });
  for (const method of ["GET", "HEAD"]) {
    const response = await p.request(["overview.m3u8"], method);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "application/vnd.apple.mpegurl; charset=utf-8");
    assert.equal(response.headers.get("content-length"), String(Buffer.byteLength(playlist)));
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(await response.text(), method === "HEAD" ? "" : playlist);
  }
  assert.deepEqual(p.issued, []);
});

test("only release-approved overview media receives a fresh method-preserving signed redirect", async () => {
  const p = media();
  for (const [name, asset] of Object.entries(assets)) {
    for (const method of ["GET", "HEAD"]) {
      const response = await p.request([name], method);
      assert.equal(response.status, 307);
      assert.equal(response.headers.get("location"), "https://storage.example/overview?signature=" + p.issued.length);
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.deepEqual(p.issued.at(-1), { object: asset.sha256 + "/" + name, seconds: 900 });
    }
  }
});

test("overview requests cannot expose unlisted objects, tutorial media, directories, or traversal paths", async () => {
  const p = media();
  for (const parts of [[], ["segment001.m4s"], ["welcome-v1.mp4"], ["manifest.json"], ["toString"], ["../init.mp4"], ["..", "welcome-v1.mp4"], ["folder", "init.mp4"]]) {
    const response = await p.request(parts);
    assert.equal(response.status, 404, JSON.stringify(parts));
    assert.equal(response.headers.get("location"), null);
  }
  assert.deepEqual(p.issued, []);
});

test("missing release files or storage access report unavailable rather than an invalid playback redirect", async () => {
  for (const options of [{ missingPlaylist: true }, { invalidPlaylist: true }, { emptyManifest: true }]) {
    const response = await media(options).request(["overview.m3u8"]);
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("location"), null);
  }
  for (const options of [{ configured: false }, { signingError: true }]) {
    const response = await media(options).request(["init.mp4"]);
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("location"), null);
  }
});
