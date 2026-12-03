import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { academyDigest, academyKey, decryptAcademy } from "./lib/academy-encryption.mjs";
import { validateAcademyManifest, validateAcademyCourse } from "./lib/academy-release-validation.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const source = path.join(root, "media/advanced-academy");
const publish = process.env.VERCEL_ENV === "production" || process.argv.includes("--publish");
let manifest;
try { manifest = JSON.parse(await readFile(path.join(source, "manifest.json"), "utf8")); }
catch (error) { if (publish || error.code !== "ENOENT") throw error; console.log("Advanced academy media has not been packaged in this local checkout."); process.exit(0); }
validateAcademyManifest(manifest);
const key = publish || process.env[manifest.keyEnv] ? academyKey(process.env[manifest.keyEnv]) : null;
async function readAsset(asset) {
  const encrypted = Buffer.concat(await Promise.all(asset.parts.map(part => readFile(path.join(source, part)))));
  if (academyDigest(encrypted) !== asset.encryptedSha256) throw new Error("Encrypted academy asset checksum failed.");
  if (!key) return null;
  const plaintext = decryptAcademy(encrypted, key, asset.name);
  if (plaintext.length !== asset.bytes || academyDigest(plaintext) !== asset.sha256) throw new Error("Decrypted academy asset checksum failed.");
  return plaintext;
}

// Preflight the entire release before opening a privileged publishing client.
// Verify one object at a time to avoid holding twelve decoded films in memory.
let course;
for (const asset of manifest.assets) {
  const plaintext = await readAsset(asset);
  if (plaintext && asset.kind === "course") {
    try { course = JSON.parse(plaintext.toString()); }
    catch { throw new Error("The encrypted academy course is not valid JSON."); }
  }
}
if (key) validateAcademyCourse(course, manifest);

let admin, files;
if (publish) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL, serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) throw new Error("Private academy publishing requires the existing server credentials.");
  const { createClient } = await import("@supabase/supabase-js");
  admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await admin.storage.getBucket("member-tutorials");
  if (error || data?.public !== false) throw new Error("Verified private member tutorial storage is required.");
  files = admin.storage.from("member-tutorials");
}
for (const asset of publish ? manifest.assets : []) {
  if (asset.kind === "course") continue;
  // Recheck the immutable source when it is consumed; a changed file must fail closed.
  const plaintext = await readAsset(asset);
  if (!plaintext) throw new Error("Protected media could not be decrypted for publishing.");
  const expectedKey = asset.objectKey;
  const folder = path.posix.dirname(expectedKey), filename = path.posix.basename(expectedKey);
  async function existing() {
    const listing = await files.list(folder, { search: filename });
    if (listing.error) throw new Error("Could not inspect the private academy media destination.");
    const item = listing.data.find(item => item.name === filename);
    if (item && Number(item.metadata?.size) !== plaintext.length) throw new Error("An immutable academy media object has an unexpected size.");
    return Boolean(item);
  }
  if (!await existing()) {
    let complete = false;
    for (let attempt = 0; attempt < 3; attempt++) {
      const result = await files.upload(expectedKey, plaintext, { contentType: asset.contentType, cacheControl: "300", upsert: false });
      if (!result.error || await existing()) { complete = true; break; }
      if (attempt < 2) await delay(1000 * (attempt + 1));
    }
    if (!complete || !await existing()) throw new Error("Private academy media upload did not complete.");
    console.log(`Published private academy ${asset.kind}: ${asset.moduleId}`);
  }
  if (asset.kind === "film") {
    const signed = await files.createSignedUrl(expectedKey, 60);
    if (signed.error || !signed.data?.signedUrl) throw new Error("Private academy media signing failed.");
    const response = await fetch(signed.data.signedUrl, { headers: { Range: "bytes=0-15" } });
    if (response.status !== 206 || response.headers.get("content-range") !== `bytes 0-15/${plaintext.length}` || !Buffer.from(await response.arrayBuffer()).equals(plaintext.subarray(0, 16))) throw new Error("Private academy video range verification failed.");
  }
}
if (publish) {
    const { error } = await admin.from("academy_course_modules").upsert(course.map(module => ({ module_id: module.id, content: module, updated_at: new Date().toISOString() })), { onConflict: "module_id" });
    if (error) throw new Error("Protected academy curriculum could not be published.");
    const verified = await admin.from("academy_course_modules").select("module_id").in("module_id", manifest.modules);
    if (verified.error || verified.data?.length !== 12) throw new Error("Protected curriculum verification failed.");
}
console.log(publish ? "Published the encrypted 12-module advanced academy release."
  : key ? "Verified the complete decrypted academy release and its media inventory."
  : "Verified the encrypted academy inventory and ciphertext checksums; decryption was not requested.");
