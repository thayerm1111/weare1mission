export const watchPageUrl = "https://weare1mission.com/stream";

export function zoomIngestUrl() {
  try {
    const url = new URL(process.env.STREAM_ZOOM_INGEST_URL || "rtmp://kodama.proxy.rlwy.net:10571/zoom");
    if (!["rtmp:", "rtmps:"].includes(url.protocol) || !url.hostname || url.username || url.password || url.search || url.hash) return null;
    return url.href.replace(/\/$/, "");
  } catch { return null; }
}

export { digest, respond, smallJson } from "../http";
