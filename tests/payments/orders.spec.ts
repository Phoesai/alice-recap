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

import { POST as ordersPOST } from "@/app/api/orders/route";
import { POST as proofPOST } from "@/app/api/orders/[id]/proof/route";
import { POST as cardMockPOST } from "@/app/api/orders/[id]/card-mock/route";
import { POST as stripeSessionPOST } from "@/app/api/orders/[id]/stripe-session/route";
import { POST as stripeWebhookPOST } from "@/app/api/webhooks/stripe/route";
import { POST as adminOrderResolvePOST } from "@/app/api/admin/orders/[id]/resolve/route";
import { CSRF_COOKIE, CSRF_HEADER, SESSION_COOKIE } from "@/lib/session";

const CSRF = "abcdef1234567890abcdef1234567890";
const RETIRED_BODY = {
  error: "LEGACY_CREDITS_RETIRED",
  message: "Credit packs and Stripe checkout are retired; accounts use 30-Day or Lifetime BYOK licenses.",
};

async function expectRetired(response: Response) {
  expect(response.status).toBe(410);
  expect(await response.json()).toEqual(RETIRED_BODY);
}

async function createAdminSession() {
  const user = await mockPrisma.user.create({
    data: {
      email: "legacy-admin@example.com",
      passwordHash: await hashPassword("Password123!"),
      role: "ADMIN",
      planId: "studio",
    },
  });
  const sid = createHash("sha256").update(user.id).digest("hex");
  await mockPrisma.session.create({
    data: {
      id: sid,
      userId: user.id,
      ip: "127.0.0.1",
      userAgent: "vitest",
      expiresAt: new Date(Date.now() + 60_000),
    },
  });
  return sid;
}

describe("retired credit-pack and Stripe endpoints", () => {
  beforeEach(() => {
    mockPrisma.__reset();
  });

  it("returns the stable 410 contract for credit order creation, proof upload, mock pay, checkout, and webhook", async () => {
    const orderCreate = await ordersPOST(
      new NextRequest("http://localhost:3000/api/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ planId: "starter", method: "STRIPE", currency: "USD" }),
      }),
    );
    await expectRetired(orderCreate);

    const proof = await proofPOST(
      new NextRequest("http://localhost:3000/api/orders/legacy-order/proof", {
        method: "POST",
        body: new FormData(),
      }),
      { params: Promise.resolve({ id: "legacy-order" }) },
    );
    await expectRetired(proof);

    const mockPay = await cardMockPOST(
      new NextRequest("http://localhost:3000/api/orders/legacy-order/card-mock", { method: "POST" }),
      { params: Promise.resolve({ id: "legacy-order" }) },
    );
    await expectRetired(mockPay);

    const stripeSession = await stripeSessionPOST(
      new NextRequest("http://localhost:3000/api/orders/legacy-order/stripe-session", { method: "POST" }),
      { params: Promise.resolve({ id: "legacy-order" }) },
    );
    await expectRetired(stripeSession);

    const webhook = await stripeWebhookPOST(
      new NextRequest("http://localhost:3000/api/webhooks/stripe", {
        method: "POST",
        headers: { "stripe-signature": "invalid" },
        body: "not a Stripe event",
      }),
    );
    await expectRetired(webhook);

    expect(await mockPrisma.order.count()).toBe(0);
    expect(await mockPrisma.ledgerEntry.count()).toBe(0);
  });

  it("requires an admin session and CSRF before returning 410 for retired manual fulfillment", async () => {
    const adminSession = await createAdminSession();
    const response = await adminOrderResolvePOST(
      new NextRequest("http://localhost:3000/api/admin/orders/legacy-order/resolve", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `${SESSION_COOKIE}=${adminSession}; ${CSRF_COOKIE}=${CSRF}`,
          [CSRF_HEADER]: CSRF,
        },
        body: JSON.stringify({ action: "approve", note: "legacy" }),
      }),
      { params: Promise.resolve({ id: "legacy-order" }) },
    );
    await expectRetired(response);
    expect(await mockPrisma.ledgerEntry.count()).toBe(0);
  });
});
