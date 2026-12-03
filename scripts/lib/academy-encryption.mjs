import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

export const academyDigest = bytes => createHash("sha256").update(bytes).digest("hex");
export function academyKey(value) {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/i.test(value.trim())) throw new Error("A valid server-only academy release key is required.");
  return Buffer.from(value.trim(), "hex");
}
export function encryptAcademy(bytes, key, identity) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(Buffer.from(identity));
  const encrypted = Buffer.concat([cipher.update(bytes), cipher.final()]);
  return Buffer.concat([Buffer.from("OMA1"), nonce, cipher.getAuthTag(), encrypted]);
}
export function decryptAcademy(bytes, key, identity) {
  if (bytes.length < 32 || bytes.toString("ascii", 0, 4) !== "OMA1") throw new Error("Invalid academy release envelope.");
  const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(4, 16));
  decipher.setAAD(Buffer.from(identity));
  decipher.setAuthTag(bytes.subarray(16, 32));
  return Buffer.concat([decipher.update(bytes.subarray(32)), decipher.final()]);
}
export function academyAssetKey(moduleId, digest, extension) {
  if (!/^[a-z0-9][a-z0-9-]{0,79}$/.test(moduleId) || !/^[a-f0-9]{64}$/.test(digest) || !["mp4", "vtt"].includes(extension)) throw new Error("Invalid academy asset identity.");
  return `advanced-v1/${moduleId}/${digest}.${extension}`;
}
