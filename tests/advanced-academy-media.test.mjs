import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { academyAssetKey, academyDigest, academyKey, encryptAcademy, decryptAcademy } from "../scripts/lib/academy-encryption.mjs";
import { validateAcademyManifest, validateAcademyCourse } from "../scripts/lib/academy-release-validation.mjs";

test("protected academy media remains encrypted and authenticates its identity", () => {
  const key = academyKey(randomBytes(32).toString("hex"));
  const original = Buffer.from("Private lesson transcript and original video bytes.");
  const sealed = encryptAcademy(original, key, "lesson.mp4.enc");
  assert.equal(sealed.includes(original), false);
  assert.deepEqual(decryptAcademy(sealed, key, "lesson.mp4.enc"), original);
  assert.throws(() => decryptAcademy(sealed, key, "other.mp4.enc"));
  assert.throws(() => decryptAcademy(sealed, randomBytes(32), "lesson.mp4.enc"));
  const modified = Buffer.from(sealed); modified[modified.length - 1] ^= 1;
  assert.throws(() => decryptAcademy(modified, key, "lesson.mp4.enc"));
});

test("content-addressed assets reject paths and do not overwrite other course versions", () => {
  const one = academyDigest(Buffer.from("version-one")), two = academyDigest(Buffer.from("version-two"));
  assert.notEqual(academyAssetKey("risk-position-sizing", one, "mp4"), academyAssetKey("risk-position-sizing", two, "mp4"));
  assert.throws(() => academyAssetKey("../public", one, "mp4"));
  assert.throws(() => academyAssetKey("risk-position-sizing", "not-a-hash", "mp4"));
  assert.throws(() => academyAssetKey("risk-position-sizing", one, "json"));
  assert.throws(() => academyKey("incomplete"));
});

function releaseFixture() {
  const key = randomBytes(32);
  const modules = Array.from({ length: 12 }, (_, i) => `module-${i + 1}`);
  const contents = new Map();
  const assets = [];
  function add(name, plaintext, extra) {
    const encrypted = encryptAcademy(plaintext, key, name);
    contents.set(`${name}/000.part`, encrypted);
    const asset = { name, ...extra, bytes: plaintext.length, sha256: academyDigest(plaintext), encryptedSha256: academyDigest(encrypted), parts: [`${name}/000.part`] };
    assets.push(asset);
    return asset;
  }
  const course = modules.map((id, i) => {
    const film = Buffer.from(`synthetic film bytes for ${id}; only an isolated contract fixture`);
    const captions = Buffer.from(`WEBVTT\n\n00:00.000 --> 00:01.000\nSynthetic ${id}`);
    const filmKey = academyAssetKey(id, academyDigest(film), "mp4");
    const captionKey = academyAssetKey(id, academyDigest(captions), "vtt");
    add(`${id}.mp4.enc`, film, { kind: "film", moduleId: id, objectKey: filmKey, contentType: "video/mp4" });
    add(`${id}.vtt.enc`, captions, { kind: "captions", moduleId: id, objectKey: captionKey, contentType: "text/vtt" });
    return { id, number: i + 1, chapters: Array.from({ length: 6 }, () => ({})), questions: [{}, {}, {}], media: {
      objectKey: filmKey, captionsKey: captionKey, duration: 360,
      chapters: Array.from({ length: 6 }, (_, j) => ({ title: `Chapter ${j + 1}`, start: j * 50 })),
    } };
  });
  add("course.json.enc", Buffer.from(JSON.stringify(course)), { kind: "course", contentType: "application/json" });
  const manifest = { version: 1, keyEnv: "ACADEMY_RELEASE_KEY_V1", modules, assets };
  return { key, contents, course, manifest };
}

test("release inventory rejects duplicate assets, missing module coverage and unsafe parts despite unchanged counts", () => {
  const { manifest } = releaseFixture();
  assert.equal(validateAcademyManifest(manifest).size, 12);
  const duplicate = structuredClone(manifest);
  duplicate.assets[1] = structuredClone(duplicate.assets[0]);
  assert.equal(duplicate.assets.length, 25);
  assert.throws(() => validateAcademyManifest(duplicate), /duplicate/);
  const repeatedModule = structuredClone(manifest);
  repeatedModule.modules[11] = repeatedModule.modules[0];
  assert.throws(() => validateAcademyManifest(repeatedModule), /inventory/);
  const foreignModule = structuredClone(manifest);
  foreignModule.modules[11] = "missing-film-and-captions";
  assert.throws(() => validateAcademyManifest(foreignModule), /unknown/);
  const unsafePart = structuredClone(manifest);
  unsafePart.assets[0].parts = ["../../private-key"];
  assert.throws(() => validateAcademyManifest(unsafePart), /asset/);
  const wrongType = structuredClone(manifest);
  wrongType.assets[0].contentType = "text/html";
  assert.throws(() => validateAcademyManifest(wrongType), /asset/);
});

