import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, open, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { createGunzip } from "node:zlib";

const repo = fileURLToPath(new URL("../", import.meta.url));
const media = path.join(repo, "media/one-mission");
const bucket = "member-tutorials";
const digestPattern = /^[a-f0-9]{64}$/;
const filenamePattern = /^(?:init\.mp4|segment\d{3,6}\.m4s)$/;

export function validateOverviewManifest(manifest, { allowEmpty = false } = {}) {
  if (!manifest || manifest.version !== 1 || !manifest.assets || Array.isArray(manifest.assets)
    || typeof manifest.assets !== "object") throw new Error("Invalid One Mission overview manifest.");
  const entries = Object.entries(manifest.assets);
  if (!entries.length && allowEmpty) return entries;
  if (!entries.length || !digestPattern.test(manifest.archiveSha256)
    || !Number.isFinite(manifest.durationSeconds) || manifest.durationSeconds <= 0
    || !Number.isInteger(manifest.resolution?.width) || manifest.resolution.width <= 0
    || !Number.isInteger(manifest.resolution?.height) || manifest.resolution.height <= 0) {
    throw new Error("One Mission overview release metadata is incomplete.");
  }
  if (!Object.hasOwn(manifest.assets, "init.mp4") || entries.length < 2 || entries.length > 1000) {
    throw new Error("One Mission overview requires an init file and media segments.");
  }
  for (const [name, asset] of entries) {
    if (!filenamePattern.test(name) || !asset || !digestPattern.test(asset.sha256)
      || !Number.isSafeInteger(asset.size) || asset.size <= 1 || asset.size > 45_000_000
      || asset.contentType !== "video/mp4") throw new Error("Invalid One Mission overview asset metadata.");
  }
  return entries;
}

export function validateOverviewPlaylist(playlist, manifest) {
  const lines = playlist.trim().split(/\r?\n/);
  if (lines[0] !== "#EXTM3U" || !lines.includes("#EXT-X-ENDLIST")) {
    throw new Error("One Mission overview playlist is not a complete video.");
  }
  const names = new Set();
  for (const line of lines) {
    if (!line) continue;
    if (!line.startsWith("#")) names.add(line);
    if (line.includes("URI=")) {
      const match = /^#EXT-X-MAP:URI="([^"]+)"$/.exec(line);
      if (!match) throw new Error("Unexpected One Mission overview playlist resource.");
      names.add(match[1]);
    }
  }
  const expected = Object.keys(manifest.assets);
  if (names.size !== expected.length || expected.some(name => !names.has(name))
    || [...names].some(name => !Object.hasOwn(manifest.assets, name))) {
    throw new Error("One Mission overview playlist does not match its approved assets.");
  }
}

async function readExact(file, size, position) {
  const bytes = Buffer.alloc(size);
  let read = 0;
  while (read < size) {
    const result = await file.read(bytes, read, size - read, position + read);
    if (!result.bytesRead) throw new Error("The overview archive is truncated.");
    read += result.bytesRead;
  }
  return bytes;
}

async function writeAll(file, bytes) {
  let written = 0;
  while (written < bytes.length) {
    const result = await file.write(bytes, written, bytes.length - written);
    if (!result.bytesWritten) throw new Error("Could not write the overview import file.");
    written += result.bytesWritten;
  }
}

const tarText = (bytes, start, length) => bytes.subarray(start, start + length).toString("utf8").split("\0", 1)[0];
function tarOctal(bytes, start, length) {
  const text = tarText(bytes, start, length).trim();
  if (!/^[0-7]+$/.test(text)) throw new Error("Unsupported overview archive number format.");
  const value = Number.parseInt(text, 8);
  if (!Number.isSafeInteger(value)) throw new Error("Invalid overview archive size.");
  return value;
}

