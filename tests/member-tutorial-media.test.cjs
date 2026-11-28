const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const manifest = require("../media/tool-guides/manifest.json");

const root = path.resolve(__dirname, "..");
const source = fs.readFileSync(path.join(root, "src/app/videos/[...asset]/route.ts"), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
});

function playback({ signedIn = true, membershipStatus = null } = {}) {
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
    "@/lib/supabase/server": { createClient: () => ({ auth: { getUser: async () => ({ data: { user: signedIn ? { id: "u" } : null } }) } }) },
    "@/lib/supabase/admin": { createAdminClient: () => ({ storage: { from: bucket => { assert.equal(bucket, "member-tutorials"); return storage; } } }) },
    "@/lib/memberAccess": { memberAccessDenied: async () => membershipStatus ? new Response(null, { status: membershipStatus }) : null },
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

test("all six tutorials and captions bypass public file serving while thumbnails stay visible", () => {
  const names = Object.keys(manifest);
  assert.equal(names.filter(name => name.endsWith(".mp4")).length, 6);
  for (const name of names) {
    assert.equal(fs.existsSync(path.join(root, "public/videos", name)), false, name);
    const poster = name.startsWith("tool-guides/") ? name.replace(/\.[^.]+$/, ".webp") : "welcome-v1-poster.webp";
    assert.equal(fs.existsSync(path.join(root, "public/videos", poster)), true, poster);
  }
});

test("sign-in and active member checks run before playback or subtitle bytes can be issued", async () => {
  for (const name of Object.keys(manifest)) {
    for (const [options, expected] of [[{ signedIn: false }, 401], [{ membershipStatus: 403 }, 403], [{ membershipStatus: 503 }, 503]]) {
      const p = playback(options);
      const response = await p.request(name);
      assert.equal(response.status, expected);
      assert.match(response.headers.get("Cache-Control"), /private, no-store/);
      assert.equal(response.headers.get("Location"), null);
      assert.deepEqual(p.issued, []);
    }
  }
});

test("signed MP4 redirects preserve GET/HEAD and captions are returned same-origin", async () => {
  const p = playback();
  const video = "tool-guides/atlas-v1.mp4";
  for (const method of ["GET", "HEAD"]) {
    const response = await p.request(video, method);
    assert.equal(response.status, 307);
    assert.equal(response.headers.get("location"), "https://storage.example/signed-playback");
    assert.deepEqual(p.issued.at(-1), { object: manifest[video] + "/atlas-v1.mp4", seconds: 900 });
  }
  assert.equal(await (await p.request("welcome-v1.vtt")).text(), "WEBVTT\n");
  assert.equal(await (await p.request("welcome-v1.vtt", "HEAD")).text(), "");
  const unknown = await p.request("tool-guides/invented.mp4");
  assert.equal(unknown.status, 404);
});
