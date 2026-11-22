import { createHash, createHmac } from "node:crypto";
import fs from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

import { GET as plansGET } from "@/app/api/plans/route";
import { GET as payConfigGET } from "@/app/api/payment-config/route";
import { GET as ordersGET, POST as ordersPOST } from "@/app/api/orders/route";
import { GET as proofGET, POST as proofPOST } from "@/app/api/orders/[id]/proof/route";
import { POST as cardMockPOST } from "@/app/api/orders/[id]/card-mock/route";
import { POST as stripeWebhookPOST } from "@/app/api/webhooks/stripe/route";
import { GET as adminOrdersGET } from "@/app/api/admin/orders/route";
import { POST as adminOrderResolvePOST } from "@/app/api/admin/orders/[id]/resolve/route";
import { PUT as adminPaymentConfigPUT } from "@/app/api/admin/payment-config/[method]/route";
import { CSRF_COOKIE, CSRF_HEADER, SESSION_COOKIE } from "@/lib/session";

const CSRF = "abcdef1234567890abcdef1234567890";

async function mkSession(email: string, role: "USER" | "ADMIN") {
  const user = await mockPrisma.user.create({
    data: {
      email,
      passwordHash: await hashPassword("Password123!"),
      role,
      planId: role === "ADMIN" ? "studio" : "free",
      credits: 0,
    },
  });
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

function pngBytes(): Uint8Array {
  return new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
}

describe("M5 Payments, Proof Upload, Double-Approval Guard, Reject, & Stripe Webhook Replay", () => {
  const createdOrderIds: string[] = [];
  const origWebhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
  const origPayMock = process.env.PAYMENTS_MOCK;

  beforeEach(() => {
    mockPrisma.__reset();
    delete process.env.STRIPE_WEBHOOK_SECRET;
    delete process.env.PAYMENTS_MOCK;
  });

  afterEach(async () => {
    process.env.STRIPE_WEBHOOK_SECRET = origWebhookSecret;
    process.env.PAYMENTS_MOCK = origPayMock;
    for (const id of createdOrderIds.splice(0)) {
      await fs.rm(resolveSafeStoragePath(`orders/${id}`), { recursive: true, force: true }).catch(() => {});
    }
  });

  it("validates slip magic bytes, approves once (rejecting double-approve with 409), and enforces I1", async () => {
    const buyer = await mkSession("buyer@example.com", "USER");
    const other = await mkSession("other@example.com", "USER");
    const admin = await mkSession("admin@alice.local", "ADMIN");

    const buyerHeaders = {
      Cookie: `${SESSION_COOKIE}=${buyer.sid}; ${CSRF_COOKIE}=${CSRF}`,
      [CSRF_HEADER]: CSRF,
    };
    const adminHeaders = {
      Cookie: `${SESSION_COOKIE}=${admin.sid}; ${CSRF_COOKIE}=${CSRF}`,
      [CSRF_HEADER]: CSRF,
      "Content-Type": "application/json",
    };

    // Public catalog checks
    const pRes = await plansGET();
    expect(pRes.status).toBe(200);
    expect((await pRes.json()).plans.length).toBeGreaterThanOrEqual(4);

    const cfgRes = await payConfigGET();
    expect(cfgRes.status).toBe(200);
    const cfgJson = await cfgRes.json();
    expect(cfgJson.kpay.qrDataUrl).toContain("data:image/svg+xml;base64,");
    expect(cfgJson.ayapay.qrDataUrl).toContain("data:image/svg+xml;base64,");
    expect(cfgJson.mmqr.qrDataUrl).toContain("data:image/svg+xml;base64,");
    expect(cfgJson.wavemoney.qrDataUrl).toContain("data:image/svg+xml;base64,");

    // 1. Create order (ignores any client-supplied amountMinor!)
    const createRes = await ordersPOST(
      new NextRequest("http://localhost:3000/api/orders", {
        method: "POST",
        headers: { ...buyerHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({
          planId: "standard",
          method: "MMQR",
          currency: "MMK",
          amountMinor: 1, // ignored per N3
        }),
      }),
    );
    expect(createRes.status).toBe(201);
    const { order } = (await createRes.json()) as {
      order: { id: string; amountMinor: number; status: string; qrDataUrl: string };
    };
    createdOrderIds.push(order.id);
    expect(order.amountMinor).toBe(12000);
    expect(order.status).toBe("PENDING");
    expect(order.qrDataUrl).toContain("data:image/svg+xml;base64,");

    // 2. Spoofed non-image slip rejected (415 SOURCE_UNSUPPORTED)
    const badForm = new FormData();
    badForm.append("file", new File([Buffer.from("MZ-NOT-IMAGE")], "slip.png", { type: "image/png" }));
    badForm.append("reference", "TX123");
    badForm.append("senderName", "Aye Aye");
    const badProofRes = await proofPOST(
      new NextRequest(`http://localhost:3000/api/orders/${order.id}/proof`, {
        method: "POST",
        headers: buyerHeaders,
        body: badForm,
      }),
      { params: Promise.resolve({ id: order.id }) },
    );
    expect(badProofRes.status).toBe(415);

    // 3. Valid PNG slip accepted -> PROOF_UPLOADED
    const goodForm = new FormData();
    goodForm.append("file", new File([pngBytes()], "slip.png", { type: "image/png" }));
    goodForm.append("reference", "KPAY-998877");
    goodForm.append("senderName", "Aye Aye");
    const goodProofRes = await proofPOST(
      new NextRequest(`http://localhost:3000/api/orders/${order.id}/proof`, {
        method: "POST",
        headers: buyerHeaders,
        body: goodForm,
      }),
      { params: Promise.resolve({ id: order.id }) },
    );
    expect(goodProofRes.status).toBe(200);
    expect((await goodProofRes.json()).order.status).toBe("PROOF_UPLOADED");

    // Other user cannot inspect buyer's proof (404 ORDER_NOT_FOUND)
    const stolenProof = await proofGET(
      new NextRequest(`http://localhost:3000/api/orders/${order.id}/proof`, {
        headers: { Cookie: `${SESSION_COOKIE}=${other.sid}` },
      }),
      { params: Promise.resolve({ id: order.id }) },
    );
    expect(stolenProof.status).toBe(404);

    // Admin sees order & views slip
    const adminList = await adminOrdersGET(
      new NextRequest("http://localhost:3000/api/admin/orders?status=PROOF_UPLOADED", {
        headers: adminHeaders,
      }),
    );
    expect(adminList.status).toBe(200);
    expect((await adminList.json()).items).toHaveLength(1);

    const adminProof = await proofGET(
      new NextRequest(`http://localhost:3000/api/orders/${order.id}/proof`, {
        headers: { Cookie: `${SESSION_COOKIE}=${admin.sid}` },
      }),
      { params: Promise.resolve({ id: order.id }) },
    );
    expect(adminProof.status).toBe(200);

    // 4. First approval adds 90 credits ONCE
    const approve1 = await adminOrderResolvePOST(
      new NextRequest(`http://localhost:3000/api/admin/orders/${order.id}/resolve`, {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({ action: "approve", note: "Slip verified" }),
      }),
      { params: Promise.resolve({ id: order.id }) },
    );
    expect(approve1.status).toBe(200);
    const res1 = await approve1.json();
    expect(res1.creditsAdded).toBe(90);
    expect(res1.balanceAfter).toBe(90);

    // 5. Second approval blocked (409 ORDER_ALREADY_RESOLVED) & credits stay 90 (Q13)
    const approve2 = await adminOrderResolvePOST(
      new NextRequest(`http://localhost:3000/api/admin/orders/${order.id}/resolve`, {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({ action: "approve", note: "Duplicate click" }),
      }),
      { params: Promise.resolve({ id: order.id }) },
    );
    expect(approve2.status).toBe(409);
    expect((await approve2.json()).code).toBe("ORDER_ALREADY_RESOLVED");

    const updatedBuyer = await mockPrisma.user.findUnique({ where: { id: buyer.user.id } });
    expect(updatedBuyer?.credits).toBe(90);
    expect(updatedBuyer?.planId).toBe("standard");

    const ledgerRows = await mockPrisma.ledgerEntry.findMany({ where: { userId: buyer.user.id } });
    expect(ledgerRows).toHaveLength(1);
    expect(ledgerRows[0]?.amount).toBe(90);
  });

  it("rejects order with required note and adds zero credits (I4)", async () => {
    const buyer = await mkSession("rej@example.com", "USER");
    const admin = await mkSession("admin2@alice.local", "ADMIN");
    const buyerHeaders = {
      Cookie: `${SESSION_COOKIE}=${buyer.sid}; ${CSRF_COOKIE}=${CSRF}`,
      [CSRF_HEADER]: CSRF,
      "Content-Type": "application/json",
    };
    const adminHeaders = {
      Cookie: `${SESSION_COOKIE}=${admin.sid}; ${CSRF_COOKIE}=${CSRF}`,
      [CSRF_HEADER]: CSRF,
      "Content-Type": "application/json",
    };

    const createRes = await ordersPOST(
      new NextRequest("http://localhost:3000/api/orders", {
        method: "POST",
        headers: buyerHeaders,
        body: JSON.stringify({ planId: "starter", method: "AYAPAY", currency: "MMK" }),
      }),
    );
    const { order } = (await createRes.json()) as { order: { id: string } };

    // Reject without note -> 400
    const noNote = await adminOrderResolvePOST(
      new NextRequest(`http://localhost:3000/api/admin/orders/${order.id}/resolve`, {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({ action: "reject", note: "" }),
      }),
      { params: Promise.resolve({ id: order.id }) },
    );
    expect(noNote.status).toBe(400);

    // Reject with note -> REJECTED + 0 credits
    const rej = await adminOrderResolvePOST(
      new NextRequest(`http://localhost:3000/api/admin/orders/${order.id}/resolve`, {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({ action: "reject", note: "Unreadable screenshot" }),
      }),
      { params: Promise.resolve({ id: order.id }) },
    );
    expect(rej.status).toBe(200);
    expect((await rej.json()).creditsAdded).toBe(0);

    const dbBuyer = await mockPrisma.user.findUnique({ where: { id: buyer.user.id } });
    expect(dbBuyer?.credits).toBe(0);
    expect((await mockPrisma.ledgerEntry.findMany({ where: { userId: buyer.user.id } }))).toHaveLength(0);

    // Buyer sees rejected order in /api/orders
    const listRes = await ordersGET(
      new NextRequest("http://localhost:3000/api/orders", { headers: buyerHeaders }),
    );
    expect((await listRes.json()).items[0].status).toBe("REJECTED");
  });

  it("handles Stripe webhook replay idempotently (Q14) and guards card-mock by PAYMENTS_MOCK", async () => {
    const buyer = await mkSession("stripe@example.com", "USER");
    const admin = await mkSession("admin3@alice.local", "ADMIN");

    const buyerHeaders = {
      Cookie: `${SESSION_COOKIE}=${buyer.sid}; ${CSRF_COOKIE}=${CSRF}`,
      [CSRF_HEADER]: CSRF,
      "Content-Type": "application/json",
    };
    const adminHeaders = {
      Cookie: `${SESSION_COOKIE}=${admin.sid}; ${CSRF_COOKIE}=${CSRF}`,
      [CSRF_HEADER]: CSRF,
      "Content-Type": "application/json",
    };

    // Enable Stripe method via admin payment-config endpoint
    const enableRes = await adminPaymentConfigPUT(
      new NextRequest("http://localhost:3000/api/admin/payment-config/stripe", {
        method: "PUT",
        headers: adminHeaders,
        body: JSON.stringify({ enabled: true }),
      }),
      { params: Promise.resolve({ method: "stripe" }) },
    );
    expect(enableRes.status).toBe(200);

    const ordRes = await ordersPOST(
      new NextRequest("http://localhost:3000/api/orders", {
        method: "POST",
        headers: buyerHeaders,
        body: JSON.stringify({ planId: "studio", method: "STRIPE", currency: "USD" }),
      }),
    );
    expect(ordRes.status).toBe(201);
    const { order } = (await ordRes.json()) as { order: { id: string; amountMinor: number } };
    expect(order.amountMinor).toBe(1100); // $11 = 1100 cents

    // card-mock blocked when PAYMENTS_MOCK=false
    const mockBlocked = await cardMockPOST(
      new NextRequest(`http://localhost:3000/api/orders/${order.id}/card-mock`, {
        method: "POST",
        headers: buyerHeaders,
      }),
      { params: Promise.resolve({ id: order.id }) },
    );
    expect(mockBlocked.status).toBe(503);

    // Stripe webhook signed payload delivered twice (replay) -> credits 240 ONCE ONLY
    process.env.STRIPE_WEBHOOK_SECRET = "whsec_m5_replay_secret";
    const evtBody = JSON.stringify({
      id: "evt_stripe_001",
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_test_001",
          metadata: { orderId: order.id },
        },
      },
    });
    const ts = Math.floor(Date.now() / 1000);
    const sig = createHmac("sha256", process.env.STRIPE_WEBHOOK_SECRET)
      .update(`${ts}.${evtBody}`)
      .digest("hex");

    // Bad signature rejected (403)
    const badSig = await stripeWebhookPOST(
      new NextRequest("http://localhost:3000/api/webhooks/stripe", {
        method: "POST",
        headers: { "stripe-signature": `t=${ts},v1=0000` },
        body: evtBody,
      }),
    );
    expect(badSig.status).toBe(403);

    // First delivery -> creditsAdded: 240
    const wh1 = await stripeWebhookPOST(
      new NextRequest("http://localhost:3000/api/webhooks/stripe", {
        method: "POST",
        headers: { "stripe-signature": `t=${ts},v1=${sig}` },
        body: evtBody,
      }),
    );
    expect(wh1.status).toBe(200);
    const j1 = await wh1.json();
    expect(j1.creditsAdded).toBe(240);
    expect(j1.alreadyResolved).toBe(false);

    // Replay delivery -> alreadyResolved: true, creditsAdded: 0
    const wh2 = await stripeWebhookPOST(
      new NextRequest("http://localhost:3000/api/webhooks/stripe", {
        method: "POST",
        headers: { "stripe-signature": `t=${ts},v1=${sig}` },
        body: evtBody,
      }),
    );
    expect(wh2.status).toBe(200);
    const j2 = await wh2.json();
    expect(j2.alreadyResolved).toBe(true);
    expect(j2.creditsAdded).toBe(0);

    const dbBuyer = await mockPrisma.user.findUnique({ where: { id: buyer.user.id } });
    expect(dbBuyer?.credits).toBe(240);

    // Separate order with PAYMENTS_MOCK=true completes once and ignores second mock call
    process.env.PAYMENTS_MOCK = "true";
    const ord2Res = await ordersPOST(
      new NextRequest("http://localhost:3000/api/orders", {
        method: "POST",
        headers: buyerHeaders,
        body: JSON.stringify({ planId: "starter", method: "KPAY", currency: "MMK" }),
      }),
    );
    const { order: ord2 } = (await ord2Res.json()) as { order: { id: string } };

    const mockOk = await cardMockPOST(
      new NextRequest(`http://localhost:3000/api/orders/${ord2.id}/card-mock`, {
        method: "POST",
        headers: buyerHeaders,
      }),
      { params: Promise.resolve({ id: ord2.id }) },
    );
    expect(mockOk.status).toBe(200);
    expect((await mockOk.json()).creditsAdded).toBe(30);

    const mockDup = await cardMockPOST(
      new NextRequest(`http://localhost:3000/api/orders/${ord2.id}/card-mock`, {
        method: "POST",
        headers: buyerHeaders,
      }),
      { params: Promise.resolve({ id: ord2.id }) },
    );
    expect(mockDup.status).toBe(200);
    expect((await mockDup.json()).alreadyResolved).toBe(true);

    const finalBuyer = await mockPrisma.user.findUnique({ where: { id: buyer.user.id } });
    expect(finalBuyer?.credits).toBe(270);
  });
});
