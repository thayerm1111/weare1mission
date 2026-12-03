const mediaHeaders = {
  "Cache-Control": "private, no-store",
  "Cross-Origin-Resource-Policy": "same-site",
  "X-Content-Type-Options": "nosniff",
};
const nativeOrigins = new Set(["capacitor://localhost", "https://localhost", "http://localhost"]);
const missionHosts = new Set(["weare1mission.com", "www.weare1mission.com", "floor.weare1mission.com"]);

function trustedOrigin(value: string, ownOrigin: string): boolean {
  if (value === ownOrigin || nativeOrigins.has(value)) return true;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.port && missionHosts.has(url.hostname);
  } catch { return false; }
}

/**
 * Prevent another website from hotlinking our playback signer. Fetch Metadata
 * and Origin are browser safeguards, not an access-control boundary:
 * non-browser clients can omit/spoof them and public lessons remain recordable.
 */
export async function mediaAccessDenied(request: Request): Promise<Response | null> {
  const ownOrigin = new URL(request.url).origin;
  const origin = request.headers.get("origin");
  const site = request.headers.get("sec-fetch-site");
  if ((origin && !trustedOrigin(origin, ownOrigin)) || (site === "cross-site" && !origin)) {
    return new Response(null, { status: 403, headers: mediaHeaders });
  }
  return null;
}
