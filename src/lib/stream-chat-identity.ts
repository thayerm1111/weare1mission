import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";

export const CHAT_COOKIE = "om-stream-chat";

// Separate from public audience presence, user-selected names and shared IPs.
// A browser cannot nominate a different viewer as the author of its messages.
export function chatBrowser(header: string | null, secret: string) {
  function sign(purpose: string, id: string) {
    return createHmac("sha256", secret).update("stream-chat:" + purpose + "\0" + id).digest("hex");
  }
  const raw = header?.split(";").map(part => part.trim()).find(part => part.startsWith(CHAT_COOKIE + "="));
  const token = raw?.slice(CHAT_COOKIE.length + 1).match(/^([a-f0-9-]{36})\.([a-f0-9]{64})$/);
  const id = token && timingSafeEqual(Buffer.from(token[2]), Buffer.from(sign("cookie", token[1])))
    ? token[1] : randomUUID();
  return { cookie: id + "." + sign("cookie", id), key: sign("browser", id) };
}
