import { createHmac, timingSafeEqual } from "node:crypto";

const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
export const STREAM_AUDIENCE_COOKIE = "om_stream_audience_v1";

export function audienceRequest(value: unknown): { sessionId: string; viewerKey: string } | null {
  if (!value || typeof value !== "object") return null;
  const data = value as Record<string, unknown>;
  if (typeof data.sessionId !== "string" || !uuid.test(data.sessionId)
    || typeof data.viewerKey !== "string" || !uuid.test(data.viewerKey)) return null;
  return { sessionId: data.sessionId.toLowerCase(), viewerKey: data.viewerKey.toLowerCase() };
}

function signature(id: string, secret: string) {
  return createHmac("sha256", secret).update(`stream-audience-cookie:v1\0${id}`).digest("base64url");
}

export function audienceViewer(cookieHeader: string | null, viewerKey: string, secret: string) {
  const cookie = cookieHeader?.split(";").map(value => value.trim()).find(value => value.startsWith(`${STREAM_AUDIENCE_COOKIE}=`))?.slice(STREAM_AUDIENCE_COOKIE.length + 1);
  const parts = cookie?.split(".") ?? [];
  const [id, signed] = parts;
  if (parts.length === 2 && id && uuid.test(id) && signed && /^[A-Za-z0-9_-]{43}$/.test(signed)) {
    const expected = signature(id, secret);
    if (signed.length === expected.length && timingSafeEqual(Buffer.from(signed), Buffer.from(expected))) {
      return { id, cookie: `${id}.${expected}` };
    }
  }
  // The browser key is shared across tabs during initial cookie creation. Once
  // signed, the cookie remains authoritative if a page sends a different key.
  const canonical = viewerKey.toLowerCase();
  return { id: canonical, cookie: `${canonical}.${signature(canonical, secret)}` };
}

/** No account IDs, IP addresses or raw browser identifiers are stored. */
export function audienceViewerHash(sessionId: string, viewerId: string, secret: string) {
  return createHmac("sha256", secret).update(`stream-audience-view:v1\0${sessionId}\0${viewerId}`).digest("hex");
}

export function audienceSessionQuery(value: string | null): string | null {
  return value && uuid.test(value) ? value.toLowerCase() : null;
}
