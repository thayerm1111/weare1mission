import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, open, readFile, readdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("../", import.meta.url));
const sources = path.join(repo, "media/tool-guides");
const output = path.join(repo, "public/videos/tool-guides");
const manifest = JSON.parse(await readFile(path.join(sources, "manifest.json"), "utf8"));
await mkdir(output, { recursive: true });

for (const [name, expected] of Object.entries(manifest)) {
  const directory = path.join(sources, name);
  const parts = (await readdir(directory)).filter(file => /^\d{3}\.part$/.test(file)).sort();
  if (!parts.length) throw new Error("Missing video source for " + name);
  const filename = path.join(output, name + ".mp4");
  const pending = filename + "." + process.pid + ".tmp";
  const digest = createHash("sha256");
  try {
    const target = await open(pending, "wx");
    try {
      for (const part of parts) {
        for await (const chunk of createReadStream(path.join(directory, part))) {
          digest.update(chunk);
          await target.writeFile(chunk);
        }
      }
    } finally {
      await target.close();
    }
    if (digest.digest("hex") !== expected) throw new Error("Video failed integrity check: " + name);
    await rename(pending, filename);
  } finally {
    await rm(pending, { force: true });
  }
}
