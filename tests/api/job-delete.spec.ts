import { createHash } from "node:crypto";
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

import { GET as jobsGET, POST as jobsPOST } from "@/app/api/jobs/route";
import { DELETE as jobDELETE } from "@/app/api/jobs/[id]/route";
import { POST as bulkDeletePOST } from "@/app/api/jobs/bulk-delete/route";
import { CSRF_COOKIE, CSRF_HEADER, SESSION_COOKIE } from "@/lib/session";

const CSRF = "fedcba9876543210fedcba9876543210";

async function mkSession(email: string, credits = 20) {
  const user = await mockPrisma.user.create({
    data: {
      email,
      passwordHash: await hashPassword("Password123!"),
      role: "USER",
      planId: "starter",
      credits,
    },
  });
  if (credits > 0) {
    await mockPrisma.ledgerEntry.create({
      data: {
        userId: user.id,
        type: "TOPUP",
        amount: credits,
        balanceAfter: credits,
        idempotencyKey: `seed:${user.id}`,
        note: "Initial balance",
      },
    });
  }
  const sid = createHash("sha256").update(email + Math.random()).digest("hex");
  await mockPrisma.session.create({
    data: {
      id: sid,
      userId: user.id,
      ip: "127.0.0.1",
      userAgent: "vitest",
      expiresAt: new Date(Date.now() + 60_000),
    },
  });
  return { user, sid };
}

describe("DELETE /api/jobs/[id] & POST /api/jobs/bulk-delete (image-44 / image-48)", () => {
  beforeEach(() => {
    mockPrisma.__reset();
  });

  it("hard-deletes a job, refunds held credits while keeping Ledger I1 intact, and disappears from list", async () => {
    const a = await mkSession("alice-del@example.com", 20);
    const headers = {
      "Content-Type": "application/json",
      Cookie: `${SESSION_COOKIE}=${a.sid}; ${CSRF_COOKIE}=${CSRF}`,
      [CSRF_HEADER]: CSRF,
    };

    const createRes = await jobsPOST(
      new NextRequest("http://localhost:3000/api/jobs", {
        method: "POST",
        headers,
        body: JSON.stringify({
          mode: "AI",
          sourceKind: "VIDEO",
          sourceName: "sample.mp4",
          sourceSeconds: 60,
          lang: "my",
        }),
      }),
    );
    expect(createRes.status).toBe(201);
    const { job } = (await createRes.json()) as { job: { id: string } };

    // Balance after hold
    const afterHoldUser = await mockPrisma.user.findUnique({ where: { id: a.user.id } });
    expect(afterHoldUser?.credits).toBeLessThan(20);

    // Delete job
    const delRes = await jobDELETE(
      new NextRequest(`http://localhost:3000/api/jobs/${job.id}`, {
        method: "DELETE",
        headers,
      }),
      { params: Promise.resolve({ id: job.id }) },
    );
    expect(delRes.status).toBe(200);
    expect(await delRes.json()).toEqual({ ok: true });

    // Job is completely gone from DB and list endpoint
    expect(await mockPrisma.job.findUnique({ where: { id: job.id } })).toBeNull();
    const listRes = await jobsGET(
      new NextRequest("http://localhost:3000/api/jobs", { headers }),
    );
    expect((await listRes.json()).items).toHaveLength(0);

    // Held credits refunded and ledger invariant sum(ledger) === user.credits preserved
    const afterDelUser = await mockPrisma.user.findUnique({ where: { id: a.user.id } });
    expect(afterDelUser?.credits).toBe(20);
    const entries = await mockPrisma.ledgerEntry.findMany({ where: { userId: a.user.id } });
    const ledgerSum = entries.reduce((sum, e) => sum + e.amount, 0);
    expect(ledgerSum).toBe(20);
    expect(entries.every((e) => e.jobId === null)).toBe(true);
  });

  it("bulk-deletes selected IDs and failed/cancelled jobs with strict user isolation", async () => {
    const alice = await mkSession("alice-bulk@example.com", 20);
    const bob = await mkSession("bob-bulk@example.com", 20);

    const aDone = await mockPrisma.job.create({
      data: { userId: alice.user.id, mode: "MANUAL", status: "DONE", sourceKind: "VIDEO", lang: "my" },
    });
    const aFail = await mockPrisma.job.create({
      data: { userId: alice.user.id, mode: "MANUAL", status: "FAILED", sourceKind: "VIDEO", lang: "my" },
    });
    const aCancel = await mockPrisma.job.create({
      data: { userId: alice.user.id, mode: "MANUAL", status: "CANCELLED", sourceKind: "VIDEO", lang: "my" },
    });
    const bFail = await mockPrisma.job.create({
      data: { userId: bob.user.id, mode: "MANUAL", status: "FAILED", sourceKind: "VIDEO", lang: "my" },
    });

    const aHeaders = {
      "Content-Type": "application/json",
      Cookie: `${SESSION_COOKIE}=${alice.sid}; ${CSRF_COOKIE}=${CSRF}`,
      [CSRF_HEADER]: CSRF,
    };

    // Attempt cleanupFailedCancelled -> deletes aFail + aCancel, leaves aDone & Bob's bFail intact
    const cleanRes = await bulkDeletePOST(
      new NextRequest("http://localhost:3000/api/jobs/bulk-delete", {
        method: "POST",
        headers: aHeaders,
        body: JSON.stringify({ cleanupFailedCancelled: true }),
      }),
    );
    expect(cleanRes.status).toBe(200);
    expect(await cleanRes.json()).toEqual({ ok: true, deletedCount: 2 });

    expect(await mockPrisma.job.findUnique({ where: { id: aDone.id } })).not.toBeNull();
    expect(await mockPrisma.job.findUnique({ where: { id: aFail.id } })).toBeNull();
    expect(await mockPrisma.job.findUnique({ where: { id: aCancel.id } })).toBeNull();
    expect(await mockPrisma.job.findUnique({ where: { id: bFail.id } })).not.toBeNull();

    // Attempt deleting aDone + Bob's bFail via ids -> deletes only aDone, ignores Bob's job
    const idsRes = await bulkDeletePOST(
      new NextRequest("http://localhost:3000/api/jobs/bulk-delete", {
        method: "POST",
        headers: aHeaders,
        body: JSON.stringify({ ids: [aDone.id, bFail.id] }),
      }),
    );
    expect(idsRes.status).toBe(200);
    expect(await idsRes.json()).toEqual({ ok: true, deletedCount: 1 });
    expect(await mockPrisma.job.findUnique({ where: { id: aDone.id } })).toBeNull();
    expect(await mockPrisma.job.findUnique({ where: { id: bFail.id } })).not.toBeNull();
  });
});
