import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  buildPaymentQrSvgDataUrl,
  canResolveOrderStatus,
  computeOrderAmount,
  detectProofFormat,
  verifyStripeWebhookSignature,
} from "@alice/core/payments";

describe("@alice/core/payments", () => {
  it("computes server-authoritative prices for MMK and USD cents", () => {
    const plan = { priceMmk: 12000, priceUsd: 5 };
    expect(computeOrderAmount(plan, "MMK")).toEqual({
      currency: "MMK",
      amountMinor: 12000,
      amountMmk: 12000,
      amountThb: 0,
    });
    expect(computeOrderAmount(plan, "USD").amountMinor).toBe(500);
  });

  it("detects JPG, PNG, and PDF via magic bytes and rejects exe/text spoofs", () => {
    expect(detectProofFormat(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe("jpg");
    expect(
      detectProofFormat(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
    ).toBe("png");
    expect(detectProofFormat(Buffer.from("%PDF-1.7\n"))).toBe("pdf");
    expect(detectProofFormat(Buffer.from("MZfake-exe"))).toBeNull();
    expect(detectProofFormat(Buffer.from("<script>alert(1)</script>"))).toBeNull();
  });

  it("verifies Stripe webhook HMAC-SHA256 signatures and rejects expired/forged payloads", () => {
    const secret = "whsec_test_secret_123";
    const body = JSON.stringify({ id: "evt_1", type: "checkout.session.completed" });
    const ts = 1_700_000_000;
    const sigHex = createHmac("sha256", secret).update(`${ts}.${body}`).digest("hex");
    const hdr = `t=${ts},v1=${sigHex}`;

    expect(
      verifyStripeWebhookSignature({
        rawBody: body,
        signatureHeader: hdr,
        webhookSecret: secret,
        nowSeconds: ts + 60,
      }),
    ).toBe(true);

    // Tampered payload
    expect(
      verifyStripeWebhookSignature({
        rawBody: body.replace("evt_1", "evt_2"),
        signatureHeader: hdr,
        webhookSecret: secret,
        nowSeconds: ts + 60,
      }),
    ).toBe(false);

    // Replay outside tolerance (>300s)
    expect(
      verifyStripeWebhookSignature({
        rawBody: body,
        signatureHeader: hdr,
        webhookSecret: secret,
        nowSeconds: ts + 600,
      }),
    ).toBe(false);
  });

  it("guards resolvable order statuses and creates SVG QR data URLs", () => {
    expect(canResolveOrderStatus("PENDING")).toBe(true);
    expect(canResolveOrderStatus("PROOF_UPLOADED")).toBe(true);
    expect(canResolveOrderStatus("APPROVED")).toBe(false);
    expect(canResolveOrderStatus("REJECTED")).toBe(false);

    const qr = buildPaymentQrSvgDataUrl({
      method: "KPAY",
      accountName: "ALICE",
      phone: "0912345678",
      amountLabel: "12,000 MMK",
    });
    expect(qr.startsWith("data:image/svg+xml;base64,")).toBe(true);
    for (const method of ["AYAPAY", "MMQR", "WAVEPAY"] as const) {
      const mqr = buildPaymentQrSvgDataUrl({
        method,
        accountName: "ALICE",
        phone: "0912345678",
      });
      expect(mqr.startsWith("data:image/svg+xml;base64,")).toBe(true);
    }
  });
});
