import { createHash, timingSafeEqual } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import manifest from "../../../../../media/one-mission/manifest.json";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type OverviewAsset = { sha256: string; size: number; contentType: string };
const assets: Record<string, OverviewAsset> = manifest.assets;
const bucket = "member-tutorials";
const responseHeaders = {
  "Content-Type": "application/json",
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: responseHeaders });
}

/** Temporary release importer: only a hashed, expiring server grant can mint these upload URLs. */
function authorized(request: Request): boolean {
  try {
    const configured = process.env.ONE_MISSION_MEDIA_IMPORT_AUTH;
    const bearer = /^Bearer (\S{32,512})$/i.exec(request.headers.get("authorization") ?? "");
    if (!configured || !bearer) return false;
    const grant = JSON.parse(configured);
    if (!grant || typeof grant !== "object" || !/^[a-f0-9]{64}$/.test(grant.sha256)) return false;
    const expiresAt = typeof grant.expiresAt === "string"
      ? Date.parse(grant.expiresAt)
      : typeof grant.expiresAt === "number" ? grant.expiresAt : NaN;
    if (!Number.isSafeInteger(expiresAt) || expiresAt <= Date.now()) return false;
    return timingSafeEqual(createHash("sha256").update(bearer[1]).digest(), Buffer.from(grant.sha256, "hex"));
  } catch {
    return false;
  }
}

export async function POST(request: Request): Promise<Response> {
  if (!authorized(request)) return json({ error: "unauthorized" }, 401);
  let body: unknown;
  try {
    const text = await request.text();
    if (text.length > 256) return json({ error: "invalid_request" }, 400);
    body = JSON.parse(text);
  } catch {
    return json({ error: "invalid_request" }, 400);
  }
  if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).length !== 1 || !("filename" in body)) {
    return json({ error: "invalid_request" }, 400);
  }
  const filename = body.filename;
  if (typeof filename !== "string" || !/^(?:init\.mp4|segment\d{3,6}\.m4s)$/.test(filename) || !Object.hasOwn(assets, filename)) {
    return json({ error: "unknown_asset" }, 404);
  }
  const asset = assets[filename];
  if (!/^[a-f0-9]{64}$/.test(asset.sha256) || !Number.isSafeInteger(asset.size) || asset.size < 2 || asset.contentType !== "video/mp4") {
    return json({ error: "release_unavailable" }, 503);
  }

  try {
    const admin = createAdminClient();
    if (!admin) return json({ error: "storage_unavailable" }, 503);
    const bucketState = await admin.storage.getBucket(bucket);
    if (bucketState.error || !bucketState.data || bucketState.data.public) return json({ error: "storage_unavailable" }, 503);
    const storage = admin.storage.from(bucket);
    const listed = await storage.list(asset.sha256, { search: filename, limit: 100 });
    if (listed.error || !listed.data) return json({ error: "storage_unavailable" }, 503);
    const existing = listed.data.find(file => file.name === filename);
    if (existing) {
      if (Number(existing.metadata?.size) !== asset.size) return json({ error: "stored_asset_mismatch" }, 409);
      return json({ alreadyStored: true });
    }
    if (!authorized(request)) return json({ error: "unauthorized" }, 401);
    const signed = await storage.createSignedUploadUrl(asset.sha256 + "/" + filename, { upsert: false });
    if (signed.error || !signed.data?.signedUrl) return json({ error: "storage_unavailable" }, 503);
    return json({ signedUrl: signed.data.signedUrl });
  } catch {
    return json({ error: "storage_unavailable" }, 503);
  }
}

export function GET(): Response {
  return json({ error: "unauthorized" }, 401);
}
