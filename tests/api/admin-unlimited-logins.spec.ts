import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { hashPassword } from "@alice/core/passwords";
import { storage } from "@alice/pipeline";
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

import { GET as meGET } from "@/app/api/auth/me/route";
import { POST as loginPOST } from "@/app/api/auth/login/route";
import { POST as logoutPOST } from "@/app/api/auth/logout/route";
import { POST as registerPOST } from "@/app/api/auth/register/route";
import { GET as walletGET } from "@/app/api/wallet/route";
import { POST as jobsPOST } from "@/app/api/jobs/route";
import { POST as retryPOST } from "@/app/api/jobs/[id]/retry/route";
import { DELETE as adminLoginsDELETE, GET as adminLoginsGET } from "@/app/api/admin/logins/route";
import { GET as googleStartGET } from "@/app/api/auth/google/start/route";
import { GET as googleCallbackGET } from "@/app/api/auth/google/callback/route";
import { createTelegramSyncedJob } from "@/lib/telegram";
import { CSRF_COOKIE, CSRF_HEADER, SESSION_COOKIE } from "@/lib/session";

const CSRF = "fedcba0123456789fedcba0123456789";

function cookieVal(res: Response, name: string): string | undefined {
  for (const raw of res.headers.getSetCookie?.() ?? []) {
    if (raw.startsWith(`${name}=`)) return raw.slice(name.length + 1).split(";")[0];
  }
  return undefined;
}

