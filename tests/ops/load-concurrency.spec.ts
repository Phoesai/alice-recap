import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { hashPassword } from "@alice/core/passwords";
import { runLedgerAudit } from "@alice/pipeline";
import type { MockPrisma } from "../helpers/mock-db";

vi.mock("@alice/db", async () => {
  const { createMockPrisma } = await import("../helpers/mock-db");
  return { prisma: createMockPrisma() };
});

import { prisma } from "@alice/db";
const mockPrisma = prisma as unknown as MockPrisma;

import { POST as createJobPOST } from "@/app/api/jobs/route";
import { POST as cancelJobPOST } from "@/app/api/jobs/[id]/cancel/route";
import { POST as createOrderPOST } from "@/app/api/orders/route";
import { POST as mockPayPOST } from "@/app/api/orders/[id]/card-mock/route";
import { CSRF_COOKIE, CSRF_HEADER, SESSION_COOKIE } from "@/lib/session";

const CSRF = "abcdef0123456789abcdef0123456789";

describe("50-concurrency load & ledger invariance stress (M7 T7.3 / §16)", () => {
  beforeEach(() => {
    mockPrisma.__reset();
  });

  it("handles 50 concurrent job/order/cancel requests with 0 crashes and preserves Ledger Invariant I1", async () => {
    process.env.PAYMENTS_MOCK = "true";

    const sessions: string[] = [];
    for (let i = 0; i < 25; i += 1) {
      const user = await mockPrisma.user.create({
        data: {
          email: `load-${i}@alice.local`,
          passwordHash: await hashPassword("LoadPass123!"),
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
          idempotencyKey: `seed:load:${i}`,
        },
      });
      const sid = String(i).padStart(64, "c");
      sessions.push(sid);
      await mockPrisma.session.create({
        data: {
          id: sid,
          userId: user.id,
          ip: "127.0.0.1",
          userAgent: "k6-sim",
          expiresAt: new Date(Date.now() + 60_000),
        },
      });
    }

    // Fire 50 concurrent job creations across 25 users (2 per user -> up to CONCURRENT_JOBS_PER_USER)
    const jobResponses = await Promise.all(
      Array.from({ length: 50 }, (_, idx) => {
        const sid = sessions[idx % 25]!;
        return createJobPOST(
          new NextRequest("http://localhost:3000/api/jobs", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Cookie: `${SESSION_COOKIE}=${sid}; ${CSRF_COOKIE}=${CSRF}`,
              [CSRF_HEADER]: CSRF,
            },
            body: JSON.stringify({
              mode: "AI",
              sourceKind: "LINK",
              sourceUrl: `https://www.youtube.com/watch?v=loadtest-${idx}`,
              sourceSeconds: 120,
              lang: "my",
            }),
          }),
        );
      }),
    );

    const createdJobIds: Array<{ id: string; sid: string }> = [];
    for (let idx = 0; idx < jobResponses.length; idx += 1) {
      const res = jobResponses[idx]!;
      expect(res.status).toBeLessThan(500);
      if (res.status === 201) {
        const json = await res.json();
        createdJobIds.push({ id: json.job.id, sid: sessions[idx % 25]! });
      }
    }
    expect(createdJobIds.length).toBeGreaterThanOrEqual(25);

    // Cancel all created jobs + double-fire half of them concurrently to test idempotency
    const cancelResponses = await Promise.all([
      ...createdJobIds.map((j) =>
        cancelJobPOST(
          new NextRequest(`http://localhost:3000/api/jobs/${j.id}/cancel`, {
            method: "POST",
            headers: {
              Cookie: `${SESSION_COOKIE}=${j.sid}; ${CSRF_COOKIE}=${CSRF}`,
              [CSRF_HEADER]: CSRF,
            },
          }),
          { params: Promise.resolve({ id: j.id }) },
        ),
      ),
      ...createdJobIds.slice(0, 15).map((j) =>
        cancelJobPOST(
          new NextRequest(`http://localhost:3000/api/jobs/${j.id}/cancel`, {
            method: "POST",
            headers: {
              Cookie: `${SESSION_COOKIE}=${j.sid}; ${CSRF_COOKIE}=${CSRF}`,
              [CSRF_HEADER]: CSRF,
            },
          }),
          { params: Promise.resolve({ id: j.id }) },
        ),
      ),
    ]);
    for (const res of cancelResponses) {
      expect(res.status).toBeLessThan(500);
    }

    // 25 concurrent mock topups + duplicate mock payment calls
    const orders = await Promise.all(
      sessions.map((sid) =>
        createOrderPOST(
          new NextRequest("http://localhost:3000/api/orders", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Cookie: `${SESSION_COOKIE}=${sid}; ${CSRF_COOKIE}=${CSRF}`,
              [CSRF_HEADER]: CSRF,
            },
            body: JSON.stringify({ planId: "starter", method: "KPAY", currency: "MMK" }),
          }),
        ),
      ),
    );
    const orderJsons = await Promise.all(orders.map((r) => r.json()));
    await Promise.all(
      orderJsons.flatMap((o, idx) => [
        mockPayPOST(
          new NextRequest(`http://localhost:3000/api/orders/${o.order.id}/card-mock`, {
            method: "POST",
            headers: {
              Cookie: `${SESSION_COOKIE}=${sessions[idx]!}; ${CSRF_COOKIE}=${CSRF}`,
              [CSRF_HEADER]: CSRF,
            },
          }),
          { params: Promise.resolve({ id: o.order.id }) },
        ),
        mockPayPOST(
          new NextRequest(`http://localhost:3000/api/orders/${o.order.id}/card-mock`, {
            method: "POST",
            headers: {
              Cookie: `${SESSION_COOKIE}=${sessions[idx]!}; ${CSRF_COOKIE}=${CSRF}`,
              [CSRF_HEADER]: CSRF,
            },
          }),
          { params: Promise.resolve({ id: o.order.id }) },
        ),
      ]),
    );

    const audit = await runLedgerAudit(prisma);
    expect(audit.ok).toBe(true);
    expect(audit.mismatches).toHaveLength(0);
    expect(audit.checkedUsers).toBe(25);
  });
});
