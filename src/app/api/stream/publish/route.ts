import { randomBytes } from "node:crypto";
import { digest, respond } from "../http";
import { relayOrigin, streamVisitor } from "@/app/stream/server";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request: Request) {
  const origin = request.headers.get("origin");
  if (origin && origin !== new URL(request.url).origin) {
    return respond({ error: "Open the studio on the One Mission website." }, 403);
  }
  const { hostId } = await streamVisitor();
  if (!hostId) return respond({ error: "Only the broadcast host can go live." }, 403);
  const relay = relayOrigin();
  const db = createAdminClient();
  if (!relay || !db) return respond({ error: "The broadcast connection is temporarily unavailable." }, 503);
  const token = randomBytes(32).toString("base64url");
  const hash = digest(token);
  const tickets = db.from("stream_publish_tickets");
  await tickets.delete().lt("expires_at", new Date().toISOString());
  const { error } = await tickets.insert({ token_hash: hash, expires_at: new Date(Date.now() + 60_000).toISOString() });
  if (error) return respond({ error: "The broadcast connection is temporarily unavailable." }, 503);
  const ingest = new URL("/ingest", relay);
  ingest.protocol = ingest.protocol === "https:" ? "wss:" : "ws:";
  return respond({ token, ingestUrl: ingest.href }, 200);
}
