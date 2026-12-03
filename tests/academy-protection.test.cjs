const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const manifest = require("../media/tool-guides/manifest.json");

const root = path.resolve(__dirname, "..");
function load(file, dependencies) {
  const source = fs.readFileSync(path.join(root, file), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  });
  const exports = {};
  new Function("require", "exports", outputText)(id => {
    assert.ok(id in dependencies, `Unexpected dependency ${id} in ${file}`);
    return dependencies[id];
  }, exports);
  return exports;
}

function harness() {
  const state = { issued: [], downloads: 0 };
  const media = load("src/lib/training/media-access.ts", {});
  const handlers = load("src/app/videos/[...asset]/route.ts", {
    "@/lib/training/media-access": media,
    "@/lib/mission/media": { serveMissionOverview: async () => new Response("public overview") },
    "../../../../media/tool-guides/manifest.json": manifest,
    "@/lib/supabase/admin": { createAdminClient: () => ({ storage: { from: bucket => {
      assert.equal(bucket, "member-tutorials");
      return {
        createSignedUrl: async (object, seconds) => {
          state.issued.push({ object, seconds });
          return { data: { signedUrl: "https://storage.example/temporary-playback" } };
        },
        download: async () => { state.downloads++; return { data: new Blob(["WEBVTT\n"]) }; },
      };
    } } }) },
  });
  return { state, async request(asset = "tool-guides/academy-01-gold-foundations-v1.mp4", headers = {}, method = "GET") {
    return handlers[method](new Request("https://weare1mission.com/videos/" + asset, { method, headers }), {
      params: { asset: asset.split("/") },
    });
  } };
}

test("public-viewing policy remains explicit while browser hotlink attempts are denied before signing", async () => {
    const h = harness();
    assert.equal((await h.request()).status, 307);
    assert.equal((await h.request(undefined, { origin: "https://floor.weare1mission.com", "sec-fetch-site": "same-site" })).status, 307);
    assert.equal((await h.request(undefined, { origin: "capacitor://localhost" })).status, 307);
    const count = h.state.issued.length;
    for (const headers of [
      { origin: "https://copied-site.example" },
      { origin: "https://weare1mission.com.attacker.example" },
      { origin: "null" },
      { "sec-fetch-site": "cross-site" },
    ]) assert.equal((await h.request(undefined, headers)).status, 403);
    assert.equal(h.state.issued.length, count);
    // These browser headers are an anti-hotlink layer, not authentication.
    assert.equal((await h.request()).status, 307);
});

test("public academy playback preserves caption delivery and seeking without a member account", async () => {
  const h = harness();
  for (const method of ["GET", "HEAD"]) {
    assert.equal((await h.request(undefined, { Range: "bytes=0-1" }, method)).status, 307);
    const caption = await h.request("tool-guides/academy-01-gold-foundations-v1.vtt", {}, method);
    assert.equal(caption.status, 200);
    assert.equal(await caption.text(), method === "HEAD" ? "" : "WEBVTT\n");
    assert.match(caption.headers.get("cache-control"), /private, no-store/);
  }
  assert.equal((await h.request("one-mission/overview.m3u8")).status, 200);
});

test("public browser bundles do not include the academy narration or exercise answer library", () => {
  const esbuild = require("esbuild");
  const result = esbuild.buildSync({
    entryPoints: [path.join(root, "src/components/academy/TradingAcademy.tsx")],
    bundle: true, platform: "browser", write: false, metafile: true,
    external: ["react", "react/jsx-runtime", "next/*", "lucide-react"],
    loader: { ".css": "empty" },
    tsconfig: path.join(root, "tsconfig.json"),
  });
  const inputs = Object.keys(result.metafile.inputs).join("\n");
  assert.doesNotMatch(inputs, /academy-course\.json|academy-practice-content|academy-content/);
  const text = result.outputFiles.map(file => file.text).join("\n");
  const course = require("../src/lib/training/academy-course.json");
  assert.ok(!text.includes(course[0].scenes[0].narration));
});
