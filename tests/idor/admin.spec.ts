import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { hashPassword } from "@alice/core/passwords";
import type { MockPrisma } from "../helpers/mock-db";

vi.mock("@alice/db", async () => {
  const { createMockPrisma } = await import("../helpers/mock-db");
  return { prisma: createMockPrisma() };
});

import { prisma } from "@alice/db";
const mockPrisma = prisma as unknown as MockPrisma;

import { GET as adminDashboardGET } from "@/app/api/admin/dashboard/route";
import { GET as adminSystemGET } from "@/app/api/admin/system/route";
import { POST as adminDiskSweepPOST } from "@/app/api/admin/system/disk-sweep/route";
import { POST as adminTestAsUserPOST } from "@/app/api/admin/system/test-as-user/route";
import { POST as adminRestorePOST } from "@/app/api/admin/system/restore-admin/route";
import { POST as adminMaintenancePOST } from "@/app/api/admin/maintenance/route";
import { POST as adminLicensesPOST } from "@/app/api/admin/licenses/route";
import { GET as adminOrdersGET } from "@/app/api/admin/orders/route";
import { POST as adminOrderResolvePOST } from "@/app/api/admin/orders/[id]/resolve/route";
import { GET as adminJobsGET } from "@/app/api/admin/jobs/route";
import { POST as adminJobRetryPOST } from "@/app/api/admin/jobs/[id]/retry/route";
import { POST as adminJobCancelPOST } from "@/app/api/admin/jobs/[id]/cancel/route";
import { GET as adminUsersGET } from "@/app/api/admin/users/route";
import { PATCH as adminUserPATCH } from "@/app/api/admin/users/[id]/route";
import { GET as adminUserLedgerGET } from "@/app/api/admin/users/[id]/ledger/route";
import { POST as adminUserCreditsPOST } from "@/app/api/admin/users/[id]/credits/route";
import { GET as adminPlansGET, PUT as adminPlansPUT } from "@/app/api/admin/plans/route";
import { GET as adminPricingGET, PUT as adminPricingPUT } from "@/app/api/admin/pricing/route";
import { PUT as adminPayConfigPUT } from "@/app/api/admin/payment-config/[method]/route";
import { GET as adminFunnelGET } from "@/app/api/admin/funnel/route";
import { GET as adminAuditGET } from "@/app/api/admin/audit/route";
import { DELETE as adminLoginsDELETE, GET as adminLoginsGET } from "@/app/api/admin/logins/route";
import { GET as meGET } from "@/app/api/auth/me/route";
import { CSRF_COOKIE, CSRF_HEADER, SESSION_COOKIE } from "@/lib/session";

const CSRF = "fedcba9876543210fedcba9876543210";

