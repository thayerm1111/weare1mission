import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const repo = fileURLToPath(new URL("../", import.meta.url));
const sources = path.join(repo, "media/tool-guides");
const manifest = JSON.parse(await readFile(path.join(sources, "manifest.json"), "utf8"));
const bucket = "member-tutorials";
const shouldPublish = process.env.VERCEL_ENV === "production" || process.argv.includes("--publish");

// Only this original exceeds the production Storage upload ceiling. The private
// source stays lossless; the release manifest names the exact CDN representation.
const atlasPath = "tool-guides/atlas-v1.mp4";
const atlasSourceHash = "108d21c68e89867e8203e90b1238522914b09bf0e5145f315c3618cedf57b859";
const atlasPlaybackSize = 23_066_957;
const sha256 = value => createHash("sha256").update(value).digest("hex");

async function encodeAtlas(master, digest) {
  const directory = await mkdtemp(path.join(tmpdir(), "om-atlas-"));
  try {
    const source = path.join(directory, "source.mp4");
    const destination = path.join(directory, "playback.mp4");
    await writeFile(source, master);
    const ffmpeg = path.join(repo, "node_modules/@ffmpeg-installer/linux-x64/ffmpeg");
    await promisify(execFile)(ffmpeg, [
      "-hide_banner", "-loglevel", "error", "-nostdin", "-cpuflags", "sse2", "-threads", "2", "-i", source,
      "-map", "0:v:0", "-map", "0:a:0", "-map_metadata", "-1", "-map_chapters", "-1",
      "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-maxrate", "1300k", "-bufsize", "1800k",
      "-pix_fmt", "yuv420p", "-threads", "2", "-x264-params", "asm=sse2", "-c:a", "copy",
      "-movflags", "+faststart", destination,
    ]);
    const content = await readFile(destination);
    if (content.length !== atlasPlaybackSize || sha256(content) !== digest) {
      throw new Error("Atlas playback encode does not match the verified release.");
    }
    return content;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function sourceBytes(name) {
  const filename = path.basename(name);
  if (!name.startsWith("tool-guides/") || !name.endsWith(".mp4")) {
    return readFile(path.join(sources, filename));
  }
  const directory = path.join(sources, path.basename(filename, ".mp4"));
  const parts = (await readdir(directory)).filter(file => /^\d{3}\.part$/.test(file)).sort();
  return Buffer.concat(await Promise.all(parts.map(part => readFile(path.join(directory, part)))));
}

async function privateStorage() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Publishing member videos requires the project's Supabase URL and server role key.");
  const { createClient } = await import("@supabase/supabase-js");
  const { storage } = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  let { data: info } = await storage.getBucket(bucket);
  if (!info) {
    const created = await storage.createBucket(bucket, { public: false, allowedMimeTypes: ["video/mp4", "text/vtt"] });
    if (created.error) {
      // Another deployment may have created the bucket while this one was starting.
      ({ data: info } = await storage.getBucket(bucket));
      if (!info) throw new Error("Unable to create private tutorial storage: " + created.error.message);
    } else {
      ({ data: info } = await storage.getBucket(bucket));
    }
  }
  if (info?.public !== false) throw new Error("Tutorial storage must be a verified private bucket.");
  return { url, key, files: storage.from(bucket) };
}

// Supabase TUS accepts 6 MiB chunks. On a dropped connection, read the server's
// offset before retrying so the same bytes are never appended twice.
async function uploadVideo(target, name, content) {
  const endpoint = new URL("/storage/v1/upload/resumable", target.url);
  const auth = { authorization: "Bearer " + target.key, apikey: target.key, "Tus-Resumable": "1.0.0" };
  const metadata = { bucketName: bucket, objectName: name, contentType: "video/mp4", cacheControl: "300" };
  const encoded = Object.entries(metadata).map(([k, v]) => k + " " + Buffer.from(v).toString("base64")).join(",");
  const create = await fetch(endpoint, {
    method: "POST", headers: { ...auth, "Upload-Length": String(content.length), "Upload-Metadata": encoded },
  });
  if (!create.ok || !create.headers.get("location")) throw new Error("Video upload could not start (" + create.status + ").");
  const location = new URL(create.headers.get("location"), endpoint);
  const directStorageHost = endpoint.hostname.replace(/\.supabase\.co$/, ".storage.supabase.co");
  if (location.origin !== endpoint.origin && !(location.protocol === "https:" && location.hostname === directStorageHost && !location.port)) {
    throw new Error("Storage returned an unexpected upload host.");
  }
  let offset = 0;
  let retries = 0;
  while (offset < content.length) {
    const end = Math.min(offset + 6 * 1024 * 1024, content.length);
    const patch = await fetch(location, {
      method: "PATCH", redirect: "error",
      headers: { ...auth, "Content-Type": "application/offset+octet-stream", "Upload-Offset": String(offset) },
      body: content.subarray(offset, end),
    }).catch(() => null);
    if (patch?.ok && patch.headers.get("upload-offset") === String(end)) {
      offset = end;
      retries = 0;
      continue;
    }
    if ((patch && patch.status < 500 && ![408, 409, 423, 429].includes(patch.status)) || ++retries > 3) {
      throw new Error("Video upload failed (" + (patch?.status ?? "network") + ").");
    }
    await delay(1000 * retries);
    const resume = await fetch(location, { method: "HEAD", redirect: "error", headers: auth }).catch(() => null);
    const value = resume?.headers.get("upload-offset");
    if (!resume?.ok || !value || !/^\d+$/.test(value)) throw new Error("Could not read the resumable video upload offset.");
    const accepted = Number(value);
    if (accepted < offset || accepted > end) throw new Error("Invalid offset in the video upload.");
    offset = accepted;
  }
}

async function publish(target, name, digest, master) {
  const size = name === atlasPath ? atlasPlaybackSize : master.length;
  const file = path.basename(name);
  const key = digest + "/" + file;
  async function exists() {
    const listing = await target.files.list(digest, { search: file });
    if (listing.error) throw new Error("Could not check " + name + ": " + listing.error.message);
    const stored = listing.data.find(item => item.name === file);
    if (stored && Number(stored.metadata?.size) !== size) throw new Error("Stored size mismatch for " + name);
    return Boolean(stored);
  }
  if (!(await exists())) {
    const content = name === atlasPath ? await encodeAtlas(master, digest) : master;
    try {
      if (file.endsWith(".mp4")) {
        await uploadVideo(target, key, content);
      } else {
        const result = await target.files.upload(key, content, { contentType: "text/vtt", cacheControl: "300" });
        if (result.error) throw new Error(result.error.message);
      }
    } catch (error) {
      // A concurrent build can finish publishing this immutable object first.
      if (!(await exists())) throw error;
    }
    if (!(await exists())) throw new Error("Upload could not be verified for " + name);
    console.log("Published private tutorial asset " + name);
  }
  if (file.endsWith(".mp4")) {
    const signed = await target.files.createSignedUrl(key, 60);
    if (signed.error) throw new Error("CDN signing failed for " + name);
    const probe = await fetch(signed.data.signedUrl, { headers: { Range: "bytes=0-1" } });
    if (probe.status !== 206 || probe.headers.get("content-range") !== "bytes 0-1/" + size
      || !master.subarray(0, 2).equals(Buffer.from(await probe.arrayBuffer()))) {
      throw new Error("CDN byte-range playback check failed for " + name);
    }
  }
}

const target = shouldPublish ? await privateStorage() : null;
for (const [name, digest] of Object.entries(manifest)) {
  const content = await sourceBytes(name);
  const expected = name === atlasPath ? atlasSourceHash : digest;
  if (sha256(content) !== expected) throw new Error("Tutorial checksum failed: " + name);
  // Older local builds assembled MP4s here. No private media may enter Next's public asset output.
  await rm(path.join(repo, "public/videos", name), { force: true });
  if (target) await publish(target, name, digest, content);
}
console.log("Verified six member tutorials and their English captions.");
