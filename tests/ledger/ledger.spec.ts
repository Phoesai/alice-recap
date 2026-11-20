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

import { GET as walletGET } from "@/app/api/wallet/route";
import { GET as ledgerGET } from "@/app/api/ledger/route";
import { POST as adminCreditsPOST } from "@/app/api/admin/users/[id]/credits/route";
import { GET as adminUserLedgerGET } from "@/app/api/admin/users/[id]/ledger/route";
import { GET as adminAuditGET } from "@/app/api/admin/audit/route";
import { CSRF_COOKIE, CSRF_HEADER, SESSION_COOKIE } from "@/lib/session";

const CSRF = "1234567890abcdef1234567890abcdef";

async function mkSession(email: string, role: "USER" | "ADMIN", credits = 0) {
  const user = await mockPrisma.user.create({
    data: {
      email,
      passwordHash: await hashPassword("Password123!"),
      role,
      planId: role === "ADMIN" ? "studio" : "starter",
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
        note: "Opening balance",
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

describe("M5 Wallet, Ledger & Admin Credit Adjustment (I1)", () => {
  beforeEach(() => {
    mockPrisma.__reset();
  });

  it("maintains sum(ledger) === user.credits across TOPUP, positive/negative ADMIN_ADJUST, and rejects negative balances", async () => {
    const u = await mkSession("user@example.com", "USER", 25);
    const admin = await mkSession("admin@alice.local", "ADMIN", 0);

    const adminHeaders = {
      Cookie: `${SESSION_COOKIE}=${admin.sid}; ${CSRF_COOKIE}=${CSRF}`,
      [CSRF_HEADER]: CSRF,
      "Content-Type": "application/json",
    };

    // +15 credit adjustment with required note
    const addRes = await adminCreditsPOST(
      new NextRequest(`http://localhost:3000/api/admin/users/${u.user.id}/credits`, {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({ amount: 15, note: "Bonus compensation" }),
      }),
      { params: Promise.resolve({ id: u.user.id }) },
    );
    expect(addRes.status).toBe(200);
    expect((await addRes.json()).balanceAfter).toBe(40);

    // -10 credit deduction
    const subRes = await adminCreditsPOST(
      new NextRequest(`http://localhost:3000/api/admin/users/${u.user.id}/credits`, {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({ amount: -10, note: "Manual refund clawback" }),
      }),
      { params: Promise.resolve({ id: u.user.id }) },
    );
    expect(subRes.status).toBe(200);
    expect((await subRes.json()).balanceAfter).toBe(30);

    // Deduction below 0 rejected cleanly (400)
    const overSubRes = await adminCreditsPOST(
      new NextRequest(`http://localhost:3000/api/admin/users/${u.user.id}/credits`, {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({ amount: -100, note: "Too large" }),
      }),
      { params: Promise.resolve({ id: u.user.id }) },
    );
    expect(overSubRes.status).toBe(400);

    // Missing note rejected (400)
    const noNoteRes = await adminCreditsPOST(
      new NextRequest(`http://localhost:3000/api/admin/users/${u.user.id}/credits`, {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({ amount: 5, note: "   " }),
      }),
      { params: Promise.resolve({ id: u.user.id }) },
    );
    expect(noNoteRes.status).toBe(400);

    // Wallet & paginated ledger match I1 invariant
    const wRes = await walletGET(
      new NextRequest("http://localhost:3000/api/wallet", {
        headers: { Cookie: `${SESSION_COOKIE}=${u.sid}` },
      }),
    );
    expect(wRes.status).toBe(200);
    const wallet = await wRes.json();
    expect(wallet.credits).toBe(30);
    expect(wallet.ledger).toHaveLength(3);

    const lRes = await ledgerGET(
      new NextRequest("http://localhost:3000/api/ledger?page=1&limit=10", {
        headers: { Cookie: `${SESSION_COOKIE}=${u.sid}` },
      }),
    );
    expect(lRes.status).toBe(200);
    const { items } = (await lRes.json()) as { items: Array<{ amount: number }> };
    const sum = items.reduce((s, r) => s + r.amount, 0);
    expect(sum).toBe(30);

    // Admin ledger view & audit log show both adjustments
    const adminLedger = await adminUserLedgerGET(
      new NextRequest(`http://localhost:3000/api/admin/users/${u.user.id}/ledger`, {
        headers: adminHeaders,
      }),
      { params: Promise.resolve({ id: u.user.id }) },
    );
    expect(adminLedger.status).toBe(200);
    expect((await adminLedger.json()).items).toHaveLength(3);

    const auditRes = await adminAuditGET(
      new NextRequest("http://localhost:3000/api/admin/audit", { headers: adminHeaders }),
    );
    expect(auditRes.status).toBe(200);
    const { items: audits } = (await auditRes.json()) as { items: Array<{ step: string }> };
    expect(audits.filter((a) => a.step === "audit:admin_credit_adjust")).toHaveLength(2);
  });
});
