import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { MockPrisma } from "../helpers/mock-db";

vi.mock("@alice/db", async () => {
  const { createMockPrisma } = await import("../helpers/mock-db");
  return { prisma: createMockPrisma() };
});

vi.mock("@alice/core/ai-gateway-server", () => ({
  fetchWithPublicDnsPinning: (input: RequestInfo | URL, init?: RequestInit) => fetch(input, init),
}));

import { prisma } from "@alice/db";
const mockPrisma = prisma as unknown as MockPrisma;

import { POST as registerPOST } from "@/app/api/auth/register/route";
import { POST as loginPOST } from "@/app/api/auth/login/route";
import { POST as logoutPOST } from "@/app/api/auth/logout/route";
import { GET as meGET } from "@/app/api/auth/me/route";
import { POST as changePasswordPOST } from "@/app/api/auth/password/change/route";
import { GET as googleStartGET } from "@/app/api/auth/google/start/route";
import { GET as googleCallbackGET } from "@/app/api/auth/google/callback/route";
import { middleware } from "@/middleware";
import { __resetRateLimits } from "@/lib/rate-limit";
import { CSRF_COOKIE, CSRF_HEADER, SESSION_COOKIE, sessionCookieOptions } from "@/lib/session";

const CSRF = "0123456789abcdef0123456789abcdef";

