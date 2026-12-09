import { prisma } from "@alice/db";
import { decryptApiKey, encryptApiKey } from "@alice/core/crypto";
import { ApiError } from "@alice/core/errors";
import {
  KEY_PROVIDERS,
  normaliseKeyProvider,
  type KeyProviderId,
} from "@alice/core/manual";
import { validateProviderApiKey } from "@alice/ai";
import { isPrismaConnectivityError } from "@/lib/auth";
import { env, INSECURE_DEFAULT_SECRETS, isLocalSoloModeEnabled } from "@/lib/env";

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
    const encKey = cfg.ENCRYPTION_KEY?.trim() || cfg.APP_SECRET?.trim() || "";
    if (
      !encKey ||
      encKey === cfg.SESSION_SECRET.trim() ||
      INSECURE_DEFAULT_SECRETS.has(encKey)
    ) {
      throw new Error(
        "Fatal configuration error (NODE_ENV=production): ENCRYPTION_KEY or APP_SECRET must be explicitly configured and must not match SESSION_SECRET or a hardcoded default.",
      );
    }
    return encKey;
  }
  return cfg.ENCRYPTION_KEY ?? cfg.APP_SECRET ?? cfg.SESSION_SECRET;
}

export function resolveProviderOrThrow(raw: string): KeyProviderId {
  const provider = normaliseKeyProvider(raw);
  if (!provider) {
    throw new ApiError("VALIDATION_FAILED", `Unsupported provider: ${raw}`);
  }
  return provider;
}

export function providerErrorCode(provider: KeyProviderId) {
  switch (provider) {
    case "GROQ":
      return "KEY_INVALID_GROQ" as const;
    case "ASSEMBLYAI":
      return "KEY_INVALID_ASSEMBLYAI" as const;
    case "GEMINI":
      return "GEMINI_KEY_NEEDED" as const;
    case "OPENROUTER":
      return "VALIDATION_FAILED" as const;
  }
}

export async function listPublicKeysForUser(userId: string): Promise<PublicKeysMap> {
  const rows = await prisma.userKey.findMany({ where: { userId } });
  const byProvider = new Map(rows.map((r) => [r.provider, r]));

  const summaryFor = (p: KeyProviderId): PublicKeySummary => {
    const r = byProvider.get(p);
    return r
      ? { set: true, last4: r.last4, lastTestedAt: r.lastTestedAt }
      : { set: false, last4: null, lastTestedAt: null };
  };

  return {
    groq: summaryFor("GROQ"),
    assemblyai: summaryFor("ASSEMBLYAI"),
    gemini: summaryFor("GEMINI"),
    openrouter: summaryFor("OPENROUTER"),
  };
}

export async function saveValidatedUserKey(opts: {
  userId: string;
  provider: KeyProviderId;
  rawKey: string;
}): Promise<PublicKeySummary> {
  const check = await validateProviderApiKey({
    provider: opts.provider,
    apiKey: opts.rawKey,
    aiMock: env().AI_MOCK,
  });

  if (!check.ok) {
    throw new ApiError(
      providerErrorCode(opts.provider),
      check.message ?? "Provider rejected your API key.",
    );
  }

  const { cipherText, last4 } = encryptApiKey(opts.rawKey, getEncryptionSecret());
  const now = new Date();
  const row = await prisma.userKey.upsert({
    where: {
      userId_provider: {
        userId: opts.userId,
        provider: opts.provider,
      },
    },
    create: {
      userId: opts.userId,
      provider: opts.provider,
      cipherText,
      last4,
      lastTestedAt: now,
    },
    update: {
      cipherText,
      last4,
      lastTestedAt: now,
    },
  });

  return { set: true, last4: row.last4, lastTestedAt: row.lastTestedAt };
}

export type UserApiKeys = {
  groq?: string;
  assemblyai?: string;
  gemini?: string;
  openrouter?: string;
  openai?: string;
  openaiBaseUrl?: string;
};

export async function getDecryptedUserKeys(userId: string): Promise<UserApiKeys> {
  let rows;
  try {
    rows = await prisma.userKey.findMany({ where: { userId } });
  } catch (err) {
    if (
      (isLocalSoloModeEnabled() || process.env.NODE_ENV !== "production") &&
      isPrismaConnectivityError(err)
    ) {
      return {};
    }
    throw err;
  }
  const secret = getEncryptionSecret();
  const out: { groq?: string; assemblyai?: string; gemini?: string; openrouter?: string } = {};
  for (const p of KEY_PROVIDERS) {
    const row = rows.find((r) => r.provider === p);
    if (!row) continue;
    try {
      const plain = decryptApiKey(row.cipherText, secret);
      if (p === "GROQ") out.groq = plain;
      if (p === "ASSEMBLYAI") out.assemblyai = plain;
      if (p === "GEMINI") out.gemini = plain;
      if (p === "OPENROUTER") out.openrouter = plain;
    } catch {
      // Ignore corrupted key entries
    }
  }
  return out;
}
