import { createAdminClient } from "@/lib/supabase/admin";
import { serveMissionOverview } from "@/lib/mission/media";
import { mediaAccessDenied } from "@/lib/training/media-access";
import assets from "../../../../media/tool-guides/manifest.json";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Signed playback URLs expire. Never reuse a cached Storage signing response,
// including across deployments where Next's Data Cache can retain an old token.
export const fetchCache = "force-no-store";
export const revalidate = 0;

const headers = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Resource-Policy": "same-site",
  "X-Content-Type-Options": "nosniff",
  "X-Robots-Tag": "noindex, nofollow, noarchive",
};
const bucket = "member-tutorials";
type Context = { params: { asset: string[] } };

async function serve(request: Request, { params }: Context): Promise<Response> {
  if (params.asset[0] === "one-mission") return serveMissionOverview(request, params.asset.slice(1));
  // Only released assets can be requested; the private bucket is never listed.
  const path = params.asset.join("/");
  if (!Object.hasOwn(assets, path)) return new Response(null, { status: 404, headers });
  const denied = await mediaAccessDenied(request);
  if (denied) return denied;

  const admin = createAdminClient();
  if (!admin) return new Response(null, { status: 503, headers });
  const source = admin.storage.from(bucket);
  const object = assets[path as keyof typeof assets] + "/" + params.asset.at(-1);

  if (path.endsWith(".vtt")) {
    // Same-origin text tracks also work in players without cross-origin media enabled.
    const { data, error } = await source.download(object);
    if (error || !data) return new Response(null, { status: 503, headers });
    return new Response(request.method === "HEAD" ? null : data, {
      headers: { ...headers, "Content-Type": "text/vtt; charset=utf-8", "Content-Length": String(data.size) },
    });
  }

  // The CDN handles the original Range header, including Safari's initial two-byte probe.
  const { data, error } = await source.createSignedUrl(object, 15 * 60);
  if (error || !data) return new Response(null, { status: 503, headers });
  return new Response(null, { status: 307, headers: { ...headers, Location: data.signedUrl } });
}

export { serve as GET, serve as HEAD };
