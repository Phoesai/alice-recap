import { timingSafeEqual } from "node:crypto";
import { type NextRequest } from "next/server";
import { ApiError } from "@alice/core/errors";
import { CSRF_COOKIE, CSRF_HEADER } from "@/lib/session";

function readCookieFromHeader(cookieHeader: string | null, name: string): string | undefined {
  if (!cookieHeader) return undefined;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return undefined;
}

/**
 * Double-submit CSRF check (plan §15.2).
 * Mutating requests must send X-CSRF-Token matching the alice_csrf cookie.
 */
export function verifyCsrf(request: NextRequest | Request): void {
  const cookieVal =
    "cookies" in request && typeof request.cookies?.get === "function"
      ? request.cookies.get(CSRF_COOKIE)?.value
      : readCookieFromHeader(request.headers.get("cookie"), CSRF_COOKIE);

  const headerVal = request.headers.get(CSRF_HEADER) ?? request.headers.get(CSRF_HEADER.toLowerCase());

  if (!cookieVal || !headerVal || cookieVal.length < 16 || headerVal.length < 16) {
    throw new ApiError("AUTH_INVALID", "Invalid or missing CSRF token.");
  }

  const a = Buffer.from(cookieVal, "utf8");
  const b = Buffer.from(headerVal, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    throw new ApiError("AUTH_INVALID", "Invalid or missing CSRF token.");
  }
}
