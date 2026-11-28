import { randomBytes } from "node:crypto";
import { streamVisitor } from "@/app/stream/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { digest, respond, smallJson, watchPageUrl, zoomIngestUrl } from "./config";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

async function ownerSetup() {
  const { hostId } = await streamVisitor();
  if (!hostId) return { response: respond({ error: "Only the broadcast host can configure Zoom." }, 403) };
  const db = createAdminClient();
  const streamUrl = zoomIngestUrl();
  if (!db || !streamUrl) return { response: respond({ error: "Zoom setup is temporarily unavailable." }, 503) };
  const source = db.from("stream_zoom_source");
  const { data, error } = await source.select("key_hash").eq("singleton", true).maybeSingle();
  if (error) return { response: respond({ error: "Zoom setup is temporarily unavailable." }, 503) };
  const previous = data?.key_hash as string | undefined;
  return { source, previous, settings: { streamUrl, watchPageUrl, revision: previous ? digest(previous) : null } };
}

export async function GET() {
  const setup = await ownerSetup();
  return setup.response ?? respond(setup.settings!);
}

export async function POST(request: Request) {
  const origin = request.headers.get("origin");
  if (origin && origin !== new URL(request.url).origin) return respond({ error: "Open Zoom setup on the One Mission website." }, 403);
  const setup = await ownerSetup();
  if (setup.response) return setup.response;
  const payload = await smallJson(request);
  if (!payload || !("revision" in payload)) return respond({ error: "Refresh Zoom setup and try again." }, 400);
  const conflict = () => respond({ error: "The key changed in another session. Refresh Zoom setup." }, 409);
  if (payload.revision !== setup.settings.revision) return conflict();

  const token = randomBytes(32).toString("base64url");
  const keyHash = digest(token);
  // Compare-and-swap makes an accidental retry or a stale second tab harmless.
  const result = setup.previous
    ? await setup.source.update({ key_hash: keyHash }).eq("singleton", true).eq("key_hash", setup.previous).select("singleton").maybeSingle()
    : await setup.source.insert({ singleton: true, key_hash: keyHash }).select("singleton").maybeSingle();
  if (result.error?.code === "23505" || (!result.error && !result.data)) return conflict();
  if (result.error) return respond({ error: "The stream key could not be saved. Refresh Zoom setup and try again." }, 503);
  return respond({ ...setup.settings, revision: digest(keyHash), streamKey: "live?token=" + token });
}
