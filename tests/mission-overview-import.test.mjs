import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { extractVerifiedArchive, validateOverviewManifest, validateOverviewPlaylist } from "../scripts/prepare-mission-overview.mjs";

const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const files = { "init.mp4": Buffer.from("init-fixture"), "segment000.m4s": Buffer.from("segment-fixture") };
const manifest = {
  version: 1, archiveSha256: "a".repeat(64), durationSeconds: 10,
  resolution: { width: 1920, height: 1080 },
  assets: Object.fromEntries(Object.entries(files).map(([name, bytes]) => [name, { sha256: digest(bytes), size: bytes.length, contentType: "video/mp4" }])),
};
const playlist = '#EXTM3U\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:10,\nsegment000.m4s\n#EXT-X-ENDLIST\n';

function entry(name, bytes, type = "0", link = "") {
  const header = Buffer.alloc(512);
  header.write(name, 0, 100);
  header.write("0000600\0", 100, 8);
  header.write("0000000\0", 108, 8);
  header.write("0000000\0", 116, 8);
  header.write(bytes.length.toString(8).padStart(11, "0") + "\0", 124, 12);
  header.write("00000000000\0", 136, 12);
  header.fill(32, 148, 156);
  header.write(type, 156, 1);
  header.write(link, 157, 100);
  header.write("ustar\0", 257, 6);
  header.write("00", 263, 2);
  const checksum = header.reduce((sum, value) => sum + value, 0);
  header.write(checksum.toString(8).padStart(6, "0") + "\0 ", 148, 8);
  return Buffer.concat([header, bytes, Buffer.alloc((512 - bytes.length % 512) % 512)]);
}

async function fixture(entries, check, customManifest = manifest) {
  const directory = await mkdtemp(path.join(tmpdir(), "mission-import-test-"));
  try {
    const archive = path.join(directory, "fixture.tar.gz");
    await writeFile(archive, gzipSync(Buffer.concat([...entries, Buffer.alloc(1024)])));
    await check(() => extractVerifiedArchive(archive, directory, customManifest), directory);
  } finally { await rm(directory, { recursive: true, force: true }); }
}

test("a verified regular-file overview archive produces exactly the approved bytes", async () => {
  await fixture(Object.entries(files).map(([name, bytes]) => entry(name, bytes)), async (extract, directory) => {
    assert.deepEqual(await extract(), Object.keys(files));
    for (const [name, bytes] of Object.entries(files)) assert.deepEqual(await readFile(path.join(directory, name)), bytes);
  });
});

test("archive extraction rejects traversal, links, extra entries, duplicates, and missing assets", async () => {
  const valid = Object.entries(files).map(([name, bytes]) => entry(name, bytes));
  for (const entries of [
    [entry("../init.mp4", files["init.mp4"]), valid[1]],
    [entry("init.mp4", files["init.mp4"], "2", "../../outside"), valid[1]],
    [...valid, entry("unapproved.mp4", Buffer.from("extra"))],
    [valid[0], ...valid],
    [valid[0]],
  ]) await fixture(entries, async extract => { await assert.rejects(extract()); });
});

test("archive extraction rejects altered bytes and invalid manifest sizes before upload", async () => {
  const tampered = Buffer.from(files["segment000.m4s"]);
  tampered[0] ^= 1;
  await fixture([entry("init.mp4", files["init.mp4"]), entry("segment000.m4s", tampered)], async extract => {
    await assert.rejects(extract(), /checksum/);
  });
  const oversized = structuredClone(manifest);
  oversized.assets["init.mp4"].size = 45_000_001;
  assert.throws(() => validateOverviewManifest(oversized), /asset metadata/);
  const unsafe = structuredClone(manifest);
  unsafe.assets["../escape"] = unsafe.assets["init.mp4"];
  assert.throws(() => validateOverviewManifest(unsafe), /asset metadata/);
});

test("the tracked playlist must be complete and reference precisely the released local assets", () => {
  validateOverviewPlaylist(playlist, manifest);
  for (const invalid of [playlist.replace("#EXT-X-ENDLIST", ""), playlist.replace("segment000.m4s", "https://example.org/external.m4s"), playlist.replace("init.mp4", "other.mp4"), playlist + "unlisted.m4s\n"]) {
    assert.throws(() => validateOverviewPlaylist(invalid, manifest));
  }
  assert.deepEqual(validateOverviewManifest({ version: 1, assets: {} }, { allowEmpty: true }), []);
  assert.throws(() => validateOverviewManifest({ version: 1, assets: {} }), /incomplete/);
});