test("decrypted curriculum must reference exactly the verified film and captions for every unique module", () => {
  const { course, manifest } = releaseFixture();
  assert.equal(validateAcademyCourse(course, manifest).length, 12);
  const foreignFilm = structuredClone(course);
  foreignFilm[0].media.objectKey = foreignFilm[1].media.objectKey;
  assert.throws(() => validateAcademyCourse(foreignFilm, manifest), /does not match/);
  const missingCaptions = structuredClone(course);
  missingCaptions[0].media.captionsKey = academyAssetKey(missingCaptions[0].id, "0".repeat(64), "vtt");
  assert.throws(() => validateAcademyCourse(missingCaptions, manifest), /does not match/);
  const duplicate = structuredClone(course);
  duplicate[11] = structuredClone(duplicate[0]);
  assert.throws(() => validateAcademyCourse(duplicate, manifest), /repeats/);
  const badTiming = structuredClone(course);
  badTiming[0].media.chapters[2].start = 0;
  assert.throws(() => validateAcademyCourse(badTiming, manifest), /does not match/);
});

const execFileAsync = promisify(execFile);
const repo = fileURLToPath(new URL("../", import.meta.url));

/** Execute the actual publisher in a disposable project with a fake local SDK and no inherited credentials. */
async function publisherHarness(mutate = () => {}, environment = {}) {
  const fixture = releaseFixture();
  mutate(fixture);
  const directory = await mkdtemp(path.join(tmpdir(), "academy-release-contract-"));
  const eventsFile = path.join(directory, "events.jsonl");
  try {
    await mkdir(path.join(directory, "scripts/lib"), { recursive: true });
    for (const filename of ["prepare-advanced-academy.mjs", "lib/academy-encryption.mjs", "lib/academy-release-validation.mjs"]) {
      await writeFile(path.join(directory, "scripts", filename), await readFile(path.join(repo, "scripts", filename)));
    }
    const media = path.join(directory, "media/advanced-academy");
    await mkdir(media, { recursive: true });
    for (const [name, content] of fixture.contents) {
      await mkdir(path.dirname(path.join(media, name)), { recursive: true });
      await writeFile(path.join(media, name), content);
    }
    if (!environment.TEST_MISSING_MANIFEST) await writeFile(path.join(media, "manifest.json"), JSON.stringify(fixture.manifest));
    const fakeSdk = path.join(directory, "node_modules/@supabase/supabase-js");
    await mkdir(fakeSdk, { recursive: true });
    await writeFile(path.join(fakeSdk, "package.json"), JSON.stringify({ name: "@supabase/supabase-js", type: "module", exports: "./index.mjs" }));
    await writeFile(path.join(fakeSdk, "index.mjs"), `
import { appendFileSync } from 'node:fs';
const event = value => appendFileSync(process.env.TEST_EVENTS_FILE, JSON.stringify(value)+'\\n');
export function createClient(url, key) {
  if (url !== 'https://not-a-real-project.invalid' || key !== 'fake-test-service-key') throw new Error('Unexpected test credentials');
  event('client');
  const objects = new Map();
  globalThis.fetch = async (url, options) => {
    const name = decodeURIComponent(new URL(url).pathname.slice(1));
    const bytes = objects.get(name); event('range:'+name);
    if (!bytes || options.headers.Range !== 'bytes=0-15') throw new Error('Unexpected media probe');
    return new Response(bytes.subarray(0,16), {status:206, headers:{'content-range':'bytes 0-15/'+bytes.length}});
  };
  const files = {
    async list(folder, options) { const bytes = objects.get(folder+'/'+options.search); return {data:bytes?[{name:options.search,metadata:{size:bytes.length}}]:[],error:null}; },
    async upload(name, bytes, options) { event('upload:'+name); if (options.upsert !== false) throw new Error('Immutable upload was not requested'); if (process.env.TEST_FAIL_UPLOAD && name.includes(process.env.TEST_FAIL_UPLOAD)) return {error:{message:'synthetic failure'}}; objects.set(name,Buffer.from(bytes)); return {error:null}; },
    async createSignedUrl(name) { if (!objects.has(name)) throw new Error('Missing object'); return {data:{signedUrl:'https://fake-storage.invalid/'+encodeURIComponent(name)},error:null}; },
  };
  return {storage:{async getBucket(name){if(name!=='member-tutorials')throw new Error('Unexpected bucket');event('bucket');return {data:{public:false},error:null};},from(){return files;}},from(table){if(table!=='academy_course_modules')throw new Error('Unexpected table');return {async upsert(rows){event('seed:'+rows.length);return {error:null};},select(){return {async in(column, ids){event('verify-db:'+ids.length);return {data:ids.map(module_id=>({module_id})),error:null};}};}};}};
}
`);
    const env = { VERCEL_ENV: "production", NEXT_PUBLIC_SUPABASE_URL: "https://not-a-real-project.invalid", SUPABASE_SERVICE_ROLE_KEY: "fake-test-service-key", ACADEMY_RELEASE_KEY_V1: fixture.key.toString("hex"), TEST_EVENTS_FILE: eventsFile, ...environment };
    if (environment.TEST_NO_KEY) delete env.ACADEMY_RELEASE_KEY_V1;
    let ok = true;
    try { await execFileAsync(process.execPath, [path.join(directory, "scripts/prepare-advanced-academy.mjs")], { cwd: directory, env, timeout: 12_000, maxBuffer: 500_000 }); }
    catch { ok = false; }
    const events = await readFile(eventsFile, "utf8").then(text => text.trim().split("\n").filter(Boolean).map(line => JSON.parse(line))).catch(error => { if (error.code === "ENOENT") return []; throw error; });
    return { ok, events };
  } finally { await rm(directory, { recursive: true, force: true }); }
}

