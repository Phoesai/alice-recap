import fs from "node:fs/promises";
import path from "node:path";
import { decryptCookieSecret, encryptCookieSecret } from "@alice/core/crypto";
import { ApiError } from "@alice/core/errors";
import {
  detectCookiePlatformForUrl,
  MEDIA_COOKIE_PLATFORMS,
  normalizeCookiePayloadForPlatform,
  SPECIFIC_COOKIE_PLATFORMS,
  splitCookiesByPlatform,
  type MediaCookiePlatform,
  type SpecificCookiePlatform,
} from "@alice/core/upload";
import { prisma } from "@alice/db";
import { getEnvCookiesSummary } from "@alice/pipeline";
import { env } from "@/lib/env";
import { resolveSafeStoragePath } from "@/lib/storage";

const SAFE_USER_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
export const MAX_COOKIE_TEXT_BYTES = 64 * 1024;

export type PlatformCookieFlags = Record<SpecificCookiePlatform, boolean>;

export type CookieStatusSummary = {
  hasCookies: boolean;
  updatedAt: string | null;
  savedPlatforms: PlatformCookieFlags;
  envConfigured: PlatformCookieFlags;
};

function emptyPlatformFlags(): PlatformCookieFlags {
  return {
    youtube: false,
    tiktok: false,
    bilibili: false,
    rednote: false,
  };
}

function getEphemeralCookieRelPath(
  userId: string,
  platform?: MediaCookiePlatform,
): string {
  if (!SAFE_USER_ID_RE.test(userId)) {
    throw new ApiError("AUTH_REQUIRED", "Invalid user context.");
  }
  const fileName = platform ? `cookies-${platform}.txt` : "cookies.txt";
  return path.posix.join("sources", userId, fileName);
}

async function readEphemeralFile(rel: string): Promise<string | null> {
  const abs = resolveSafeStoragePath(rel);
  const raw = await fs.readFile(abs, "utf8").catch(() => null);
  return raw?.trim() ? raw.trim() : null;
}

export async function saveUserSourceCookies(
  userId: string,
  rawCookies: string,
  opts?: {
    platform?: "auto" | MediaCookiePlatform;
    persist?: boolean;
  },
): Promise<
  CookieStatusSummary & {
    platform: MediaCookiePlatform;
    persisted: boolean;
  }
> {
  if (!SAFE_USER_ID_RE.test(userId)) {
    throw new ApiError("AUTH_REQUIRED", "Invalid user context.");
  }

  const cleaned = rawCookies.replace(/\0/g, "").trim();
  if (!cleaned) {
    const clearTarget =
      opts?.platform && opts.platform !== "auto" ? opts.platform : "all";
    await clearUserSourceCookies(userId, clearTarget);
    const status = await hasUserSourceCookies(userId);
    return {
      ...status,
      platform: clearTarget === "all" ? "general" : clearTarget,
      persisted: opts?.persist !== false,
    };
  }

  if (Buffer.byteLength(cleaned, "utf8") > MAX_COOKIE_TEXT_BYTES) {
    throw new ApiError("VALIDATION_FAILED", "Cookie data must be under 64 KB.");
  }

  const persist = opts?.persist !== false;
  const requestedPlatform = opts?.platform ?? "auto";

  const entries: Array<[MediaCookiePlatform, string]> = [];
  if (requestedPlatform !== "auto") {
    const normalized = normalizeCookiePayloadForPlatform(cleaned, requestedPlatform);
    if (!normalized) {
      throw new ApiError(
        "VALIDATION_FAILED",
        "No valid Cookie header or Netscape cookies.txt rows found.",
      );
    }
    entries.push([requestedPlatform, normalized]);
  } else {
    const split = splitCookiesByPlatform(cleaned);
    for (const p of MEDIA_COOKIE_PLATFORMS) {
      const val = split[p];
      if (val) entries.push([p, val]);
    }
    if (entries.length === 0) {
      throw new ApiError(
        "VALIDATION_FAILED",
        "No valid Cookie header or Netscape cookies.txt rows found.",
      );
    }
  }

  if (persist) {
    const sessionSecret = env().SESSION_SECRET;
    for (const [platform, normalized] of entries) {
      const encryptedValue = encryptCookieSecret(normalized, sessionSecret);
      await prisma.userMediaCookie.upsert({
        where: {
          userId_platform: { userId, platform },
        },
        create: {
          userId,
          platform,
          encryptedValue,
        },
        update: {
          encryptedValue,
        },
      });
      // Remove any temporary session override for this platform so DB stays canonical
      await fs
        .rm(resolveSafeStoragePath(getEphemeralCookieRelPath(userId, platform)), {
          force: true,
        })
        .catch(() => {});
    }
    await fs
      .rm(resolveSafeStoragePath(getEphemeralCookieRelPath(userId)), { force: true })
      .catch(() => {});
  } else {
    for (const [platform, normalized] of entries) {
      const rel = getEphemeralCookieRelPath(userId, platform);
      const abs = resolveSafeStoragePath(rel);
      await fs.mkdir(path.dirname(abs), { recursive: true });
      await fs.writeFile(abs, normalized, { encoding: "utf8", mode: 0o600 });
    }
  }

  const primaryPlatform = entries[0]?.[0] ?? "general";
  const status = await hasUserSourceCookies(userId);
  return {
    ...status,
    platform: primaryPlatform,
    persisted: persist,
  };
}

