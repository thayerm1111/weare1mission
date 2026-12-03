import { readFile, writeFile, mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { academyAssetKey, academyDigest, academyKey, encryptAcademy, decryptAcademy } from "./lib/academy-encryption.mjs";
import { validateAcademyCourse } from "./lib/academy-release-validation.mjs";

const args = new Map();
for (let i = 2; i < process.argv.length; i += 2) args.set(process.argv[i], process.argv[i + 1]);
for (const key of ["--course", "--media", "--key-file"]) if (!args.get(key)) throw new Error(`Missing ${key}.`);
const root = fileURLToPath(new URL("../", import.meta.url));
const destination = path.join(root, "media/advanced-academy");
const mediaDirectory = path.resolve(args.get("--media"));
const key = academyKey(await readFile(args.get("--key-file"), "utf8"));
const source = JSON.parse(await readFile(args.get("--course"), "utf8"));
const modules = Array.isArray(source) ? source : source.modules;
if (!Array.isArray(modules) || modules.length !== 12 || new Set(modules.map(module => module.id)).size !== 12) throw new Error("Exactly twelve complete modules are required.");
const assets = [];
await mkdir(destination, { recursive: true });
async function envelope(name, plaintext, extra) {
  const encrypted = encryptAcademy(plaintext, key, name);
  if (!decryptAcademy(encrypted, key, name).equals(plaintext)) throw new Error("Encryption round trip failed.");
  const directory = path.join(destination, name);
  await rm(directory, { force: true, recursive: true });
  await mkdir(directory, { recursive: true });
  const parts = [];
  for (let i = 0; i < encrypted.length; i += 2 * 1024 * 1024) {
    const part = `${String(parts.length).padStart(3, "0")}.part`;
    await writeFile(path.join(directory, part), encrypted.subarray(i, i + 2 * 1024 * 1024));
    parts.push(`${name}/${part}`);
  }
  assets.push({ name, ...extra, bytes: plaintext.length, sha256: academyDigest(plaintext), encryptedSha256: academyDigest(encrypted), parts });
}
for (const module of modules) {
  if (!/^[a-z0-9][a-z0-9-]{0,79}$/.test(module.id) || module.chapters?.length !== 6 || module.questions?.length !== 3) throw new Error("Incomplete module structure.");
  const metadata = JSON.parse(await readFile(path.join(mediaDirectory, `${module.id}.json`), "utf8"));
  const film = await readFile(path.join(mediaDirectory, `${module.id}.mp4`));
  const captions = await readFile(path.join(mediaDirectory, `${module.id}.vtt`));
  const duration = metadata.durationSeconds ?? metadata.duration;
  if (!Number.isFinite(duration) || duration < 300 || !Array.isArray(metadata.chapters) || metadata.chapters.length !== 6) throw new Error("Incomplete module media.");
  if (film.toString("ascii", 4, 8) !== "ftyp" || film.indexOf("moov") < 0 || film.indexOf("moov") > film.indexOf("mdat") || !captions.toString().startsWith("WEBVTT")) throw new Error("Invalid or non-streamable academy media.");
  const objectKey = academyAssetKey(module.id, academyDigest(film), "mp4");
  const captionsKey = academyAssetKey(module.id, academyDigest(captions), "vtt");
  const chapters = metadata.chapters.map(chapter => ({ title: chapter.title, start: chapter.start ?? chapter.startSeconds }));
  if (chapters.some(chapter => !Number.isFinite(chapter.start) || chapter.start < 0 || chapter.start >= duration)) throw new Error("Invalid chapter time.");
  module.media = { objectKey, captionsKey, duration, chapters, poster: `/images/academy/advanced/${module.id}.jpg` };
  await envelope(`${module.id}.mp4.enc`, film, { kind: "film", moduleId: module.id, objectKey, contentType: "video/mp4" });
  await envelope(`${module.id}.vtt.enc`, captions, { kind: "captions", moduleId: module.id, objectKey: captionsKey, contentType: "text/vtt" });
  const posters = path.join(root, "public/images/academy/advanced");
  await mkdir(posters, { recursive: true });
  await writeFile(path.join(posters, `${module.id}.jpg`), await readFile(path.join(mediaDirectory, `${module.id}.jpg`)));
}
await envelope("course.json.enc", Buffer.from(JSON.stringify(modules)), { kind: "course", contentType: "application/json" });
const manifest = { version: 1, keyEnv: "ACADEMY_RELEASE_KEY_V1", modules: modules.map(module => module.id), assets };
validateAcademyCourse(modules, manifest);
await writeFile(path.join(destination, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
console.log(`Packaged ${modules.length} encrypted modules and ${assets.length - 1} protected media assets.`);
