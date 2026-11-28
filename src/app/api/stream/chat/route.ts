import { createHmac } from "node:crypto";
import { streamVisitor } from "@/app/stream/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { respond, smallJson } from "../http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const messageId = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;

function clean(value: unknown) {
  return typeof value === "string" ? value.normalize("NFKC").replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu, " ").replace(/\s+/gu, " ").trim() : "";
}

export async function POST(request: Request) {
  const origin = request.headers.get("origin");
  if (origin && origin !== new URL(request.url).origin) return respond({ error: "Open chat on One Mission." }, 403);
  const data = await smallJson(request, 4096);
  if (!data) return respond({ error: "Invalid chat request." }, 400);
  const db = createAdminClient();
  if (!db) return respond({ error: "Chat is temporarily unavailable." }, 503);
  const { hostId } = await streamVisitor();
  if (data.action === "pause" || data.action === "remove") {
    if (!hostId) return respond({ error: "Only the host can moderate chat." }, 403);
    if (data.action === "pause" && typeof data.paused === "boolean") {
      const { error } = await db.from("stream_chat_settings").update({ paused: data.paused }).eq("singleton", true);
      return error ? respond({ error: "Could not update chat." }, 503) : respond({ paused: data.paused });
    }
    if (data.action === "remove" && typeof data.id === "string" && messageId.test(data.id)) {
      const { error } = await db.from("stream_chat_messages").delete().eq("id", data.id);
      return error ? respond({ error: "Could not remove the message." }, 503) : respond({ removed: true });
    }
    return respond({ error: "Invalid moderation request." }, 400);
  }
  if (data.action !== "send" || typeof data.id !== "string" || !messageId.test(data.id)) return respond({ error: "Invalid message." }, 400);
  const name = hostId ? "Matthew Thayer" : clean(data.name);
  const body = clean(data.body);
  if (!name || name.length > 32) return respond({ error: "Enter a display name of up to 32 characters." }, 400);
  if (!hostId && /^(?:matthew(?: cole)? thayer|matty pips|host|moderator|admin|one mission)$/i.test(name)) {
    return respond({ error: "Choose a different display name." }, 400);
  }
  if (!body || body.length > 400) return respond({ error: "Enter a message of up to 400 characters." }, 400);
  const address = (request.headers.get("x-vercel-forwarded-for") || request.headers.get("x-forwarded-for") || "local").split(",")[0].trim();
  const scope = createHmac("sha256", process.env.SUPABASE_SERVICE_ROLE_KEY!).update("public-stream-chat\0" + address).digest("hex");
  const { data: result, error } = await db.rpc("post_stream_chat", { p_id: data.id, p_name: name, p_body: body, p_host: Boolean(hostId), p_scope: scope });
  if (error) return respond({ error: "Message could not be confirmed. Try again." }, 503);
  if (result === "paused") return respond({ error: "The host has paused chat." }, 409);
  if (result === "slow_down") return respond({ error: "Give others a turn. Try again in a few seconds." }, 429);
  return result === "sent" ? respond({ sent: true }) : respond({ error: "Chat is temporarily unavailable." }, 503);
}
