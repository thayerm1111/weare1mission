import { streamVisitor, relayOrigin } from "@/app/stream/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getLiveStreamSession } from "@/lib/stream-session";
import { joinDetails, readPass, signPass, streamAddress } from "@/lib/stream-admission";
import { respond, smallJson } from "../http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  if (request.headers.get("origin") !== new URL(request.url).origin) return respond({ error: "Open the stream on One Mission." }, 403);
  const input = await smallJson(request, 2048);
  if (!input) return respond({ error: "Invalid request." }, 400);
  const secret = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const db = createAdminClient();
  const unavailable = () => respond({ error: "We couldn’t connect to the stream. Please try again." }, 503);
  if (!db || !secret) return unavailable();
  try {
    let id: string | null = null;
    const ip = streamAddress(request);
    const details = joinDetails(input);
    if (input.action === "host") {
      if (!(await streamVisitor()).hostId) return respond({ denied: "expired" }, 403);
      id = "host";
    } else {
      if (!ip) return unavailable();
      if (input.action === "join") {
        if (!details) return respond({ error: "Enter your first and last name and a valid email address." }, 400);
      } else if (input.action === "check" || input.action === "leave") {
        id = readPass(input.pass, "room", secret);
        if (!id) return respond({ denied: "expired" }, 403);
        if (input.action === "leave") {
          const { error } = await db.from("stream_attendees").update({ removed: "left" }).eq("id", id).is("removed", null);
          return error ? unavailable() : respond({ left: true });
        }
      } else return respond({ error: "Unknown request." }, 400);
    }

    const { sessionId } = await getLiveStreamSession();
    if (id !== "host") {
      const { data, error } = await db.rpc("stream_admission", {
        p_id: id, p_session: sessionId, p_ip: ip, p_name: details?.name ?? null, p_email: details?.email ?? null,
      });
      if (error || !data) return unavailable();
      if (data.denied === "limit") return respond({ error: "Please wait a minute before joining again." }, 429);
      if (data.denied) return respond({ denied: data.denied }, 403);
      id = data.id;
    }
    if (!id) return unavailable();
    const playbackUrl = sessionId
      ? relayOrigin() + "/live/" + sessionId + "/index.m3u8?pass=" + signPass(id, "video:" + sessionId, secret) + "&adaptive=1"
      : null;
    return respond({ live: !!sessionId, playbackUrl, ...(input.action === "join" ? { pass: signPass(id, "room", secret) } : {}) });
  } catch { return unavailable(); }
}
