import { describe, expect, it } from "vitest";
import {
  BASE_SECURITY_HEADERS,
  CONTENT_SECURITY_POLICY,
  buildContentSecurityPolicy,
  headersForPath,
} from "../lib/security-headers.js";
import { __resetRateLimits, rateLimit, ruleIdForPath } from "../lib/rate-limit.js";
import { translate } from "../lib/i18n.js";

describe("security headers (plan §15.1 / N8)", () => {
  it("locks down the dangerous CSP directives", () => {
    expect(CONTENT_SECURITY_POLICY).toContain("default-src 'self'");
    expect(CONTENT_SECURITY_POLICY).toContain("frame-ancestors 'none'");
    expect(CONTENT_SECURITY_POLICY).toContain("object-src 'none'");
    expect(CONTENT_SECURITY_POLICY).toContain("base-uri 'self'");
    expect(CONTENT_SECURITY_POLICY).toContain("form-action 'self'");
    expect(CONTENT_SECURITY_POLICY).toContain("'wasm-unsafe-eval'");
  });

  it("never allows unsafe-eval or unsafe-inline scripts", () => {
    expect(CONTENT_SECURITY_POLICY).not.toContain("script-src 'self' 'unsafe-eval'");
    expect(CONTENT_SECURITY_POLICY).not.toMatch(/script-src[^;]*'unsafe-inline'/);
  });

  it("sets HSTS, nosniff and a referrer policy everywhere", () => {
    expect(BASE_SECURITY_HEADERS["Strict-Transport-Security"]).toContain("max-age=31536000");
    expect(BASE_SECURITY_HEADERS["X-Content-Type-Options"]).toBe("nosniff");
    expect(BASE_SECURITY_HEADERS["Referrer-Policy"]).toBe("strict-origin-when-cross-origin");
  });

  it("adds cross-origin isolation only on /studio", () => {
    const studio = headersForPath("/studio");
    const home = headersForPath("/");
    expect(studio["Cross-Origin-Embedder-Policy"]).toBe("credentialless");
    expect(home["Cross-Origin-Embedder-Policy"]).toBeUndefined();
    expect(home["Content-Security-Policy"]).toBe(CONTENT_SECURITY_POLICY);
  });

  it("embeds per-request CSP nonces without allowing unsafe-inline scripts", () => {
    const csp = buildContentSecurityPolicy({ nonce: "abc123==", isDev: false });
    expect(csp).toContain("'nonce-abc123=='");
    expect(csp).not.toContain("'unsafe-eval'");
    expect(csp).not.toMatch(/script-src[^;]*'unsafe-inline'/);
    expect(csp).toContain("https://*.r2.cloudflarestorage.com");
  });

  it("allows configured R2_ENDPOINT origin in CSP connect-src", () => {
    const prev = process.env.R2_ENDPOINT;
    process.env.R2_ENDPOINT = "https://custom-r2.example.com";
    try {
      const csp = buildContentSecurityPolicy({ isDev: false });
      expect(csp).toContain("connect-src 'self' blob: data: https://*.r2.cloudflarestorage.com https://custom-r2.example.com");
    } finally {
      if (prev === undefined) delete process.env.R2_ENDPOINT;
      else process.env.R2_ENDPOINT = prev;
    }
  });
});

describe("rate limiter", () => {
  it("allows up to the limit then blocks with Retry-After", () => {
    __resetRateLimits();
    for (let i = 0; i < 10; i += 1) {
      expect(rateLimit("auth", "1.2.3.4").ok).toBe(true);
    }
    const blocked = rateLimit("auth", "1.2.3.4");
    expect(blocked.ok).toBe(false);
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);
  });

  it("isolates identities", () => {
    __resetRateLimits();
    for (let i = 0; i < 10; i += 1) rateLimit("auth", "a");
    expect(rateLimit("auth", "b").ok).toBe(true);
  });

  it("routes requests to the right rule", () => {
    expect(ruleIdForPath("/api/auth/login", "POST")).toBe("auth");
    expect(ruleIdForPath("/api/jobs", "POST")).toBe("job_create");
    expect(ruleIdForPath("/api/jobs", "GET")).toBe("poll");
    expect(ruleIdForPath("/api/jobs/abc/events", "GET")).toBe("poll");
    expect(ruleIdForPath("/api/jobs/abc/source", "PUT")).toBe("upload_chunk");
    expect(ruleIdForPath("/api/plans", "GET")).toBe("default");
  });
});

describe("i18n", () => {
  it("translates known keys in Myanmar and English locales", () => {
    expect(translate("my", "app.name")).toBe("ALICE Recap");
    expect(translate("en", "upload.audioOnly")).toContain("audio only");
    expect(translate("my", "credit.balance")).toBe("လက်ကျန် Credit");
  });

  it("interpolates variables", () => {
    expect(translate("en", "errors.INSUFFICIENT_CREDITS", { need: 10, have: 5 })).toContain("10");
  });

  it("returns the key when missing instead of crashing", () => {
    expect(translate("en", "nope.not.here")).toBe("nope.not.here");
  });
});
