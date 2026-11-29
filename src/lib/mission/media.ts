import { readFile } from "node:fs/promises";
import path from "node:path";
import { createAdminClient } from "@/lib/supabase/admin";
import manifest from "../../../media/one-mission/manifest.json";

type OverviewAsset = { sha256: string; size: number; contentType: string };
const assets: Record<string, OverviewAsset> = manifest.assets;
const headers = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};

/** The public overview exposes its own explicit release catalog, never the storage bucket. */
export async function serveMissionOverview(request: Request, parts: string[]): Promise<Response> {
  if (parts.length !== 1) return new Response(null, { status: 404, headers });
  const name = parts[0];
  if (name === "overview.m3u8") {
    if (!Object.keys(assets).length) return new Response(null, { status: 503, headers });
    try {
      const playlist = await readFile(path.join(process.cwd(), "media/one-mission/overview.m3u8"), "utf8");
      if (!playlist.startsWith("#EXTM3U")) return new Response(null, { status: 503, headers });
      return new Response(request.method === "HEAD" ? null : playlist, {
        headers: { ...headers, "Content-Type": "application/vnd.apple.mpegurl; charset=utf-8", "Content-Length": String(Buffer.byteLength(playlist)) },
      });
    } catch { return new Response(null, { status: 503, headers }); }
  }
  if (!Object.hasOwn(assets, name)) return new Response(null, { status: 404, headers });
  const admin = createAdminClient();
  if (!admin) return new Response(null, { status: 503, headers });
  const { data, error } = await admin.storage.from("member-tutorials").createSignedUrl(assets[name].sha256 + "/" + name, 15 * 60);
  if (error || !data?.signedUrl) return new Response(null, { status: 503, headers });
  return new Response(null, { status: 307, headers: { ...headers, Location: data.signedUrl } });
}
