import path from "node:path";
import { decryptCookieSecret, encryptCookieSecret, maskApiKeyLast4 } from "@alice/core/crypto";
import { ApiError } from "@alice/core/errors";
import { isSafeExternalHttpUrl } from "@alice/core/upload";
import { resolvePlatformEnvCookies } from "@alice/pipeline";
import { env } from "@/lib/env";
import {
  clearUserSourceCookies,
  hasUserSourceCookies,
  MAX_COOKIE_TEXT_BYTES,
  readUserSourceCookies,
  saveUserSourceCookies,
} from "@/lib/source-cookies";
import { storage } from "@/lib/storage";

const SAFE_USER_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

type StoredStreamResolverRecord = {
  streamResolverUrl?: string | null;
  relaySecretCipher?: string | null;
  relaySecretLast4?: string | null;
  updatedAt?: string;
};

export type EffectiveStreamResolverConfig = {
  streamResolverUrl: string | null;
  relaySecret: string | null;
  youtubeCookies: string | null;
  source: {
    resolverUrl: "user" | "env" | "none";
    relaySecret: "user" | "env" | "none";
    youtubeCookies: "user" | "env" | "none";
  };
};

export type PublicStreamResolverSummary = {
  streamResolverUrl: string;
  envResolverUrlConfigured: boolean;
  relaySecretSet: boolean;
  relaySecretLast4: string | null;
  envRelaySecretConfigured: boolean;
  youtubeCookiesSet: boolean;
  envYoutubeCookiesConfigured: boolean;
  updatedAt: string | null;
};

function getConfigRelPath(userId: string): string {
  if (!SAFE_USER_ID_RE.test(userId)) {
    throw new ApiError("AUTH_REQUIRED", "Invalid user context.");
  }
  return path.posix.join("sources", userId, "stream-resolver.json");
}

export function isValidCustomStreamResolverUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  if (host === "localhost" || host === "127.0.0.1") {
    return process.env.NODE_ENV !== "production";
  }
  return isSafeExternalHttpUrl(trimmed);
}

function resolveEnvResolverUrl(rawEnv: Record<string, string | undefined> = process.env): string | null {
  const candidates = [rawEnv.STREAM_RESOLVER_URL, rawEnv.COBALT_API_URL];
  for (const raw of candidates) {
    const trimmed = raw?.trim();
    if (trimmed && isValidCustomStreamResolverUrl(trimmed)) {
      return trimmed.replace(/\/+$/, "");
    }
  }
  return null;
}

function resolveEnvRelaySecret(rawEnv: Record<string, string | undefined> = process.env): string | null {
  const candidates = [rawEnv.STREAM_RELAY_SECRET, rawEnv.RELAY_SECRET];
  for (const raw of candidates) {
    const trimmed = raw?.trim();
    if (trimmed) return trimmed;
  }
  return null;
}

function resolveEnvYoutubeCookies(rawEnv: Record<string, string | undefined> = process.env): string | null {
  const direct = rawEnv.YOUTUBE_COOKIES?.trim();
  if (direct) return direct;
  const resolved = resolvePlatformEnvCookies("https://www.youtube.com/watch?v=dQw4w9WgXcQ", rawEnv);
  return resolved.cookiesText?.trim() || null;
}

async function readStoredRecord(userId: string): Promise<StoredStreamResolverRecord | null> {
  if (!SAFE_USER_ID_RE.test(userId)) return null;
  const rel = getConfigRelPath(userId);
  const raw = await storage
    .readFile(rel)
    .then((b) => b.toString("utf8"))
    .catch(() => null);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as StoredStreamResolverRecord;
  } catch {
    return null;
  }
}

export async function getStreamResolverSummary(
  userId: string,
  rawEnv: Record<string, string | undefined> = process.env,
): Promise<PublicStreamResolverSummary> {
  const [stored, cookieStatus] = await Promise.all([
    readStoredRecord(userId),
    hasUserSourceCookies(userId).catch(() => null),
  ]);

  const envUrl = resolveEnvResolverUrl(rawEnv);
  const envSecret = resolveEnvRelaySecret(rawEnv);
  const envYtCookies = resolveEnvYoutubeCookies(rawEnv);

  const userUrl = stored?.streamResolverUrl?.trim() ?? "";
  const userSecretSet = Boolean(stored?.relaySecretCipher);

  return {
    streamResolverUrl: userUrl,
    envResolverUrlConfigured: Boolean(envUrl),
    relaySecretSet: userSecretSet,
    relaySecretLast4: userSecretSet ? (stored?.relaySecretLast4 ?? "****") : null,
    envRelaySecretConfigured: Boolean(envSecret),
    youtubeCookiesSet: Boolean(cookieStatus?.savedPlatforms?.youtube),
    envYoutubeCookiesConfigured: Boolean(envYtCookies || cookieStatus?.envConfigured?.youtube),
    updatedAt: stored?.updatedAt ?? cookieStatus?.updatedAt ?? null,
  };
}