/** Strict regular-file USTAR extraction: no paths, links, duplicates, or metadata records. */
export async function extractVerifiedArchive(archive, directory, manifest) {
  const entries = validateOverviewManifest(manifest);
  const maximum = entries.reduce((sum, [, asset]) => sum + 512 + Math.ceil(asset.size / 512) * 512, 0) + 65_536;
  const tarPath = path.join(directory, "verified-source.tar");
  let expanded = 0;
  const limiter = new Transform({ transform(chunk, _encoding, callback) {
    expanded += chunk.length;
    callback(expanded > maximum ? new Error("Overview archive exceeds its expected size.") : null, chunk);
  } });
  try {
    await pipeline(createReadStream(archive), createGunzip(), limiter, createWriteStream(tarPath, { flags: "wx", mode: 0o600 }));
  } catch { throw new Error("Could not expand the verified overview archive."); }
  const file = await open(tarPath, "r");
  const found = new Set();
  try {
    const length = (await file.stat()).size;
    if (length % 512 !== 0) throw new Error("Invalid overview archive block length.");
    let offset = 0;
    let ended = false;
    while (offset < length) {
      const header = await readExact(file, 512, offset);
      offset += 512;
      if (header.every(byte => byte === 0)) {
        if (length - offset < 512) throw new Error("Overview archive end marker is incomplete.");
        while (offset < length) {
          const trailing = await readExact(file, Math.min(65_536, length - offset), offset);
          if (!trailing.every(byte => byte === 0)) throw new Error("Unexpected trailing overview archive data.");
          offset += trailing.length;
        }
        ended = true;
        break;
      }
      const storedChecksum = tarOctal(header, 148, 8);
      const checksum = header.reduce((sum, byte, index) => sum + (index >= 148 && index < 156 ? 32 : byte), 0);
      const name = tarText(header, 0, 100);
      const size = tarOctal(header, 124, 12);
      if (checksum !== storedChecksum || !filenamePattern.test(name) || !Object.hasOwn(manifest.assets, name)
        || found.has(name) || (header[156] !== 0 && header[156] !== 48)
        || tarText(header, 157, 100) || tarText(header, 345, 155)
        || tarText(header, 257, 6) !== "ustar" || size !== manifest.assets[name].size) {
        throw new Error("Overview archive contains an unexpected or unsafe entry.");
      }
      const destination = await open(path.join(directory, name), "wx", 0o600);
      const digest = createHash("sha256");
      try {
        let copied = 0;
        while (copied < size) {
          const bytes = await readExact(file, Math.min(1024 * 1024, size - copied), offset + copied);
          digest.update(bytes);
          await writeAll(destination, bytes);
          copied += bytes.length;
        }
      } finally { await destination.close(); }
      if (digest.digest("hex") !== manifest.assets[name].sha256) throw new Error("Overview asset checksum does not match the release.");
      found.add(name);
      offset += Math.ceil(size / 512) * 512;
    }
    if (!ended || found.size !== entries.length) throw new Error("The overview archive is missing an approved asset.");
  } finally { await file.close(); }
  return entries.map(([name]) => name);
}

async function downloadArchive(url, destination, manifest) {
  let source;
  try { source = new URL(url); } catch { throw new Error("The overview import URL is invalid."); }
  let response;
  for (let redirects = 0; redirects <= 4; redirects++) {
    if (source.protocol !== "https:" || source.username || source.password) throw new Error("The overview import requires HTTPS.");
    try { response = await fetch(source, { redirect: "manual", signal: AbortSignal.timeout(120_000) }); }
    catch { throw new Error("The overview import download could not connect."); }
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get("location");
      await response.body?.cancel();
      if (!location || redirects === 4) throw new Error("The overview import redirect could not be followed.");
      try { source = new URL(location, source); } catch { throw new Error("The overview import redirect is invalid."); }
      continue;
    }
    break;
  }
  if (!response?.ok || !response.body) throw new Error("The overview import download is unavailable.");
  const maximum = Object.values(manifest.assets).reduce((sum, asset) => sum + asset.size + 1024, 0) + 1024 * 1024;
  const file = await open(destination, "wx", 0o600);
  const digest = createHash("sha256");
  let received = 0;
  try {
    for await (const bytes of response.body) {
      received += bytes.length;
      if (received > maximum) throw new Error("Overview import exceeds its expected size.");
      digest.update(bytes);
      await writeAll(file, bytes);
    }
  } catch { throw new Error("The overview import could not finish downloading."); }
  finally { await file.close(); }
  if (digest.digest("hex") !== manifest.archiveSha256) throw new Error("Overview archive checksum does not match the release.");
}

