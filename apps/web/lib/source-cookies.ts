import fs from "node:fs/promises";
import path from "node:path";
import { ApiError } from "@alice/core/errors";
import { resolveSafeStoragePath } from "@/lib/storage";

const SAFE_USER_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
export const MAX_COOKIE_TEXT_BYTES = 64 * 1024;

function getCookieRelPath(userId: string): string {
  if (!SAFE_USER_ID_RE.test(userId)) {
    throw new ApiError("AUTH_REQUIRED", "Invalid user context.");
  }
  return path.posix.join("sources", userId, "cookies.txt");
}

export async function saveUserSourceCookies(
  userId: string,
  rawCookies: string,
): Promise<{ hasCookies: boolean }> {
  const cleaned = rawCookies.replace(/\0/g, "").trim();
  if (!cleaned) {
    await clearUserSourceCookies(userId);
    return { hasCookies: false };
  }
  if (Buffer.byteLength(cleaned, "utf8") > MAX_COOKIE_TEXT_BYTES) {
    throw new ApiError("VALIDATION_FAILED", "Cookie data must be under 64 KB.");
  }
  const rel = getCookieRelPath(userId);
  const abs = resolveSafeStoragePath(rel);
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, cleaned, { encoding: "utf8", mode: 0o600 });
  return { hasCookies: true };
}

export async function readUserSourceCookies(userId: string): Promise<string | null> {
  if (!SAFE_USER_ID_RE.test(userId)) return null;
  const rel = getCookieRelPath(userId);
  const abs = resolveSafeStoragePath(rel);
  const raw = await fs.readFile(abs, "utf8").catch(() => null);
  return raw?.trim() ? raw.trim() : null;
}

export async function hasUserSourceCookies(userId: string): Promise<{
  hasCookies: boolean;
  updatedAt: string | null;
}> {
  if (!SAFE_USER_ID_RE.test(userId)) {
    return { hasCookies: false, updatedAt: null };
  }
  const rel = getCookieRelPath(userId);
  const abs = resolveSafeStoragePath(rel);
  const stat = await fs.stat(abs).catch(() => null);
  if (!stat?.isFile() || stat.size <= 0) {
    return { hasCookies: false, updatedAt: null };
  }
  return { hasCookies: true, updatedAt: stat.mtime.toISOString() };
}

export async function clearUserSourceCookies(userId: string): Promise<void> {
  if (!SAFE_USER_ID_RE.test(userId)) return;
  const rel = getCookieRelPath(userId);
  const abs = resolveSafeStoragePath(rel);
  await fs.rm(abs, { force: true }).catch(() => {});
}
