import { createHash } from "node:crypto";
import { NextResponse } from "next/server";

export function digest(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

export function respond(body: object, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
}

export async function smallJson(request: Request, maxBytes = 256): Promise<Record<string, unknown> | null> {
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json" ||
      Number(request.headers.get("content-length")) > maxBytes) return null;
  const reader = request.body?.getReader();
  if (!reader) return null;
  const pieces: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      length += chunk.value.byteLength;
      if (length > maxBytes) { await reader.cancel(); return null; }
      pieces.push(chunk.value);
    }
    const value = JSON.parse(Buffer.concat(pieces).toString("utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  } finally { reader.releaseLock(); }
}