describe("Admin Unlimited Access & Login Activity Dashboard", () => {
  const createdJobIds: string[] = [];
  const origEnv = { ...process.env };
  const origFetch = globalThis.fetch;

  beforeEach(() => {
    mockPrisma.__reset();
    process.env.AI_MOCK = "true";
  });

  afterEach(async () => {
    globalThis.fetch = origFetch;
    process.env = { ...origEnv };
    for (const id of createdJobIds.splice(0)) {
      await storage.removeJobDir(id);
    }
  });

  it("grants unlimited 0-credit access across Web & Telegram to ADMIN accounts (including 0-credit/free-plan/long videos)", async () => {
    const admin = await mockPrisma.user.create({
      data: {
        email: "starex9848@gmail.com",
        name: "ALICE Primary Admin",
        passwordHash: await hashPassword("AdminPass123!"),
        role: "ADMIN",
        planId: "free", // intentionally test even if planId were free & credits=0
        credits: 0,
      },
    });
    const sid = createHash("sha256").update("admin-unlimited").digest("hex");
    await mockPrisma.session.create({
      data: {
        id: sid,
        userId: admin.id,
        ip: "127.0.0.1",
        userAgent: "vitest-admin",
        expiresAt: new Date(Date.now() + 60_000),
      },
    });

    const headers = {
      Cookie: `${SESSION_COOKIE}=${sid}; ${CSRF_COOKIE}=${CSRF}`,
      [CSRF_HEADER]: CSRF,
      "Content-Type": "application/json",
    };

    // 1. /api/auth/me & /api/wallet reflect unlimited access
    const meRes = await meGET(new NextRequest("http://localhost:3000/api/auth/me", { headers }));
    const meJson = await meRes.json();
    expect(meJson.wallet.unlimited).toBe(true);
    expect(meJson.wallet.manualOnly).toBe(false);
    expect(meJson.wallet.maxLenMin).toBeGreaterThanOrEqual(180);

    const wRes = await walletGET(new NextRequest("http://localhost:3000/api/wallet", { headers }));
    expect((await wRes.json()).unlimited).toBe(true);

    // 2. Admin can create 45-minute PRO job + 2 concurrent jobs + 3rd concurrent job with 0 credits!
    for (let i = 0; i < 3; i += 1) {
      const jobRes = await jobsPOST(
        new NextRequest("http://localhost:3000/api/jobs", {
          method: "POST",
          headers,
          body: JSON.stringify({
            mode: "PRO",
            sourceKind: "LINK",
            sourceUrl: `https://www.youtube.com/watch?v=dQw4w9WgXc${i}`,
            sourceSeconds: 2700, // 45 minutes
            lang: "my",
          }),
        }),
      );
      expect(jobRes.status).toBe(201);
      const j = (await jobRes.json()).job;
      createdJobIds.push(j.id);
      expect(j.creditsHeld).toBe(0);
    }

    // 3. Admin can retry a FAILED job with 0 credits
    const firstId = createdJobIds[0]!;
    await mockPrisma.job.update({ where: { id: firstId }, data: { status: "FAILED" } });
    const retryRes = await retryPOST(
      new NextRequest(`http://localhost:3000/api/jobs/${firstId}/retry`, {
        method: "POST",
        headers,
      }),
      { params: Promise.resolve({ id: firstId }) },
    );
    expect(retryRes.status).toBe(200);
    expect((await retryRes.json()).job.creditsHeld).toBe(0);

    // 4. Admin synced via Telegram creates PRO job with 0 credits
    const tgJob = await createTelegramSyncedJob({
      userId: admin.id,
      chatId: "999111",
      sourceKind: "LINK",
      sourceUrl: "https://www.youtube.com/watch?v=tgAdmin999",
      sourceSeconds: 3600,
    });
    createdJobIds.push(tgJob.id);
    expect(tgJob.mode).toBe("PRO");
    expect(tgJob.creditsHeld).toBe(0);

    const freshAdmin = await mockPrisma.user.findUnique({ where: { id: admin.id } });
    expect(freshAdmin?.credits).toBe(0);
  });

  it("grants admin status to a verified Google email explicitly listed in ADMIN_EMAILS", async () => {
    process.env.GOOGLE_CLIENT_ID = "mock-client-id";
    process.env.GOOGLE_CLIENT_SECRET = "mock-client-secret";
    process.env.ADMIN_EMAILS = "phoesai999@gmail.com";

    const startRes = await googleStartGET(new NextRequest("http://localhost:3000/api/auth/google/start"));
    const authUrl = new URL(startRes.headers.get("location")!);
    const state = authUrl.searchParams.get("state")!;
    const oauthCookie = cookieVal(startRes, "alice_oauth")!;

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("oauth2.googleapis.com/token")) {
        return new Response(JSON.stringify({ access_token: "tok" }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          email: "phoesai999@gmail.com",
          email_verified: true,
          name: "Backup Admin",
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const cbRes = await googleCallbackGET(
      new NextRequest(
        `http://localhost:3000/api/auth/google/callback?code=ok&state=${encodeURIComponent(state)}`,
        { headers: { Cookie: `alice_oauth=${oauthCookie}`, "x-forwarded-for": "203.0.113.42" } },
      ),
    );
    expect(cbRes.status).toBe(302);

    const backupAdmin = await mockPrisma.user.findUnique({ where: { email: "phoesai999@gmail.com" } });
    expect(backupAdmin?.role).toBe("ADMIN");
    expect(backupAdmin?.planId).toBe("studio");
  });

  it("records login/register/failed/logout events and serves them with session revocation in /api/admin/logins", async () => {
    const admin = await mockPrisma.user.create({
      data: {
        email: "starex9848@gmail.com",
        name: "Primary Admin",
        passwordHash: await hashPassword("AdminPass123!"),
        role: "ADMIN",
        planId: "studio",
      },
    });

    // Admin signs in
    const adminLogin = await loginPOST(
      new NextRequest("http://localhost:3000/api/auth/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": "AdminChrome/120",
          "x-forwarded-for": "198.51.100.10",
          Cookie: `${CSRF_COOKIE}=${CSRF}`,
          [CSRF_HEADER]: CSRF,
        },
        body: JSON.stringify({ email: "starex9848@gmail.com", password: "AdminPass123!" }),
      }),
    );
    expect(adminLogin.status).toBe(200);
    const adminSid = cookieVal(adminLogin, SESSION_COOKIE)!;

    // Regular user registers + fails login once + logs out
    const regRes = await registerPOST(
      new NextRequest("http://localhost:3000/api/auth/register", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": "UserPhone/1.0",
          "x-forwarded-for": "203.0.113.88",
          Cookie: `${CSRF_COOKIE}=${CSRF}`,
          [CSRF_HEADER]: CSRF,
        },
        body: JSON.stringify({ email: "creator@example.com", password: "Password123!", name: "Creator" }),
      }),
    );
    expect(regRes.status).toBe(201);
    const userSid = cookieVal(regRes, SESSION_COOKIE)!;

    const badPw = await loginPOST(
      new NextRequest("http://localhost:3000/api/auth/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-forwarded-for": "192.0.2.77",
          Cookie: `${CSRF_COOKIE}=${CSRF}`,
          [CSRF_HEADER]: CSRF,
        },
        body: JSON.stringify({ email: "creator@example.com", password: "wrong-password" }),
      }),
    );
    expect(badPw.status).toBe(401);

    // Admin queries /api/admin/logins
    const logsRes = await adminLoginsGET(
      new NextRequest("http://localhost:3000/api/admin/logins", {
        headers: { Cookie: `${SESSION_COOKIE}=${adminSid}` },
      }),
    );
    expect(logsRes.status).toBe(200);
    const logs = (await logsRes.json()) as {
      summary: { activeSessions: number; logins24h: number; failed24h: number; uniqueUsers24h: number };
      sessions: Array<{ id: string; email: string; ip: string | null }>;
      events: Array<{ step: string; email: string | null; success: boolean; ip: string | null }>;
    };
    expect(logs.summary.activeSessions).toBe(2);
    expect(logs.summary.logins24h).toBe(2);
    expect(logs.summary.failed24h).toBe(1);
    expect(logs.summary.uniqueUsers24h).toBe(2);
    expect(logs.sessions.some((s) => s.email === "creator@example.com" && s.ip === "203.0.113.88")).toBe(true);
    expect(logs.events.some((e) => e.step === "auth:login_failed" && e.ip === "192.0.2.77")).toBe(true);

    // Filter failed attempts only
    const failedOnly = await adminLoginsGET(
      new NextRequest("http://localhost:3000/api/admin/logins?type=failed", {
        headers: { Cookie: `${SESSION_COOKIE}=${adminSid}` },
      }),
    );
    const failedJson = (await failedOnly.json()) as { events: Array<{ step: string }> };
    expect(failedJson.events).toHaveLength(1);
    expect(failedJson.events[0]!.step).toBe("auth:login_failed");

    // Admin revokes creator's active session -> logged out immediately
    const revokeRes = await adminLoginsDELETE(
      new NextRequest("http://localhost:3000/api/admin/logins", {
        method: "DELETE",
        headers: {
          "Content-Type": "application/json",
          Cookie: `${SESSION_COOKIE}=${adminSid}; ${CSRF_COOKIE}=${CSRF}`,
          [CSRF_HEADER]: CSRF,
        },
        body: JSON.stringify({ sessionId: userSid }),
      }),
    );
    expect(revokeRes.status).toBe(200);
    expect(await revokeRes.json()).toMatchObject({ ok: true, revoked: true });

    // Verify creator's session is gone & logout works cleanly for remaining session
    const userMe = await meGET(
      new NextRequest("http://localhost:3000/api/auth/me", {
        headers: { Cookie: `${SESSION_COOKIE}=${userSid}` },
      }),
    );
    expect((await userMe.json()).user).toBeNull();

    await logoutPOST(
      new NextRequest("http://localhost:3000/api/auth/logout", {
        method: "POST",
        headers: {
          Cookie: `${SESSION_COOKIE}=${adminSid}; ${CSRF_COOKIE}=${CSRF}`,
          [CSRF_HEADER]: CSRF,
        },
      }),
    );
  });

  it("does not promote an unverified password account listed in ADMIN_EMAILS", async () => {
    process.env.ADMIN_EMAILS = "pending@example.com";
    const pending = await mockPrisma.user.create({
      data: {
        email: "pending@example.com",
        name: "Pending User",
        passwordHash: await hashPassword("MyRealPassword123!"),
        role: "USER",
        planId: "free",
        credits: 0,
      },
    });

    const loginRes = await loginPOST(
      new NextRequest("http://localhost:3000/api/auth/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `${CSRF_COOKIE}=${CSRF}`,
          [CSRF_HEADER]: CSRF,
        },
        body: JSON.stringify({ email: "pending@example.com", password: "MyRealPassword123!" }),
      }),
    );
    expect(loginRes.status).toBe(200);
    const body = (await loginRes.json()) as { user: { role: string; planId: string } };
    expect(body.user.role).toBe("USER");
    expect(body.user.planId).toBe("free");
    expect((await mockPrisma.user.findUnique({ where: { id: pending.id } }))?.role).toBe("USER");
  });

  it("promotes a verified, previously registered USER only when the email is explicitly listed in ADMIN_EMAILS", async () => {
    process.env.ADMIN_EMAILS = "starex9848@gmail.com";
    const legacy = await mockPrisma.user.create({
      data: {
        email: "starex9848@gmail.com",
        name: "Legacy User",
        passwordHash: await hashPassword("MyRealPassword123!"),
        role: "USER",
        planId: "free",
        credits: 0,
        emailVerified: new Date(),
      },
    });
    expect(legacy.role).toBe("USER");

    const loginRes = await loginPOST(
      new NextRequest("http://localhost:3000/api/auth/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `${CSRF_COOKIE}=${CSRF}`,
          [CSRF_HEADER]: CSRF,
        },
        body: JSON.stringify({ email: "starex9848@gmail.com", password: "MyRealPassword123!" }),
      }),
    );
    expect(loginRes.status).toBe(200);
    const body = (await loginRes.json()) as { user: { role: string; planId: string } };
    expect(body.user.role).toBe("ADMIN");
    expect(body.user.planId).toBe("studio");
  });
});
