import fs from "node:fs/promises";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { hashPassword } from "@alice/core/passwords";
import { resolveSafeStoragePath } from "@alice/pipeline";
import type { MockPrisma } from "../helpers/mock-db";

vi.mock("@alice/db", async () => {
  const { createMockPrisma } = await import("../helpers/mock-db");
  return { prisma: createMockPrisma() };
});

import { prisma } from "@alice/db";
const mockPrisma = prisma as unknown as MockPrisma;

import { GET as adminSystemGET } from "@/app/api/admin/system/route";
import { POST as adminDiskSweepPOST } from "@/app/api/admin/system/disk-sweep/route";
import { POST as adminTestAsUserPOST } from "@/app/api/admin/system/test-as-user/route";
import { POST as adminRestorePOST } from "@/app/api/admin/system/restore-admin/route";
import { GET as adminJobsGET } from "@/app/api/admin/jobs/route";
import { POST as adminJobCancelPOST } from "@/app/api/admin/jobs/[id]/cancel/route";
import { POST as adminJobRetryPOST } from "@/app/api/admin/jobs/[id]/retry/route";
import { PATCH as adminUserPATCH } from "@/app/api/admin/users/[id]/route";
import { GET as adminUsersGET } from "@/app/api/admin/users/route";
import { GET as adminFunnelGET } from "@/app/api/admin/funnel/route";
import { GET as adminAuditGET } from "@/app/api/admin/audit/route";
import { POST as funnelPOST } from "@/app/api/funnel/route";
import { GET as meGET } from "@/app/api/auth/me/route";
import { ADMIN_RESTORE_COOKIE } from "@/lib/auth";
import { CSRF_COOKIE, CSRF_HEADER, SESSION_COOKIE } from "@/lib/session";

const CSRF = "0123456789abcdef0123456789abcdef";

