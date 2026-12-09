import { decryptApiKey, encryptApiKey } from "@alice/core/crypto";
import type { EphemeralUserKeys } from "./runner";
import { clearEphemeralJobKeys, registerEphemeralJobKeys } from "./runner";

export const BYOK_TRANSFER_TTL_MS = 60 * 60 * 1000;

type ByokEnvelopePayload = {
  expiresAt: number;
  keys: EphemeralUserKeys;
};

/** AES-GCM protected, short-lived envelope suitable for a private queue payload. */
export function encryptEphemeralKeysForQueue(
  keys: EphemeralUserKeys | null | undefined,
  secret: string,
  now = Date.now(),
): string | undefined {
  const cleaned = Object.fromEntries(
    Object.entries(keys ?? {}).filter(([, value]) => typeof value === "string" && value.trim()),
  ) as EphemeralUserKeys;
  if (!Object.keys(cleaned).length) return undefined;
  if (!secret.trim()) throw new Error("An encryption secret is required for BYOK queue handoff");
  const payload: ByokEnvelopePayload = {
    expiresAt: now + BYOK_TRANSFER_TTL_MS,
    keys: cleaned,
  };
  return encryptApiKey(JSON.stringify(payload), secret).cipherText;
}

/** Decrypts and registers keys only in this worker process; expired envelopes are rejected. */
export function hydrateEphemeralKeysFromQueue(
  jobId: string,
  envelope: string | undefined,
  secret: string,
  now = Date.now(),
): boolean {
  if (!envelope || !secret.trim()) return false;
  try {
    const payload = JSON.parse(decryptApiKey(envelope, secret)) as ByokEnvelopePayload;
    if (!payload || !Number.isFinite(payload.expiresAt) || payload.expiresAt <= now) return false;
    if (!payload.keys || typeof payload.keys !== "object" || Array.isArray(payload.keys)) return false;
    registerEphemeralJobKeys(jobId, payload.keys);
    return Boolean(Object.keys(payload.keys).length);
  } catch {
    return false;
  }
}

/** Ensures worker-local credentials are purged whether a stage succeeds or fails. */
export async function withQueueEphemeralKeys<T>(
  jobId: string,
  envelope: string | undefined,
  secret: string,
  run: () => Promise<T>,
): Promise<T> {
  try {
    if (envelope && !hydrateEphemeralKeysFromQueue(jobId, envelope, secret)) {
      throw new Error("Queued BYOK credentials are unavailable or expired");
    }
    return await run();
  } finally {
    clearEphemeralJobKeys(jobId);
  }
}
