/**
 * ALICE Recap — security headers (plan §15.1 / N8).
 * ONE source of truth: middleware applies it, tests assert it.
 */
export function buildContentSecurityPolicy(opts?: {
  nonce?: string;
  isDev?: boolean;
}): string {
  const scriptSources = ["'self'"];
  if (opts?.nonce) {
    scriptSources.push(`'nonce-${opts.nonce}'`);
  }
  scriptSources.push("'wasm-unsafe-eval'");
  if (opts?.isDev) {
    scriptSources.push("'unsafe-eval'");
  }

  return [
    "default-src 'self'",
    `script-src ${scriptSources.join(" ")}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob: data:",
    "connect-src 'self' blob: data:",
    "font-src 'self' data:",
    "worker-src 'self' blob:",
    "frame-ancestors 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join("; ");
}

export const CONTENT_SECURITY_POLICY = buildContentSecurityPolicy();

export const BASE_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "Content-Security-Policy": CONTENT_SECURITY_POLICY,
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
};

/**
 * `/studio` needs COEP=credentialless so ffmpeg.wasm can use its worker,
 * while every other route stays strict (Google OAuth popups unaffected).
 */
export function headersForPath(
  pathname: string,
  opts?: { nonce?: string; isDev?: boolean },
): Record<string, string> {
  const headers: Record<string, string> = {
    ...BASE_SECURITY_HEADERS,
    "Content-Security-Policy": buildContentSecurityPolicy(opts),
  };
  if (pathname.startsWith("/studio")) {
    headers["Cross-Origin-Embedder-Policy"] = "credentialless";
    headers["Cross-Origin-Resource-Policy"] = "same-origin";
  }
  return headers;
}

export function usesCrossOriginIsolation(pathname: string): boolean {
  return pathname.startsWith("/studio");
}