export async function readUserSourceCookies(
  userId: string,
  targetUrlOrPlatform?: string,
): Promise<string | null> {
  if (!SAFE_USER_ID_RE.test(userId)) return null;

  const targetPlatform: MediaCookiePlatform = targetUrlOrPlatform
    ? (MEDIA_COOKIE_PLATFORMS as readonly string[]).includes(targetUrlOrPlatform)
      ? (targetUrlOrPlatform as MediaCookiePlatform)
      : detectCookiePlatformForUrl(targetUrlOrPlatform)
    : "general";

  // 1. Temporary session-only override (when user saved with checkbox unchecked)
  if (targetPlatform !== "general") {
    const tmpPlatform = await readEphemeralFile(
      getEphemeralCookieRelPath(userId, targetPlatform),
    );
    if (tmpPlatform) return tmpPlatform;
  }
  const tmpGeneral = await readEphemeralFile(
    getEphemeralCookieRelPath(userId, "general"),
  );
  if (tmpGeneral) return tmpGeneral;
  const tmpLegacy = await readEphemeralFile(getEphemeralCookieRelPath(userId));
  if (tmpLegacy) return tmpLegacy;

  // 2. Persistent AES-256-GCM encrypted cookie from DB
  const rows = await prisma.userMediaCookie
    .findMany({ where: { userId } })
    .catch(() => []);
  if (rows.length === 0) return null;

  const exact =
    targetPlatform !== "general"
      ? rows.find((r) => r.platform === targetPlatform)
      : undefined;
  const fallbackGeneral = rows.find((r) => r.platform === "general");
  const picked =
    exact ??
    fallbackGeneral ??
    (!targetUrlOrPlatform
      ? [...rows].sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())[0]
      : undefined);

  if (!picked) return null;

  try {
    return decryptCookieSecret(picked.encryptedValue, env().SESSION_SECRET);
  } catch {
    return null;
  }
}

export async function hasUserSourceCookies(
  userId: string,
): Promise<CookieStatusSummary> {
  const envConfigured = getEnvCookiesSummary(process.env);
  if (!SAFE_USER_ID_RE.test(userId)) {
    return {
      hasCookies: false,
      updatedAt: null,
      savedPlatforms: emptyPlatformFlags(),
      envConfigured,
    };
  }

  const savedPlatforms = emptyPlatformFlags();
  let hasGeneral = false;
  let latestMs = 0;

  const dbRows = await prisma.userMediaCookie
    .findMany({
      where: { userId },
    })
    .catch(() => []);

  for (const row of dbRows) {
    if ((SPECIFIC_COOKIE_PLATFORMS as readonly string[]).includes(row.platform)) {
      savedPlatforms[row.platform as SpecificCookiePlatform] = true;
    } else if (row.platform === "general") {
      hasGeneral = true;
    }
    const ts = row.updatedAt.getTime();
    if (ts > latestMs) latestMs = ts;
  }

  // Also include non-empty temporary session files
  for (const platform of MEDIA_COOKIE_PLATFORMS) {
    const abs = resolveSafeStoragePath(getEphemeralCookieRelPath(userId, platform));
    const st = await fs.stat(abs).catch(() => null);
    if (st?.isFile() && st.size > 0) {
      if ((SPECIFIC_COOKIE_PLATFORMS as readonly string[]).includes(platform)) {
        savedPlatforms[platform as SpecificCookiePlatform] = true;
      } else {
        hasGeneral = true;
      }
      if (st.mtimeMs > latestMs) latestMs = st.mtimeMs;
    }
  }
  const legacyAbs = resolveSafeStoragePath(getEphemeralCookieRelPath(userId));
  const legacySt = await fs.stat(legacyAbs).catch(() => null);
  if (legacySt?.isFile() && legacySt.size > 0) {
    hasGeneral = true;
    if (legacySt.mtimeMs > latestMs) latestMs = legacySt.mtimeMs;
  }

  const hasCookies =
    hasGeneral || Object.values(savedPlatforms).some(Boolean);

  return {
    hasCookies,
    updatedAt: latestMs > 0 ? new Date(latestMs).toISOString() : null,
    savedPlatforms,
    envConfigured,
  };
}

export async function clearUserSourceCookies(
  userId: string,
  platform: "all" | MediaCookiePlatform = "all",
): Promise<void> {
  if (!SAFE_USER_ID_RE.test(userId)) return;

  if (platform === "all") {
    await prisma.userMediaCookie.deleteMany({ where: { userId } }).catch(() => {});
    await Promise.all([
      fs
        .rm(resolveSafeStoragePath(getEphemeralCookieRelPath(userId)), {
          force: true,
        })
        .catch(() => {}),
      ...MEDIA_COOKIE_PLATFORMS.map((p) =>
        fs
          .rm(resolveSafeStoragePath(getEphemeralCookieRelPath(userId, p)), {
            force: true,
          })
          .catch(() => {}),
      ),
    ]);
    return;
  }

  await prisma.userMediaCookie
    .deleteMany({ where: { userId, platform } })
    .catch(() => {});
  await fs
    .rm(resolveSafeStoragePath(getEphemeralCookieRelPath(userId, platform)), {
      force: true,
    })
    .catch(() => {});
}