export async function saveStreamResolverSettings(
  userId: string,
  input: {
    streamResolverUrl?: string | null;
    relaySecret?: string | null;
    clearRelaySecret?: boolean;
    youtubeCookies?: string | null;
    clearYoutubeCookies?: boolean;
  },
): Promise<PublicStreamResolverSummary> {
  if (!SAFE_USER_ID_RE.test(userId)) {
    throw new ApiError("AUTH_REQUIRED", "Invalid user context.");
  }

  const existing = (await readStoredRecord(userId)) ?? {};
  let nextUrl = existing.streamResolverUrl ?? null;

  if (input.streamResolverUrl !== undefined) {
    const cleanedUrl = (input.streamResolverUrl ?? "").trim();
    if (!cleanedUrl) {
      nextUrl = null;
    } else {
      if (!isValidCustomStreamResolverUrl(cleanedUrl)) {
        throw new ApiError(
          "VALIDATION_FAILED",
          "Enter a valid public https:// Stream Resolver or Cloudflare Worker URL.",
        );
      }
      nextUrl = cleanedUrl.replace(/\/+$/, "");
    }
  }

  let nextSecretCipher = existing.relaySecretCipher ?? null;
  let nextSecretLast4 = existing.relaySecretLast4 ?? null;

  if (input.clearRelaySecret) {
    nextSecretCipher = null;
    nextSecretLast4 = null;
  } else if (typeof input.relaySecret === "string" && input.relaySecret.trim()) {
    const secretClean = input.relaySecret.trim();
    if (secretClean.length > 512) {
      throw new ApiError("VALIDATION_FAILED", "Relay secret must be 512 characters or fewer.");
    }
    const sessionSecret = env().SESSION_SECRET;
    nextSecretCipher = encryptCookieSecret(secretClean, sessionSecret);
    nextSecretLast4 = maskApiKeyLast4(secretClean);
  }

  if (input.clearYoutubeCookies) {
    await clearUserSourceCookies(userId, "youtube");
  } else if (typeof input.youtubeCookies === "string" && input.youtubeCookies.trim()) {
    const rawCookies = input.youtubeCookies.trim();
    if (Buffer.byteLength(rawCookies, "utf8") > MAX_COOKIE_TEXT_BYTES) {
      throw new ApiError("VALIDATION_FAILED", "YouTube cookies must be under 64 KB.");
    }
    await saveUserSourceCookies(userId, rawCookies, {
      platform: "youtube",
      persist: true,
    }).catch(async (err) => {
      // Fall back to ephemeral local storage in Local Solo / offline-DB environments
      if (err instanceof ApiError) throw err;
      await saveUserSourceCookies(userId, rawCookies, {
        platform: "youtube",
        persist: false,
      });
    });
  }

  const updatedAt = new Date().toISOString();
  const nextRecord: StoredStreamResolverRecord = {
    streamResolverUrl: nextUrl,
    relaySecretCipher: nextSecretCipher,
    relaySecretLast4: nextSecretLast4,
    updatedAt,
  };

  const rel = getConfigRelPath(userId);
  if (!nextUrl && !nextSecretCipher) {
    await storage.remove(rel).catch(() => {});
  } else {
    await storage.writeFile(rel, JSON.stringify(nextRecord), {
      contentType: "application/json; charset=utf-8",
    });
  }

  return getStreamResolverSummary(userId);
}

export async function resolveEffectiveStreamResolverConfig(
  userId: string,
  opts?: {
    inlineCookies?: string | null;
    dbCookies?: string | null;
    rawEnv?: Record<string, string | undefined>;
  },
): Promise<EffectiveStreamResolverConfig> {
  const rawEnv = opts?.rawEnv ?? process.env;
  const stored = SAFE_USER_ID_RE.test(userId) ? await readStoredRecord(userId) : null;

  const userUrl =
    stored?.streamResolverUrl && isValidCustomStreamResolverUrl(stored.streamResolverUrl)
      ? stored.streamResolverUrl.trim().replace(/\/+$/, "")
      : null;
  const envUrl = resolveEnvResolverUrl(rawEnv);

  let userSecret: string | null = null;
  if (stored?.relaySecretCipher) {
    try {
      userSecret = decryptCookieSecret(stored.relaySecretCipher, env().SESSION_SECRET);
    } catch {
      userSecret = null;
    }
  }
  const envSecret = resolveEnvRelaySecret(rawEnv);

  const inlineOrDbCookies =
    opts?.inlineCookies?.trim() ||
    opts?.dbCookies?.trim() ||
    (SAFE_USER_ID_RE.test(userId)
      ? await readUserSourceCookies(userId, "youtube").catch(() => null)
      : null);
  const envYtCookies = resolveEnvYoutubeCookies(rawEnv);

  return {
    streamResolverUrl: userUrl ?? envUrl ?? null,
    relaySecret: userSecret ?? envSecret ?? null,
    youtubeCookies: inlineOrDbCookies ?? envYtCookies ?? null,
    source: {
      resolverUrl: userUrl ? "user" : envUrl ? "env" : "none",
      relaySecret: userSecret ? "user" : envSecret ? "env" : "none",
      youtubeCookies: inlineOrDbCookies ? "user" : envYtCookies ? "env" : "none",
    },
  };
}
