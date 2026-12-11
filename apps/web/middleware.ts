import { NextResponse, type NextRequest } from "next/server";
import { LOCALE_COOKIE, isLocale, localeFromAcceptLanguage } from "@alice/core/i18n";
import { headersForPath } from "@/lib/security-headers";
import { clientIpFromHeaders, rateLimitAsync, ruleIdForPath } from "@/lib/rate-limit";
import {
  CSRF_COOKIE,
  SESSION_COOKIE,
  csrfCookieOptions,
  isSecureRequest,
  randomNonce,
  randomToken,
} from "@/lib/session";

export const config = {
  // Everything except Next internals and static files.
  matcher: ["/((?!_next/static|_next/image|favicon.ico|icon-|apple-touch).*)"],
};

const PUBLIC_STATIC_PATHS = new Set([
  "/manifest.webmanifest",
  "/icon.svg",
  "/favicon.ico",
  "/apple-touch-icon.png",
  "/robots.txt",
  "/sitemap.xml",
]);

function isPublicStaticPath(pathname: string): boolean {
  return (
    PUBLIC_STATIC_PATHS.has(pathname) ||
    pathname === "/vendor" ||
    pathname.startsWith("/vendor/") ||
    pathname === "/_next" ||
    pathname.startsWith("/_next/")
  );
}

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (isPublicStaticPath(pathname)) {
    const response = NextResponse.next();
    const staticHeaders = headersForPath(pathname, { isDev: process.env.NODE_ENV === "development" });
    for (const [name, value] of Object.entries(staticHeaders)) response.headers.set(name, value);
    return response;
  }

  if (pathname === "/" && !request.cookies.get(SESSION_COOKIE)?.value) {
    const loginUrl = request.nextUrl.clone();
    loginUrl.pathname = "/login";
    return NextResponse.redirect(loginUrl);
  }

  const nonce = randomNonce(16);
  const isDev = process.env.NODE_ENV === "development";
  const securityHeaders = headersForPath(pathname, { nonce, isDev });

  // ── rate limiting (Upstash Redis REST when set, else in-process Map) ──
  if (pathname.startsWith("/api/")) {
    const identity = clientIpFromHeaders(request.headers);
    const result = await rateLimitAsync(ruleIdForPath(pathname, request.method), identity);

    if (!result.ok) {
      const limited = NextResponse.json(
        { error: "Too many requests. Please wait a moment.", code: "RATE_LIMITED" },
        { status: 429 },
      );
      limited.headers.set("Retry-After", String(result.retryAfterSeconds));
      for (const [name, value] of Object.entries(securityHeaders)) limited.headers.set(name, value);
      return limited;
    }
  }

  const existingCsrf = request.cookies.get(CSRF_COOKIE)?.value;
  const generatedCsrf = !existingCsrf || existingCsrf.length < 32 ? randomToken(32) : null;

  const requestHeaders = new Headers(request.headers);
  // Pass CSP + nonce on request headers so Next.js 15 App Router attaches nonce="..." to all hydration scripts.
  requestHeaders.set("x-nonce", nonce);
  const cspHeader = securityHeaders["Content-Security-Policy"];
  if (cspHeader) {
    requestHeaders.set("Content-Security-Policy", cspHeader);
  }
  if (generatedCsrf) {
    requestHeaders.set("x-alice-csrf", generatedCsrf);
  }

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  for (const [name, value] of Object.entries(securityHeaders)) response.headers.set(name, value);

  // ── locale cookie (plan §16.1) ──────────────────────────────────────
  const current = request.cookies.get(LOCALE_COOKIE)?.value;
  if (!isLocale(current)) {
    const locale = localeFromAcceptLanguage(request.headers.get("accept-language"));
    response.cookies.set(LOCALE_COOKIE, locale, {
      path: "/",
      maxAge: 60 * 60 * 24 * 365,
      sameSite: "lax",
    });
  }

  // ── ensure readable CSRF cookie is present for browser forms ────────
  if (generatedCsrf) {
    response.cookies.set(CSRF_COOKIE, generatedCsrf, csrfCookieOptions(isSecureRequest(request)));
  }

  return response;
}