function extractCookieValue(res: Response, name: string): string | undefined {
  const getSetCookie = (res.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie;
  const headers = getSetCookie ? getSetCookie.call(res.headers) : [];
  for (const h of headers) {
    const match = h.match(new RegExp(`^${name}=([^;]+)`));
    if (match) return decodeURIComponent(match[1]!);
  }
  return undefined;
}

describe("M7 Ops & Admin APIs (T7.1–T7.6)", () => {
  let adminSession = "";
  let adminId = "";
  let userId = "";

  beforeEach(async () => {
    mockPrisma.__reset();
    const admin = await mockPrisma.user.create({
      data: {
        email: "admin@alice.local",
        passwordHash: await hashPassword("AdminPass123!"),
        role: "ADMIN",
        planId: "studio",
        credits: 100,
      },
    });
    await mockPrisma.ledgerEntry.create({
      data: {
        userId: admin.id,
        type: "TOPUP",
        amount: 100,
        balanceAfter: 100,
        idempotencyKey: "seed:admin",
      },
    });
    adminId = admin.id;
    adminSession = "a".repeat(64);
    await mockPrisma.session.create({
      data: {
        id: adminSession,
        userId: admin.id,
        ip: "127.0.0.1",
        userAgent: "vitest",
        expiresAt: new Date(Date.now() + 60_000),
      },
    });

    const user = await mockPrisma.user.create({
      data: {
        email: "creator@alice.local",
        passwordHash: await hashPassword("UserPass123!"),
        role: "USER",
        planId: "creator",
        credits: 20,
      },
    });
    await mockPrisma.ledgerEntry.create({
      data: {
        userId: user.id,
        type: "TOPUP",
        amount: 20,
        balanceAfter: 20,
        idempotencyKey: "seed:user",
      },
    });
    userId = user.id;
  });

  it("reports disk stats, breakers, and ledgerAudit on GET /api/admin/system and sweeps expired jobs", async () => {
    const expiredJobId = "job_expired_sweep_1";
    const jobDir = resolveSafeStoragePath(`jobs/${expiredJobId}`);
    await fs.mkdir(jobDir, { recursive: true });
    await fs.writeFile(`${jobDir}/source.mp4`, Buffer.alloc(1024, 7));
    await fs.writeFile(`${jobDir}/final.mp4`, Buffer.alloc(2048, 9));

    await mockPrisma.job.create({
      data: {
        id: expiredJobId,
        userId,
        mode: "AI",
        status: "DONE",
        stage: "done",
        sourceKind: "UPLOAD",
        sourcePath: `jobs/${expiredJobId}/source.mp4`,
        outputPath: `jobs/${expiredJobId}/final.mp4`,
        expiresAt: new Date(Date.now() - 60_000),
      },
    });

    const sysRes = await adminSystemGET(
      new NextRequest("http://localhost:3000/api/admin/system", {
        headers: { Cookie: `${SESSION_COOKIE}=${adminSession}` },
      }),
    );
    expect(sysRes.status).toBe(200);
    const sys = await sysRes.json();
    expect(sys.ledgerAudit.ok).toBe(true);
    expect(sys.disk.totalBytes).toBeGreaterThan(0);
    expect(Array.isArray(sys.breakers)).toBe(true);

    const dryRes = await adminDiskSweepPOST(
      new NextRequest("http://localhost:3000/api/admin/system/disk-sweep", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `${SESSION_COOKIE}=${adminSession}; ${CSRF_COOKIE}=${CSRF}`,
          [CSRF_HEADER]: CSRF,
        },
        body: JSON.stringify({ dryRun: true }),
      }),
    );
    expect(dryRes.status).toBe(200);
    const dry = await dryRes.json();
    expect(dry.dryRun).toBe(true);
    expect(dry.expiredJobs).toBe(1);

    const execRes = await adminDiskSweepPOST(
      new NextRequest("http://localhost:3000/api/admin/system/disk-sweep", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `${SESSION_COOKIE}=${adminSession}; ${CSRF_COOKIE}=${CSRF}`,
          [CSRF_HEADER]: CSRF,
        },
        body: JSON.stringify({ dryRun: false }),
      }),
    );
    expect(execRes.status).toBe(200);
    const exec = await execRes.json();
    expect(exec.expiredJobs).toBe(1);
    expect(exec.freedBytes).toBeGreaterThanOrEqual(1024);

    const afterJob = await mockPrisma.job.findUnique({ where: { id: expiredJobId } });
    expect(afterJob?.status).toBe("EXPIRED");
    expect(afterJob?.outputPath).toBeNull();
  });

  it("supports admin test-as-user sandbox switch and HMAC restore back to admin", async () => {
    const switchRes = await adminTestAsUserPOST(
      new NextRequest("http://localhost:3000/api/admin/system/test-as-user", {
        method: "POST",
        headers: {
          Cookie: `${SESSION_COOKIE}=${adminSession}; ${CSRF_COOKIE}=${CSRF}`,
          [CSRF_HEADER]: CSRF,
        },
      }),
    );
    expect(switchRes.status).toBe(200);
    const switchJson = await switchRes.json();
    expect(switchJson.user.email).toBe("qa-user@alice.local");
    expect(switchJson.user.role).toBe("USER");

    const testSession = extractCookieValue(switchRes, SESSION_COOKIE)!;
    const restoreCookie = extractCookieValue(switchRes, ADMIN_RESTORE_COOKIE)!;
    expect(testSession).toBeTruthy();
    expect(restoreCookie).toBeTruthy();

    // While testing as user: /api/auth/me exposes adminTesting: true & admin routes reject 403
    const meRes = await meGET(
      new NextRequest("http://localhost:3000/api/auth/me", {
        headers: {
          Cookie: `${SESSION_COOKIE}=${testSession}; ${ADMIN_RESTORE_COOKIE}=${restoreCookie}`,
        },
      }),
    );
    const me = await meRes.json();
    expect(me.adminTesting).toBe(true);
    expect(me.user.role).toBe("USER");

    const blockedRes = await adminUsersGET(
      new NextRequest("http://localhost:3000/api/admin/users", {
        headers: { Cookie: `${SESSION_COOKIE}=${testSession}` },
      }),
    );
    expect(blockedRes.status).toBe(403);

    // Restore back to Admin
    const restoreRes = await adminRestorePOST(
      new NextRequest("http://localhost:3000/api/admin/system/restore-admin", {
        method: "POST",
        headers: {
          Cookie: `${SESSION_COOKIE}=${testSession}; ${ADMIN_RESTORE_COOKIE}=${restoreCookie}; ${CSRF_COOKIE}=${CSRF}`,
          [CSRF_HEADER]: CSRF,
        },
      }),
    );
    expect(restoreRes.status).toBe(200);
    const restoreJson = await restoreRes.json();
    expect(restoreJson.user.id).toBe(adminId);
    expect(restoreJson.user.role).toBe("ADMIN");
  });

  it("lets admin filter, cancel (with refund), retry jobs, ban/beta users, and view funnel", async () => {
    const jobId = "job_admin_ops_1";
    await mockPrisma.user.update({ where: { id: userId }, data: { credits: 15 } });
    await mockPrisma.ledgerEntry.create({
      data: {
        userId,
        type: "HOLD",
        amount: -5,
        balanceAfter: 15,
        jobId,
        idempotencyKey: `hold:${jobId}`,
      },
    });
    await mockPrisma.job.create({
      data: {
        id: jobId,
        userId,
        mode: "AI",
        status: "RUNNING",
        stage: "translate",
        progress: 45,
        sourceKind: "UPLOAD",
        sourcePath: `jobs/${jobId}/source.mp4`,
        sourceSeconds: 300,
        creditsHeld: 5,
      },
    });

    const listRes = await adminJobsGET(
      new NextRequest("http://localhost:3000/api/admin/jobs?status=RUNNING", {
        headers: { Cookie: `${SESSION_COOKIE}=${adminSession}` },
      }),
    );
    expect(listRes.status).toBe(200);
    const listJson = await listRes.json();
    expect(listJson.items).toHaveLength(1);
    expect(listJson.items[0].userEmail).toBe("creator@alice.local");

    const cancelRes = await adminJobCancelPOST(
      new NextRequest(`http://localhost:3000/api/admin/jobs/${jobId}/cancel`, {
        method: "POST",
        headers: {
          Cookie: `${SESSION_COOKIE}=${adminSession}; ${CSRF_COOKIE}=${CSRF}`,
          [CSRF_HEADER]: CSRF,
        },
      }),
      { params: Promise.resolve({ id: jobId }) },
    );
    expect(cancelRes.status).toBe(200);
    const afterCancelUser = await mockPrisma.user.findUnique({ where: { id: userId } });
    expect(afterCancelUser?.credits).toBe(15);

    const retryRes = await adminJobRetryPOST(
      new NextRequest(`http://localhost:3000/api/admin/jobs/${jobId}/retry`, {
        method: "POST",
        headers: {
          Cookie: `${SESSION_COOKIE}=${adminSession}; ${CSRF_COOKIE}=${CSRF}`,
          [CSRF_HEADER]: CSRF,
        },
      }),
      { params: Promise.resolve({ id: jobId }) },
    );
    expect(retryRes.status).toBe(200);
    const retried = await retryRes.json();
    expect(retried.job.status).toBe("QUEUED");

    // Ban user revokes sessions and writes audit event
    await mockPrisma.session.create({
      data: {
        id: "b".repeat(64),
        userId,
        ip: "127.0.0.1",
        userAgent: "vitest",
        expiresAt: new Date(Date.now() + 60_000),
      },
    });
    const banRes = await adminUserPATCH(
      new NextRequest(`http://localhost:3000/api/admin/users/${userId}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Cookie: `${SESSION_COOKIE}=${adminSession}; ${CSRF_COOKIE}=${CSRF}`,
          [CSRF_HEADER]: CSRF,
        },
        body: JSON.stringify({ banned: true, beta: true }),
      }),
      { params: Promise.resolve({ id: userId }) },
    );
    expect(banRes.status).toBe(200);
    expect(await mockPrisma.session.findUnique({ where: { id: "b".repeat(64) } })).toBeNull();

    // Funnel tracking + aggregation
    await funnelPOST(
      new NextRequest("http://localhost:3000/api/funnel", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ step: "visit", path: "/" }),
      }),
    );
    await funnelPOST(
      new NextRequest("http://localhost:3000/api/funnel", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ step: "plan_view", path: "/plans" }),
      }),
    );

    const funnelRes = await adminFunnelGET(
      new NextRequest("http://localhost:3000/api/admin/funnel?days=7", {
        headers: { Cookie: `${SESSION_COOKIE}=${adminSession}` },
      }),
    );
    expect(funnelRes.status).toBe(200);
    const funnelJson = (await funnelRes.json()) as {
      totalEvents: number;
      steps: Array<{ step: string; count: number }>;
    };
    const byStep = new Map(funnelJson.steps.map((s) => [s.step, s.count]));
    expect(byStep.get("visit")).toBe(1);
    expect(byStep.get("plan_view")).toBe(1);

    const auditRes = await adminAuditGET(
      new NextRequest("http://localhost:3000/api/admin/audit", {
        headers: { Cookie: `${SESSION_COOKIE}=${adminSession}` },
      }),
    );
    const auditJson = await auditRes.json();
    const steps = (auditJson.items as Array<{ step: string }>).map((x) => x.step);
    expect(steps).toContain("audit:admin_job_cancel");
    expect(steps).toContain("audit:admin_job_retry");
    expect(steps).toContain("audit:admin_user_update");
  });
});
