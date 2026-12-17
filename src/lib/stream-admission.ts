import { createHmac, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";

export const attendeeId = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;

export function joinDetails(data: Record<string, unknown>) {
  if (typeof data.name !== "string" || typeof data.email !== "string") return null;
  const name = data.name.normalize("NFKC").replace(/\s+/gu, " ").trim();
  const email = data.email.trim().toLowerCase();
  if (name.length > 100 || name.split(" ").length < 2 || !/^[\p{L}\p{M} .’'‐‑-]+$/u.test(name)
    || name.split(" ").filter(part => /\p{L}/u.test(part)).length < 2) return null;
  if (email.length > 254 || !/^[^\s@\p{C}]+@[^\s@\p{C}.]+(?:\.[^\s@\p{C}.]+)+$/u.test(email)) return null;
  return { name, email };
}

// The ingress at Vercel sets this header. Never use a form field or a public proxy chain.
export function streamAddress(request: Request) {
  const address = request.headers.get("x-vercel-forwarded-for")?.split(",")[0].trim()
    || request.headers.get("x-real-ip")?.trim() || "";
  if (!address && process.env.NODE_ENV !== "production") return "127.0.0.1";
  if (!isIP(address) || address.includes("%")) return null;
  return address.replace(/^::ffff:(?=\d+\.)/i, "");
}

// A player URL can never be used to post in chat, refresh an admission, or moderate.
export function signPass(id: string, purpose: string, secret: string) {
  const signature = createHmac("sha256", secret).update("om-room:v1\0" + purpose + "\0" + id).digest("base64url");
  return id + "." + signature;
}

export function readPass(pass: unknown, purpose: string, secret: string) {
  if (typeof pass !== "string" || !/^(?:[0-9a-f-]{36}|host)\.[\w-]{43}$/.test(pass)) return null;
  const id = pass.split(".")[0];
  if (!attendeeId.test(id) && !(id === "host" && purpose.startsWith("video:"))) return null;
  const expected = signPass(id, purpose, secret);
  return timingSafeEqual(Buffer.from(expected), Buffer.from(pass)) ? id : null;
}