test("actual publisher preflights missing manifest, wrong/missing key, a late broken asset and mismatched curriculum before SDK initialization", async () => {
  const cases = [
    [() => {}, { TEST_MISSING_MANIFEST: "1" }],
    [() => {}, { TEST_NO_KEY: "1" }],
    [() => {}, { ACADEMY_RELEASE_KEY_V1: randomBytes(32).toString("hex") }],
    [fixture => { const name = fixture.manifest.assets[23].parts[0]; const broken = Buffer.from(fixture.contents.get(name)); broken[broken.length - 1] ^= 1; fixture.contents.set(name, broken); }, {}],
    [fixture => {
      fixture.course[0].media.objectKey = fixture.course[1].media.objectKey;
      const asset = fixture.manifest.assets.at(-1);
      const plaintext = Buffer.from(JSON.stringify(fixture.course));
      const encrypted = encryptAcademy(plaintext, fixture.key, asset.name);
      Object.assign(asset, { bytes: plaintext.length, sha256: academyDigest(plaintext), encryptedSha256: academyDigest(encrypted) });
      fixture.contents.set(asset.parts[0], encrypted);
    }, {}],
  ];
  for (const [mutate, environment] of cases) {
    const result = await publisherHarness(mutate, environment);
    assert.equal(result.ok, false);
    assert.deepEqual(result.events, [], "invalid source must be rejected before creating even the fake privileged client");
  }
});

test("actual publisher seeds only after all 24 media objects are verified and never seeds after a failed final upload", async () => {
  const success = await publisherHarness();
  assert.equal(success.ok, true);
  assert.equal(success.events.filter(event => event.startsWith("upload:")).length, 24);
  assert.equal(success.events.filter(event => event.startsWith("range:")).length, 12);
  const seed = success.events.indexOf("seed:12");
  assert.ok(seed > success.events.findLastIndex(event => event.startsWith("upload:") || event.startsWith("range:")));
  assert.equal(success.events.at(-1), "verify-db:12");
  const failure = await publisherHarness(() => {}, { TEST_FAIL_UPLOAD: "module-12/" });
  assert.equal(failure.ok, false);
  assert.ok(failure.events.some(event => event.startsWith("upload:")));
  assert.equal(failure.events.some(event => event.startsWith("seed:")), false);
});