describe("IDOR & admin access control (§15.3(3))", () => {
  beforeEach(() => {
    mockPrisma.__reset();
  });

  it("blocks unauthenticated (401) and non-admin (403) callers on every /api/admin/* route", async () => {
    // 1. Unauthenticated -> 401 AUTH_REQUIRED
    for (const call of [
      () => adminDashboardGET(new NextRequest("http://localhost:3000/api/admin/dashboard")),
      () => adminSystemGET(new NextRequest("http://localhost:3000/api/admin/system")),
      () =>
        adminMaintenancePOST(
          new NextRequest("http://localhost:3000/api/admin/maintenance", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Cookie: `${CSRF_COOKIE}=${CSRF}`,
              [CSRF_HEADER]: CSRF,
            },
            body: JSON.stringify({ on: true, message: "test" }),
          }),
        ),
    ]) {
      const res = await call();
      expect(res.status).toBe(401);
      expect((await res.json()).code).toBe("AUTH_REQUIRED");
    }

    // 2. Normal USER -> 403 FORBIDDEN on every /api/admin/* route
    const normalUser = await mockPrisma.user.create({
      data: {
        email: "user@example.com",
        passwordHash: await hashPassword("password123"),
        role: "USER",
      },
    });
    const userSession = "1".repeat(64);
    await mockPrisma.session.create({
      data: {
        id: userSession,
        userId: normalUser.id,
        ip: "127.0.0.1",
        userAgent: "vitest",
        expiresAt: new Date(Date.now() + 60_000),
      },
    });

    for (const call of [
      () =>
        adminDashboardGET(
          new NextRequest("http://localhost:3000/api/admin/dashboard", {
            headers: { Cookie: `${SESSION_COOKIE}=${userSession}` },
          }),
        ),
      () =>
        adminSystemGET(
          new NextRequest("http://localhost:3000/api/admin/system", {
            headers: { Cookie: `${SESSION_COOKIE}=${userSession}` },
          }),
        ),
      () =>
        adminMaintenancePOST(
          new NextRequest("http://localhost:3000/api/admin/maintenance", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Cookie: `${SESSION_COOKIE}=${userSession}; ${CSRF_COOKIE}=${CSRF}`,
              [CSRF_HEADER]: CSRF,
            },
            body: JSON.stringify({ on: true, message: "hack" }),
          }),
        ),
      () =>
        adminLicensesPOST(
          new NextRequest("http://localhost:3000/api/admin/licenses", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Cookie: `${SESSION_COOKIE}=${userSession}; ${CSRF_COOKIE}=${CSRF}`,
              [CSRF_HEADER]: CSRF,
            },
            body: JSON.stringify({ userId: normalUser.id, action: "approve", plan: "PASS_30D" }),
          }),
        ),
      () =>
        adminOrdersGET(
          new NextRequest("http://localhost:3000/api/admin/orders", {
            headers: { Cookie: `${SESSION_COOKIE}=${userSession}` },
          }),
        ),
      () =>
        adminOrderResolvePOST(
          new NextRequest("http://localhost:3000/api/admin/orders/ord_1/resolve", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Cookie: `${SESSION_COOKIE}=${userSession}; ${CSRF_COOKIE}=${CSRF}`,
              [CSRF_HEADER]: CSRF,
            },
            body: JSON.stringify({ action: "approve", note: "hack" }),
          }),
          { params: Promise.resolve({ id: "ord_1" }) },
        ),
      () =>
        adminUsersGET(
          new NextRequest("http://localhost:3000/api/admin/users", {
            headers: { Cookie: `${SESSION_COOKIE}=${userSession}` },
          }),
        ),
      () =>
        adminUserLedgerGET(
          new NextRequest(`http://localhost:3000/api/admin/users/${normalUser.id}/ledger`, {
            headers: { Cookie: `${SESSION_COOKIE}=${userSession}` },
          }),
          { params: Promise.resolve({ id: normalUser.id }) },
        ),
      () =>
        adminUserCreditsPOST(
          new NextRequest(`http://localhost:3000/api/admin/users/${normalUser.id}/credits`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Cookie: `${SESSION_COOKIE}=${userSession}; ${CSRF_COOKIE}=${CSRF}`,
              [CSRF_HEADER]: CSRF,
            },
            body: JSON.stringify({ amount: 999, note: "hack" }),
          }),
          { params: Promise.resolve({ id: normalUser.id }) },
        ),
      () =>
        adminPlansGET(
          new NextRequest("http://localhost:3000/api/admin/plans", {
            headers: { Cookie: `${SESSION_COOKIE}=${userSession}` },
          }),
        ),
      () =>
        adminPlansPUT(
          new NextRequest("http://localhost:3000/api/admin/plans", {
            method: "PUT",
            headers: {
              "Content-Type": "application/json",
              Cookie: `${SESSION_COOKIE}=${userSession}; ${CSRF_COOKIE}=${CSRF}`,
              [CSRF_HEADER]: CSRF,
            },
            body: JSON.stringify({ plans: [] }),
          }),
        ),
      () =>
        adminPayConfigPUT(
          new NextRequest("http://localhost:3000/api/admin/payment-config/kpay", {
            method: "PUT",
            headers: {
              "Content-Type": "application/json",
              Cookie: `${SESSION_COOKIE}=${userSession}; ${CSRF_COOKIE}=${CSRF}`,
              [CSRF_HEADER]: CSRF,
            },
            body: JSON.stringify({ enabled: false }),
          }),
          { params: Promise.resolve({ method: "kpay" }) },
        ),
      () =>
        adminAuditGET(
          new NextRequest("http://localhost:3000/api/admin/audit", {
            headers: { Cookie: `${SESSION_COOKIE}=${userSession}` },
          }),
        ),
      () =>
        adminDiskSweepPOST(
          new NextRequest("http://localhost:3000/api/admin/system/disk-sweep", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Cookie: `${SESSION_COOKIE}=${userSession}; ${CSRF_COOKIE}=${CSRF}`,
              [CSRF_HEADER]: CSRF,
            },
            body: JSON.stringify({ dryRun: true }),
          }),
        ),
      () =>
        adminTestAsUserPOST(
          new NextRequest("http://localhost:3000/api/admin/system/test-as-user", {
            method: "POST",
            headers: {
              Cookie: `${SESSION_COOKIE}=${userSession}; ${CSRF_COOKIE}=${CSRF}`,
              [CSRF_HEADER]: CSRF,
            },
          }),
        ),
      () =>
        adminRestorePOST(
          new NextRequest("http://localhost:3000/api/admin/system/restore-admin", {
            method: "POST",
            headers: {
              Cookie: `${SESSION_COOKIE}=${userSession}; ${CSRF_COOKIE}=${CSRF}`,
              [CSRF_HEADER]: CSRF,
            },
          }),
        ),
      () =>
        adminJobsGET(
          new NextRequest("http://localhost:3000/api/admin/jobs", {
            headers: { Cookie: `${SESSION_COOKIE}=${userSession}` },
          }),
        ),
      () =>
        adminJobRetryPOST(
          new NextRequest("http://localhost:3000/api/admin/jobs/job_1/retry", {
            method: "POST",
            headers: {
              Cookie: `${SESSION_COOKIE}=${userSession}; ${CSRF_COOKIE}=${CSRF}`,
              [CSRF_HEADER]: CSRF,
            },
          }),
          { params: Promise.resolve({ id: "job_1" }) },
        ),
      () =>
        adminJobCancelPOST(
          new NextRequest("http://localhost:3000/api/admin/jobs/job_1/cancel", {
            method: "POST",
            headers: {
              Cookie: `${SESSION_COOKIE}=${userSession}; ${CSRF_COOKIE}=${CSRF}`,
              [CSRF_HEADER]: CSRF,
            },
          }),
          { params: Promise.resolve({ id: "job_1" }) },
        ),
      () =>
        adminUserPATCH(
          new NextRequest(`http://localhost:3000/api/admin/users/${normalUser.id}`, {
            method: "PATCH",
            headers: {
              "Content-Type": "application/json",
              Cookie: `${SESSION_COOKIE}=${userSession}; ${CSRF_COOKIE}=${CSRF}`,
              [CSRF_HEADER]: CSRF,
            },
            body: JSON.stringify({ role: "ADMIN" }),
          }),
          { params: Promise.resolve({ id: normalUser.id }) },
        ),
      () =>
        adminPricingGET(
          new NextRequest("http://localhost:3000/api/admin/pricing", {
            headers: { Cookie: `${SESSION_COOKIE}=${userSession}` },
          }),
        ),
      () =>
        adminPricingPUT(
          new NextRequest("http://localhost:3000/api/admin/pricing", {
            method: "PUT",
            headers: {
              "Content-Type": "application/json",
              Cookie: `${SESSION_COOKIE}=${userSession}; ${CSRF_COOKIE}=${CSRF}`,
              [CSRF_HEADER]: CSRF,
            },
            body: JSON.stringify({ creditsPerMinute: 1, freeJobsPerDay: 3 }),
          }),
        ),
      () =>
        adminFunnelGET(
          new NextRequest("http://localhost:3000/api/admin/funnel", {
            headers: { Cookie: `${SESSION_COOKIE}=${userSession}` },
          }),
        ),
      () =>
        adminLoginsGET(
          new NextRequest("http://localhost:3000/api/admin/logins", {
            headers: { Cookie: `${SESSION_COOKIE}=${userSession}` },
          }),
        ),
      () =>
        adminLoginsDELETE(
          new NextRequest("http://localhost:3000/api/admin/logins", {
            method: "DELETE",
            headers: {
              "Content-Type": "application/json",
              Cookie: `${SESSION_COOKIE}=${userSession}; ${CSRF_COOKIE}=${CSRF}`,
              [CSRF_HEADER]: CSRF,
            },
            body: JSON.stringify({ sessionId: "fake" }),
          }),
        ),
    ]) {
      const res = await call();
      expect(res.status).toBe(403);
      expect((await res.json()).code).toBe("FORBIDDEN");
    }

    // 3. ADMIN -> 200 OK & maintenance propagates to /api/auth/me
    const adminUser = await mockPrisma.user.create({
      data: {
        email: "admin@alice.local",
        passwordHash: await hashPassword("ChangeMe123!"),
        role: "ADMIN",
        planId: "studio",
      },
    });
    const adminSession = "2".repeat(64);
    await mockPrisma.session.create({
      data: {
        id: adminSession,
        userId: adminUser.id,
        ip: "127.0.0.1",
        userAgent: "vitest",
        expiresAt: new Date(Date.now() + 60_000),
      },
    });

    const missingLicenseCsrf = await adminLicensesPOST(
      new NextRequest("http://localhost:3000/api/admin/licenses", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `${SESSION_COOKIE}=${adminSession}`,
        },
        body: JSON.stringify({ userId: normalUser.id, action: "approve", plan: "PASS_30D" }),
      }),
    );
    expect(missingLicenseCsrf.status).toBe(403);
    expect((await missingLicenseCsrf.json()).code).toBe("AUTH_INVALID");

    const dash = await adminDashboardGET(
      new NextRequest("http://localhost:3000/api/admin/dashboard", {
        headers: { Cookie: `${SESSION_COOKIE}=${adminSession}` },
      }),
    );
    expect(dash.status).toBe(200);
    expect((await dash.json()).kpis.users).toBe(2);

    const sys = await adminSystemGET(
      new NextRequest("http://localhost:3000/api/admin/system", {
        headers: { Cookie: `${SESSION_COOKIE}=${adminSession}` },
      }),
    );
    expect(sys.status).toBe(200);

    const maint = await adminMaintenancePOST(
      new NextRequest("http://localhost:3000/api/admin/maintenance", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `${SESSION_COOKIE}=${adminSession}; ${CSRF_COOKIE}=${CSRF}`,
          [CSRF_HEADER]: CSRF,
        },
        body: JSON.stringify({ on: true, message: "Upgrading server" }),
      }),
    );
    expect(maint.status).toBe(200);

    const meRes = await meGET(new NextRequest("http://localhost:3000/api/auth/me"));
    expect((await meRes.json()).flags).toEqual({
      maintenance: true,
      banner: "Upgrading server",
    });
  });
});
