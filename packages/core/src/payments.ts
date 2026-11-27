import { createHmac, timingSafeEqual } from "node:crypto";

export type CurrencyCode = "MMK" | "USD";
export type PayMethodCode = "KPAY" | "AYAPAY" | "MMQR" | "WAVEPAY" | "STRIPE";

export const MYANMAR_PAY_METHODS = ["KPAY", "AYAPAY", "MMQR", "WAVEPAY"] as const;

export const MAX_PROOF_BYTES = 5 * 1024 * 1024; // 5 MB (§13.3)

export type ProofFormat = "jpg" | "png" | "pdf";
export type ImageUploadFormat = "jpg" | "png" | "webp";

/** Inspects magic bytes of uploaded studio background/poster image (JPG, PNG, or WebP). */
export function detectImageUploadFormat(head: Buffer): ImageUploadFormat | null {
  if (head.length < 4) return null;
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) {
    return "jpg";
  }
  if (
    head.length >= 8 &&
    head[0] === 0x89 &&
    head[1] === 0x50 &&
    head[2] === 0x4e &&
    head[3] === 0x47 &&
    head[4] === 0x0d &&
    head[5] === 0x0a &&
    head[6] === 0x1a &&
    head[7] === 0x0a
  ) {
    return "png";
  }
  if (
    head.length >= 12 &&
    head.subarray(0, 4).toString("ascii") === "RIFF" &&
    head.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "webp";
  }
  return null;
}

/** Inspects magic bytes of uploaded payment slip — never trusts filename/MIME (plan §13.3). */
export function detectProofFormat(head: Buffer): ProofFormat | null {
  if (head.length < 4) return null;
  // JPEG: FF D8 FF
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) {
    return "jpg";
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    head.length >= 8 &&
    head[0] === 0x89 &&
    head[1] === 0x50 &&
    head[2] === 0x4e &&
    head[3] === 0x47 &&
    head[4] === 0x0d &&
    head[5] === 0x0a &&
    head[6] === 0x1a &&
    head[7] === 0x0a
  ) {
    return "png";
  }
  // PDF: %PDF-
  if (head.subarray(0, 5).toString("ascii") === "%PDF-") {
    return "pdf";
  }
  return null;
}

/** Computes server-authoritative order amount in minor units from the Plan table (N3). */
export function computeOrderAmount(
  plan: { priceMmk: number; priceUsd: number; priceThb?: number },
  currency: CurrencyCode,
): { currency: CurrencyCode; amountMinor: number; amountMmk: number; amountThb: number } {
  const amountMmk = Math.max(0, Math.round(plan.priceMmk));
  const amountUsdCents = Math.max(0, Math.round(plan.priceUsd * 100));

  switch (currency) {
    case "MMK":
      return { currency, amountMinor: amountMmk, amountMmk, amountThb: 0 };
    case "USD":
      return { currency, amountMinor: amountUsdCents, amountMmk, amountThb: 0 };
  }
}

export function canResolveOrderStatus(status: string): boolean {
  return status === "PENDING" || status === "PROOF_UPLOADED";
}

/** Verifies Stripe webhook `Stripe-Signature` header (`t=<ts>,v1=<hex>`) with constant-time compare. */
export function verifyStripeWebhookSignature(params: {
  rawBody: string | Buffer;
  signatureHeader: string | null;
  webhookSecret: string;
  nowSeconds?: number;
  toleranceSeconds?: number;
}): boolean {
  const { rawBody, signatureHeader, webhookSecret } = params;
  if (!signatureHeader || !webhookSecret) return false;

  let timestamp = "";
  const v1Sigs: string[] = [];
  for (const part of signatureHeader.split(",")) {
    const [k, v] = part.trim().split("=");
    if (k === "t" && v) timestamp = v;
    if (k === "v1" && v) v1Sigs.push(v);
  }
  if (!timestamp || v1Sigs.length === 0) return false;

  const tsNum = Number.parseInt(timestamp, 10);
  if (!Number.isFinite(tsNum)) return false;

  const now = params.nowSeconds ?? Math.floor(Date.now() / 1000);
  const tolerance = params.toleranceSeconds ?? 300;
  if (Math.abs(now - tsNum) > tolerance) return false;

  const payload = Buffer.isBuffer(rawBody) ? rawBody.toString("utf8") : rawBody;
  const expectedHex = createHmac("sha256", webhookSecret)
    .update(`${timestamp}.${payload}`)
    .digest("hex");
  const expectedBuf = Buffer.from(expectedHex, "utf8");

  return v1Sigs.some((sig) => {
    const sigBuf = Buffer.from(sig, "utf8");
    return sigBuf.length === expectedBuf.length && timingSafeEqual(sigBuf, expectedBuf);
  });
}

export function buildPaymentQrSvgDataUrl(opts: {
  method: PayMethodCode;
  accountName: string;
  phone: string;
  amountLabel?: string;
}): string {
  const title =
    opts.method === "KPAY"
      ? "KBZPay"
      : opts.method === "AYAPAY"
        ? "AYA Pay"
        : opts.method === "MMQR"
          ? "MMQR"
          : opts.method === "WAVEPAY"
            ? "Wave Money"
            : "Card";
  const badgeColor =
    opts.method === "KPAY"
      ? "#0f52ba"
      : opts.method === "AYAPAY"
        ? "#c8102e"
        : opts.method === "MMQR"
          ? "#0f766e"
          : opts.method === "WAVEPAY"
            ? "#d97706"
            : "#e11d48";

  const safe = (s: string) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").slice(0, 40);

  const svg = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="220" height="220" viewBox="0 0 220 220">',
    '<rect width="220" height="220" rx="14" fill="#ffffff"/>',
    '<rect x="18" y="18" width="44" height="44" rx="4" fill="#111827"/>',
    '<rect x="25" y="25" width="30" height="30" fill="#ffffff"/>',
    '<rect x="32" y="32" width="16" height="16" fill="#111827"/>',
    '<rect x="158" y="18" width="44" height="44" rx="4" fill="#111827"/>',
    '<rect x="165" y="25" width="30" height="30" fill="#ffffff"/>',
    '<rect x="172" y="32" width="16" height="16" fill="#111827"/>',
    '<rect x="18" y="158" width="44" height="44" rx="4" fill="#111827"/>',
    '<rect x="25" y="165" width="30" height="30" fill="#ffffff"/>',
    '<rect x="32" y="172" width="16" height="16" fill="#111827"/>',
    `<rect x="82" y="76" width="56" height="56" rx="8" fill="${badgeColor}"/>`,
    `<text x="110" y="109" font-family="sans-serif" font-size="11" font-weight="bold" fill="#ffffff" text-anchor="middle">${safe(title)}</text>`,
    `<text x="110" y="154" font-family="monospace" font-size="11" fill="#111827" text-anchor="middle">${safe(opts.phone || "Configure in Admin")}</text>`,
    `<text x="110" y="172" font-family="sans-serif" font-size="10" fill="#374151" text-anchor="middle">${safe(opts.accountName || "ALICE Recap")}</text>`,
    opts.amountLabel
      ? `<text x="110" y="196" font-family="sans-serif" font-size="11" font-weight="bold" fill="#be123c" text-anchor="middle">${safe(opts.amountLabel)}</text>`
      : "",
    "</svg>",
  ].join("");

  return `data:image/svg+xml;base64,${Buffer.from(svg, "utf8").toString("base64")}`;
}
