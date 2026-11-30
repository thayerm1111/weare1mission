import { relayOrigin } from "@/app/stream/server";
import { streamSessionId } from "@/lib/stream-viewers";

export type LiveStreamSession = { live: boolean; sessionId: string | null };

/** The relay is authoritative. An unreachable relay is never treated as offline. */
export async function getLiveStreamSession(_options?: { fresh?: boolean }): Promise<LiveStreamSession> {
  const relay = relayOrigin();
  if (!relay) throw new Error("Stream status is unavailable.");
  const response = await fetch(new URL("/status", relay), {
    cache: "no-store",
    credentials: "omit",
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error("Stream status is unavailable.");
  const data: unknown = await response.json();
  if (!data || typeof data !== "object") throw new Error("Invalid stream status.");
  const state = data as { live?: unknown; playbackUrl?: unknown };
  if (state.live === false) return { live: false, sessionId: null };
  if (state.live !== true || typeof state.playbackUrl !== "string") throw new Error("Invalid stream status.");
  const playback = new URL(state.playbackUrl, relay);
  const sessionId = streamSessionId(playback.href);
  if (playback.origin !== relay || !sessionId) throw new Error("Invalid stream session.");
  return { live: true, sessionId };
}
