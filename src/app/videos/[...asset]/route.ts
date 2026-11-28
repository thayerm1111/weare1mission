import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { memberAccessDenied } from "@/lib/memberAccess";
import assets from "../../../../media/tool-guides/manifest.json";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const headers = {
  "Cache-Control": "private, no-store",
  "Vary": "Cookie, Authorization",
  "Referrer-Policy": "no-referrer",
};
const bucket = "member-tutorials";
type Context = { params: { asset: string[] } };

async function serve(request: Request, { params }: Context): Promise<Response> {
  const path = params.asset.join("/");
  if (!Object.hasOwn(assets, path)) return new Response(null, { status: 404, headers });

  const client = createClient();
  if (!client) return new Response(null, { status: 503, headers });
  const bearer = request.headers.get("authorization")?.match(/^Bearer (.+)$/i)?.[1];
  const { data: { user } } = await client.auth.getUser(bearer);
  if (!user) return new Response(null, { status: 401, headers });
  const denied = await memberAccessDenied(client, user.id);
  if (denied) return new Response(null, { status: denied.status, headers });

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