function makeJsonReq(
  path: string,
  body: unknown,
  opts: { session?: string; csrfCookie?: string; csrfHeader?: string; method?: string } = {},
) {
  const cookies: string[] = [];
  if (opts.csrfCookie) cookies.push(`${CSRF_COOKIE}=${opts.csrfCookie}`);
  if (opts.session) cookies.push(`${SESSION_COOKIE}=${opts.session}`);

  const headers = new Headers({ "Content-Type": "application/json" });
  if (cookies.length > 0) headers.set("Cookie", cookies.join("; "));
  if (opts.csrfHeader) headers.set(CSRF_HEADER, opts.csrfHeader);

  return new NextRequest(`http://localhost:3000${path}`, {
    method: opts.method ?? "POST",
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function cookieValueFromSetCookie(res: Response, name: string): string | undefined {
  const all = res.headers.getSetCookie?.() ?? [];
  for (const raw of all) {
    if (raw.startsWith(`${name}=`)) {
      return raw.slice(name.length + 1).split(";")[0];
    }
  }
  return undefined;
}

describe("M1 auth & session flows", () => {
  beforeEach(() => {
    mockPrisma.__reset();
    __resetRateLimits();
    delete process.env.GOOGLE_CLIENT_ID;
    delete process.env.GOOGLE_CLIENT_SECRET;
  });

  it("blocks mutating requests without valid double-submit CSRF token (403 AUTH_INVALID)", async () => {
    const noHeader = await registerPOST(
      makeJsonReq("/api/auth/register", { email: "a@test.com", password: "password123" }, { csrfCookie: CSRF }),
    );
    expect(noHeader.status).toBe(403);
    expect((await noHeader.json()).code).toBe("AUTH_INVALID");

    const mismatch = await loginPOST(
      makeJsonReq(
        "/api/auth/login",
        { email: "a@test.com", password: "password123" },
        { csrfCookie: CSRF, csrfHeader: "different-token-value-12345678" },
      ),
    );
    expect(mismatch.status).toBe(403);
    expect((await mismatch.json()).code).toBe("AUTH_INVALID");
  });

  it("registers a user, hashes password, sets httpOnly session cookie, and rejects duplicates", async () => {
    const weakRes = await registerPOST(
      makeJsonReq(
        "/api/auth/register",
        { email: "u1@example.com", password: "short" },
        { csrfCookie: CSRF, csrfHeader: CSRF },
      ),
    );
    expect(weakRes.status).toBe(400);
    expect((await weakRes.json()).code).toBe("WEAK_PASSWORD");

    const res = await registerPOST(
      makeJsonReq(
        "/api/auth/register",
        { email: "U1@Example.com", password: "password123", name: "Alice" },
        { csrfCookie: CSRF, csrfHeader: CSRF },
      ),
    );
    expect(res.status).toBe(201);
    const data = await res.json();
    expect(data.user.email).toBe("u1@example.com");
    expect(data.user.passwordHash).toBeUndefined();

    const sessionId = cookieValueFromSetCookie(res, SESSION_COOKIE);
    expect(sessionId).toMatch(/^[0-9a-f]{64}$/);

    const setCookieHeader = (res.headers.getSetCookie?.() ?? []).find((c) =>
      c.startsWith(`${SESSION_COOKIE}=`),
    );
    expect(setCookieHeader).toContain("HttpOnly");
    expect(setCookieHeader?.toLowerCase()).toContain("samesite=lax");
    expect(setCookieHeader).toContain("Path=/");
    expect(setCookieHeader?.toLowerCase()).toContain("max-age=2592000");
    expect(sessionCookieOptions(true)).toEqual({
      httpOnly: true,
      secure: true,
      sameSite: "lax",
      path: "/",
      maxAge: 60 * 60 * 24 * 30,
    });

    const dup = await registerPOST(
      makeJsonReq(
        "/api/auth/register",
        { email: "u1@example.com", password: "password123" },
        { csrfCookie: CSRF, csrfHeader: CSRF },
      ),
    );
    expect(dup.status).toBe(409);
    expect((await dup.json()).code).toBe("EMAIL_TAKEN");
  });

  it("prevents session fixation by rotating session ID on login", async () => {
    await registerPOST(
      makeJsonReq(
        "/api/auth/register",
        { email: "fix@example.com", password: "password123" },
        { csrfCookie: CSRF, csrfHeader: CSRF },
      ),
    );

    const plantedSession = "a".repeat(64);
    await mockPrisma.session.create({
      data: {
        id: plantedSession,
        userId: Array.from(mockPrisma.__store.users.values())[0]!.id,
        ip: "127.0.0.1",
        userAgent: "attacker",
        expiresAt: new Date(Date.now() + 60_000),
      },
    });

    const loginRes = await loginPOST(
      makeJsonReq(
        "/api/auth/login",
        { email: "fix@example.com", password: "password123" },
        { session: plantedSession, csrfCookie: CSRF, csrfHeader: CSRF },
      ),
    );
    expect(loginRes.status).toBe(200);

    const rotatedSession = cookieValueFromSetCookie(loginRes, SESSION_COOKIE);
    expect(rotatedSession).toMatch(/^[0-9a-f]{64}$/);
    expect(rotatedSession).not.toBe(plantedSession);
    // Old planted session must no longer exist in DB
    expect(mockPrisma.__store.sessions.has(plantedSession)).toBe(false);
    expect(mockPrisma.__store.sessions.has(rotatedSession!)).toBe(true);
  });

  it("returns user + wallet + flags + csrf from /api/auth/me, and clears session on logout", async () => {
    const anonMe = await meGET(new NextRequest("http://localhost:3000/api/auth/me"));
    expect(anonMe.status).toBe(200);
    const anonBody = await anonMe.json();
    expect(anonBody.user).toBeNull();
    expect(anonBody.wallet).toBeNull();
    expect(anonBody.flags).toEqual({ maintenance: false, banner: "" });
    expect(anonBody.csrf).toHaveLength(64);

    const regRes = await registerPOST(
      makeJsonReq(
        "/api/auth/register",
        { email: "me@example.com", password: "password123" },
        { csrfCookie: CSRF, csrfHeader: CSRF },
      ),
    );
    const session = cookieValueFromSetCookie(regRes, SESSION_COOKIE)!;

    const authedMe = await meGET(
      new NextRequest("http://localhost:3000/api/auth/me", {
        headers: { Cookie: `${SESSION_COOKIE}=${session}` },
      }),
    );
    const authedBody = await authedMe.json();
    expect(authedBody.user.email).toBe("me@example.com");
    expect(authedBody.wallet.planId).toBe("free");
    expect(authedBody.wallet.manualOnly).toBe(true);

    const outRes = await logoutPOST(
      makeJsonReq("/api/auth/logout", undefined, {
        session,
        csrfCookie: CSRF,
        csrfHeader: CSRF,
      }),
    );
    expect(outRes.status).toBe(200);
    expect(mockPrisma.__store.sessions.has(session)).toBe(false);
  });

  it("rejects banned users and supports password change with session revocation", async () => {
    const reg = await registerPOST(
      makeJsonReq(
        "/api/auth/register",
        { email: "pw@example.com", password: "oldpassword1" },
        { csrfCookie: CSRF, csrfHeader: CSRF },
      ),
    );
    const s1 = cookieValueFromSetCookie(reg, SESSION_COOKIE)!;

    const login2 = await loginPOST(
      makeJsonReq(
        "/api/auth/login",
        { email: "pw@example.com", password: "oldpassword1" },
        { csrfCookie: CSRF, csrfHeader: CSRF },
      ),
    );
    const s2 = cookieValueFromSetCookie(login2, SESSION_COOKIE)!;

    const badChange = await changePasswordPOST(
      makeJsonReq(
        "/api/auth/password/change",
        { current: "wrong-password", next: "newpassword2" },
        { session: s2, csrfCookie: CSRF, csrfHeader: CSRF },
      ),
    );
    expect(badChange.status).toBe(401);

    const okChange = await changePasswordPOST(
      makeJsonReq(
        "/api/auth/password/change",
        { current: "oldpassword1", next: "newpassword2" },
        { session: s2, csrfCookie: CSRF, csrfHeader: CSRF },
      ),
    );
    expect(okChange.status).toBe(200);
    // Other session s1 revoked, current s2 kept
    expect(mockPrisma.__store.sessions.has(s1)).toBe(false);
    expect(mockPrisma.__store.sessions.has(s2)).toBe(true);

    // Old password rejected, new password accepted
    const failOld = await loginPOST(
      makeJsonReq(
        "/api/auth/login",
        { email: "pw@example.com", password: "oldpassword1" },
        { csrfCookie: CSRF, csrfHeader: CSRF },
      ),
    );
    expect(failOld.status).toBe(401);

    const user = Array.from(mockPrisma.__store.users.values())[0]!;
    await mockPrisma.user.update({ where: { id: user.id }, data: { banned: true } });

    const bannedLogin = await loginPOST(
      makeJsonReq(
        "/api/auth/login",
        { email: "pw@example.com", password: "newpassword2" },
        { csrfCookie: CSRF, csrfHeader: CSRF },
      ),
    );
    expect(bannedLogin.status).toBe(403);
    expect((await bannedLogin.json()).code).toBe("ACCOUNT_BANNED");
  });

  it("handles Google OAuth PKCE start + callback verification cleanly", async () => {
    const unconfigured = await googleStartGET(
      new NextRequest("http://localhost:3000/api/auth/google/start"),
    );
    expect(unconfigured.status).toBe(501);

    // Browser navigation to unconfigured /start redirects cleanly to /login?error=google_not_configured
    const unconfiguredBrowser = await googleStartGET(
      new NextRequest("https://alice-recap.onrender.com/api/auth/google/start", {
        headers: { accept: "text/html,application/xhtml+xml" },
      }),
    );
    expect(unconfiguredBrowser.status).toBe(302);
    expect(unconfiguredBrowser.headers.get("location")).toBe(
      "https://alice-recap.onrender.com/login?error=google_not_configured",
    );

    process.env.GOOGLE_CLIENT_ID = "test-client-id";
    process.env.GOOGLE_CLIENT_SECRET = "test-client-secret";

    const startRes = await googleStartGET(
      new NextRequest("http://localhost:3000/api/auth/google/start?redirect=https://evil.com", {
        headers: { "x-forwarded-host": "alice-recap.onrender.com", "x-forwarded-proto": "https" },
      }),
    );
    expect(startRes.status).toBe(302);
    const loc = new URL(startRes.headers.get("location")!);
    expect(loc.hostname).toBe("accounts.google.com");
    expect(loc.searchParams.get("redirect_uri")).toBe(
      "https://alice-recap.onrender.com/api/auth/google/callback",
    );
    expect(loc.searchParams.get("code_challenge_method")).toBe("S256");
    const state = loc.searchParams.get("state")!;
    const oauthCookie = cookieValueFromSetCookie(startRes, "alice_oauth")!;

    // Tampered state rejected
    const badCb = await googleCallbackGET(
      new NextRequest(
        `http://localhost:3000/api/auth/google/callback?code=abc&state=tampered`,
        { headers: { Cookie: `alice_oauth=${oauthCookie}` } },
      ),
    );
    expect(badCb.status).toBe(403);

    // Valid callback mocked
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ access_token: "g-token" }), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            email: "guser@example.com",
            email_verified: true,
            name: "Google User",
          }),
          { status: 200 },
        ),
      );

    const okCb = await googleCallbackGET(
      new NextRequest(
        `http://localhost:3000/api/auth/google/callback?code=validcode&state=${state}`,
        {
          headers: {
            Cookie: `alice_oauth=${oauthCookie}`,
            "x-forwarded-host": "alice-recap.onrender.com",
            "x-forwarded-proto": "https",
          },
        },
      ),
    );
    expect(fetchSpy).toHaveBeenNthCalledWith(
      1,
      "https://oauth2.googleapis.com/token",
      expect.objectContaining({ redirect: "error" }),
    );
    expect(fetchSpy).toHaveBeenNthCalledWith(
      2,
      "https://openidconnect.googleapis.com/v1/userinfo",
      expect.objectContaining({ redirect: "error" }),
    );
    fetchSpy.mockRestore();

    expect(okCb.status).toBe(302);
    // Open redirect blocked -> falls back to "/" on forwarded host
    expect(okCb.headers.get("location")).toBe("https://alice-recap.onrender.com/");
    const session = cookieValueFromSetCookie(okCb, SESSION_COOKIE);
    expect(session).toMatch(/^[0-9a-f]{64}$/);
  });

  it("allows public PWA metadata and static assets through middleware without auth cookies", async () => {
    for (const path of [
      "/manifest.webmanifest",
      "/icon.svg",
      "/favicon.ico",
      "/apple-touch-icon.png",
      "/robots.txt",
      "/sitemap.xml",
      "/vendor/ffmpeg/ffmpeg-core.js",
      "/_next/static/chunks/app.js",
    ]) {
      const response = await middleware(new NextRequest(`http://localhost:3000${path}`));
      expect(response.status, path).toBe(200);
      expect(response.headers.get("location"), path).toBeNull();
      expect(response.headers.get("set-cookie"), path).toBeNull();
    }
  });

  it("enforces auth rate limit (10/min) in middleware with Retry-After", async () => {
    for (let i = 0; i < 10; i += 1) {
      const res = await middleware(
        new NextRequest("http://localhost:3000/api/auth/login", {
          method: "POST",
          headers: { "x-forwarded-for": "203.0.113.9" },
        }),
      );
      expect(res.status).not.toBe(429);
    }

    const blocked = await middleware(
      new NextRequest("http://localhost:3000/api/auth/login", {
        method: "POST",
        headers: { "x-forwarded-for": "203.0.113.9" },
      }),
    );
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("Retry-After")).toBeTruthy();
    expect((await blocked.json()).code).toBe("RATE_LIMITED");
  });
});
