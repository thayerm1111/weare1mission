import { academyAssetKey } from "./academy-encryption.mjs";

const moduleIdPattern = /^[a-z0-9][a-z0-9-]{0,79}$/;
const digestPattern = /^[a-f0-9]{64}$/;
const types = { film: "video/mp4", captions: "text/vtt", course: "application/json" };

/** Validate a complete, unique inventory before trusting paths or publishing any object. */
export function validateAcademyManifest(manifest) {
  if (!manifest || manifest.version !== 1 || manifest.keyEnv !== "ACADEMY_RELEASE_KEY_V1"
    || !Array.isArray(manifest.modules) || manifest.modules.length !== 12
    || manifest.modules.some(id => typeof id !== "string" || !moduleIdPattern.test(id))
    || new Set(manifest.modules).size !== 12
    || !Array.isArray(manifest.assets) || manifest.assets.length !== 25) {
    throw new Error("Invalid advanced academy release inventory.");
  }
  const names = new Set(), destinations = new Set(), inventory = new Map();
  let courses = 0;
  for (const asset of manifest.assets) {
    if (!asset || !Object.hasOwn(types, asset.kind) || asset.contentType !== types[asset.kind]
      || !Number.isSafeInteger(asset.bytes) || asset.bytes <= 0
      || !digestPattern.test(asset.sha256) || !digestPattern.test(asset.encryptedSha256)
      || typeof asset.name !== "string" || names.has(asset.name)
      || !Array.isArray(asset.parts) || !asset.parts.length
      || asset.parts.some((part, index) => part !== `${asset.name}/${String(index).padStart(3, "0")}.part`)) {
      throw new Error("Invalid or duplicate encrypted academy asset.");
    }
    names.add(asset.name);
    if (asset.kind === "course") {
      if (asset.name !== "course.json.enc" || asset.moduleId !== undefined || asset.objectKey !== undefined) throw new Error("Invalid encrypted course identity.");
      courses++;
      continue;
    }
    if (!manifest.modules.includes(asset.moduleId)) throw new Error("Media belongs to an unknown academy module.");
    const extension = asset.kind === "film" ? "mp4" : "vtt";
    const expectedName = `${asset.moduleId}.${extension}.enc`;
    const expectedKey = academyAssetKey(asset.moduleId, asset.sha256, extension);
    if (asset.name !== expectedName || asset.objectKey !== expectedKey || destinations.has(expectedKey)) throw new Error("Unexpected or duplicate protected media destination.");
    destinations.add(expectedKey);
    const module = inventory.get(asset.moduleId) ?? {};
    if (module[asset.kind]) throw new Error("Duplicate module media kind.");
    module[asset.kind] = asset;
    inventory.set(asset.moduleId, module);
  }
  if (courses !== 1 || manifest.modules.some(id => !inventory.get(id)?.film || !inventory.get(id)?.captions)) {
    throw new Error("Every academy module requires one film and one caption asset.");
  }
  return inventory;
}

/** Bind the decrypted curriculum to the exact content-addressed objects in this release. */
export function validateAcademyCourse(course, manifest) {
  const inventory = validateAcademyManifest(manifest);
  if (!Array.isArray(course) || course.length !== 12 || new Set(course.map(module => module?.id)).size !== 12
    || new Set(course.map(module => module?.number)).size !== 12) throw new Error("The encrypted course is incomplete or repeats a module.");
  for (const module of course) {
    const media = inventory.get(module?.id);
    if (!media || !Number.isInteger(module.number) || module.number < 1 || module.number > 12
      || module.chapters?.length !== 6 || module.questions?.length !== 3
      || !module.media || module.media.objectKey !== media.film.objectKey || module.media.captionsKey !== media.captions.objectKey
      || !Number.isFinite(module.media.duration) || module.media.duration < 300
      || !Array.isArray(module.media.chapters) || module.media.chapters.length !== 6
      || module.media.chapters.some((chapter, index, chapters) => typeof chapter.title !== "string" || !chapter.title.trim()
        || !Number.isFinite(chapter.start) || chapter.start < 0 || chapter.start >= module.media.duration
        || (index > 0 && chapter.start <= chapters[index - 1].start))) {
      throw new Error("Protected curriculum does not match its verified media inventory.");
    }
  }
  return course;
}
