/**
 * Session cookie contract (plan §15.2 / N2).
 * The actual session lookup lands in M1 — this file defines the names and
 * cookie options so nothing drifts.
 */
export const SESSION_COOKIE = "alice_session";
export const CSRF_COOKIE = "alice_csrf";
export const CSRF_HEADER = "X-CSRF-Token";
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30; // 30 days

export function isSecureRequest(
  request?: { headers: Headers; url?: string },
): boolean {
  if (!request) return process.env.NODE_ENV === "production";
  const forwardedProto = request.headers
    .get("x-forwarded-proto")
    ?.split(",")[0]
    ?.trim()
    .toLowerCase();
  if (forwardedProto) return forwardedProto === "https";
  if (request.url) {
    try {
      const proto = new URL(request.url).protocol;
      if (proto === "https:") return true;
      if (proto === "http:") return false;
    } catch {
      // ignore invalid URL
    }
  }
  return process.env.NODE_ENV === "production";
}

export function sessionCookieOptions(isSecure: boolean) {
  return {
    httpOnly: true,
    secure: isSecure,
    sameSite: "lax" as const,
    path: "/",
    maxAge: SESSION_TTL_SECONDS,
  };
}

export function csrfCookieOptions(isSecure: boolean) {
  return {
    httpOnly: false, // must be readable so the client can echo it back
    secure: isSecure,
    sameSite: "lax" as const,
    path: "/",
    maxAge: SESSION_TTL_SECONDS,
  };
}

/** 32 random bytes, hex — used for both session ids and CSRF tokens. */
export function randomToken(bytes = 32): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Per-request base64 CSP nonce compatible with Next.js 15 script-src matching. */
export function randomNonce(bytes = 16): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  let bin = "";
  for (const b of buf) bin += String.fromCharCode(b);
  return btoa(bin);
}
