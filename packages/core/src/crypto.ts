import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

const PREFIX = "v1";

export function deriveAesKey(secretMaterial: string): Buffer {
  const safe = secretMaterial.trim() || "dev-only-encryption-key-change-me";
  return createHash("sha256").update(safe, "utf8").digest();
}

export function maskApiKeyLast4(rawKey: string): string {
  const trimmed = rawKey.trim();
  if (trimmed.length <= 4) return trimmed.padStart(4, "*");
  return trimmed.slice(-4);
}

/**
 * Encrypts a user BYOK API key using AES-256-GCM (plan §11.3).
 * Stored format: `v1:<iv_b64url>:<tag_b64url>:<ct_b64url>`.
 */
export function encryptApiKey(
  plainKey: string,
  encryptionSecret: string,
): { cipherText: string; last4: string } {
  const clean = plainKey.trim();
  if (!clean) {
    throw new Error("API key cannot be empty");
  }
  const key = deriveAesKey(encryptionSecret);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(clean, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    cipherText: `${PREFIX}:${iv.toString("base64url")}:${tag.toString("base64url")}:${encrypted.toString("base64url")}`,
    last4: maskApiKeyLast4(clean),
  };
}

/** Decrypts an AES-256-GCM encrypted user BYOK API key. */
export function decryptApiKey(cipherText: string, encryptionSecret: string): string {
  const parts = cipherText.split(":");
  if (parts.length !== 4 || parts[0] !== PREFIX) {
    throw new Error("Unsupported encrypted key envelope");
  }
  const [, ivB64, tagB64, ctB64] = parts;
  if (!ivB64 || !tagB64 || !ctB64) {
    throw new Error("Malformed encrypted key payload");
  }
  const key = deriveAesKey(encryptionSecret);
  const iv = Buffer.from(ivB64, "base64url");
  const tag = Buffer.from(tagB64, "base64url");
  const ct = Buffer.from(ctB64, "base64url");
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8");
  return plain;
}

/**
 * Derives a domain-separated 256-bit AES key from SESSION_SECRET for persistent
 * per-user media cookie storage (`UserMediaCookie.encryptedValue`).
 */
export function deriveMediaCookieKey(sessionSecret: string): Buffer {
  const safe = sessionSecret.trim() || "dev-only-session-secret-change-me";
  return createHash("sha256")
    .update(`alice-media-cookie-v1:${safe}`, "utf8")
    .digest();
}

/**
 * Encrypts raw session cookie text with AES-256-GCM using a key derived from SESSION_SECRET.
 * Format: `v1:<iv_b64url>:<tag_b64url>:<ct_b64url>`.
 */
export function encryptCookieSecret(plainText: string, sessionSecret: string): string {
  const clean = plainText.trim();
  if (!clean) {
    throw new Error("Cookie payload cannot be empty");
  }
  const key = deriveMediaCookieKey(sessionSecret);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(clean, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${PREFIX}:${iv.toString("base64url")}:${tag.toString("base64url")}:${encrypted.toString("base64url")}`;
}

/** Decrypts a `UserMediaCookie.encryptedValue` payload using SESSION_SECRET. */
export function decryptCookieSecret(cipherText: string, sessionSecret: string): string {
  const parts = cipherText.split(":");
  if (parts.length !== 4 || parts[0] !== PREFIX) {
    throw new Error("Unsupported encrypted cookie envelope");
  }
  const [, ivB64, tagB64, ctB64] = parts;
  if (!ivB64 || !tagB64 || !ctB64) {
    throw new Error("Malformed encrypted cookie payload");
  }
  const key = deriveMediaCookieKey(sessionSecret);
  const iv = Buffer.from(ivB64, "base64url");
  const tag = Buffer.from(tagB64, "base64url");
  const ct = Buffer.from(ctB64, "base64url");
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8");
}
