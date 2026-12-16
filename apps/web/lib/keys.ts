import type { KeyProviderId } from "@alice/core/manual";
import { env, INSECURE_DEFAULT_SECRETS } from "@/lib/env";

export type PublicKeySummary = {
  set: boolean;
  last4: string | null;
  lastTestedAt: Date | null;
};

export type PublicKeysMap = {
  groq: PublicKeySummary;
  assemblyai: PublicKeySummary;
  gemini: PublicKeySummary;
  openrouter: PublicKeySummary;
};

export function getEncryptionSecret(): string {
  const cfg = env();
  if (cfg.NODE_ENV === "production") {
    const secret = cfg.ENCRYPTION_KEY?.trim() || cfg.APP_SECRET?.trim() || "";
    if (!secret || secret === cfg.SESSION_SECRET.trim() || INSECURE_DEFAULT_SECRETS.has(secret)) {
      throw new Error("ENCRYPTION_KEY or APP_SECRET must be explicitly configured and distinct from SESSION_SECRET.");
    }
    return secret;
  }
  return cfg.ENCRYPTION_KEY ?? cfg.APP_SECRET ?? cfg.SESSION_SECRET;
}

export function resolveProviderOrThrow(raw: string): KeyProviderId {
  const provider = raw.trim().toUpperCase();
  if (["GROQ", "ASSEMBLYAI", "GEMINI", "OPENROUTER"].includes(provider)) {
    return provider as KeyProviderId;
  }
  throw new Error(`Unsupported provider: ${raw}`);
}

export function providerErrorCode(_provider: KeyProviderId) {
  return "BYOK_INVALID" as const;
}

/** Legacy compatibility: saved BYOK keys are no longer read from or written to PostgreSQL. */
export async function listPublicKeysForUser(_userId: string): Promise<PublicKeysMap> {
  const empty = { set: false, last4: null, lastTestedAt: null };
  return { groq: empty, assemblyai: empty, gemini: empty, openrouter: empty };
}

export async function saveValidatedUserKey(_opts: {
  userId: string;
  provider: KeyProviderId;
  rawKey: string;
}): Promise<PublicKeySummary> {
  return { set: false, last4: null, lastTestedAt: null };
}

export type UserApiKeys = {
  groq?: string;
  assemblyai?: string;
  gemini?: string;
  openrouter?: string;
  openai?: string;
  openaiBaseUrl?: string;
};

export async function getDecryptedUserKeys(_userId: string): Promise<UserApiKeys> {
  return {};
}