async function privateStorage() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Overview publishing requires the project's configured server storage access.");
  const { createClient } = await import("@supabase/supabase-js");
  const { storage } = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: info, error } = await storage.getBucket(bucket);
  if (error || !info || info.public !== false) throw new Error("The existing private media bucket could not be verified.");
  return storage.from(bucket);
}

async function storedSize(storage, name, asset) {
  const { data, error } = await storage.list(asset.sha256, { search: name, limit: 100 });
  if (error || !data) throw new Error("Could not inspect the overview's existing media objects.");
  const object = data.find(item => item.name === name);
  if (!object) return null;
  if (Number(object.metadata?.size) !== asset.size) throw new Error("Stored overview asset size does not match the release.");
  return asset.size;
}

async function verifyPlayback(storage, name, asset) {
  const { data, error } = await storage.createSignedUrl(asset.sha256 + "/" + name, 60);
  if (error || !data?.signedUrl) throw new Error("Could not sign the overview playback check.");
  let response;
  try { response = await fetch(data.signedUrl, { headers: { Range: "bytes=0-1" }, signal: AbortSignal.timeout(30_000) }); }
  catch { throw new Error("The overview playback check could not connect."); }
  if (response.status !== 206 || response.headers.get("content-range") !== "bytes 0-1/" + asset.size
    || (await response.arrayBuffer()).byteLength !== 2) throw new Error("Overview byte-range playback verification failed.");
}

export async function prepareMissionOverview() {
  const production = process.env.VERCEL_ENV === "production" || process.argv.includes("--publish");
  const manifest = JSON.parse(await readFile(path.join(media, "manifest.json"), "utf8"));
  const entries = validateOverviewManifest(manifest, { allowEmpty: !production });
  if (!entries.length) { console.log("One Mission overview manifest is awaiting release media."); return; }
  const playlist = await readFile(path.join(media, "overview.m3u8"), "utf8");
  validateOverviewPlaylist(playlist, manifest);
  if (!production) { console.log("Verified One Mission overview release metadata."); return; }

  const storage = await privateStorage();
  const missing = [];
  for (const [name, asset] of entries) if (await storedSize(storage, name, asset) === null) missing.push([name, asset]);
  if (missing.length) {
    const source = process.env.ONE_MISSION_OVERVIEW_IMPORT_URL;
    if (!source) throw new Error("Overview media is missing; provide ONE_MISSION_OVERVIEW_IMPORT_URL for this production import.");
    const directory = await mkdtemp(path.join(tmpdir(), "om-overview-"));
    try {
      const archive = path.join(directory, "source.tar.gz");
      await downloadArchive(source, archive, manifest);
      await extractVerifiedArchive(archive, directory, manifest);
      for (const [name, asset] of missing) {
        const content = await readFile(path.join(directory, name));
        // All source bytes were validated before the first storage mutation.
        const { error } = await storage.upload(asset.sha256 + "/" + name, content, {
          contentType: asset.contentType, cacheControl: "31536000", upsert: false,
        });
        // A concurrent deployment may have published the same immutable object.
        if (error && await storedSize(storage, name, asset) === null) throw new Error("Overview media upload did not complete.");
        if (await storedSize(storage, name, asset) === null) throw new Error("Overview media upload could not be verified.");
      }
    } finally { await rm(directory, { recursive: true, force: true }); }
  }
  for (const [name, asset] of entries) await verifyPlayback(storage, name, asset);
  console.log("Verified " + entries.length + " private One Mission overview playback assets.");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  prepareMissionOverview().catch(error => {
    console.error(error instanceof Error ? error.message : "One Mission overview preparation failed.");
    process.exitCode = 1;
  });
}
