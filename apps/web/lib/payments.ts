import { randomUUID } from "node:crypto";
import { prisma } from "@alice/db";
import { ApiError } from "@alice/core/errors";
import {
  buildPaymentQrSvgDataUrl,
  canResolveOrderStatus,
  computeOrderAmount,
  type CurrencyCode,
  type PayMethodCode,
} from "@alice/core/payments";
import { env } from "@/lib/env";

export type ManualPayConfig = {
  enabled: boolean;
  qrPath: string | null;
  accountName: string;
  phone: string;
};

export type PaymentSettings = {
  kpay: ManualPayConfig;
  ayapay: ManualPayConfig;
  mmqr: ManualPayConfig;
  wavemoney: ManualPayConfig;
  stripe: { enabled: boolean };
  mock: boolean;
};

export type PricingSettings = {
  creditsPerMinute: number;
  freeJobsPerDay: number;
};

const DEFAULT_PAYMENTS: PaymentSettings = {
  kpay: { enabled: true, qrPath: null, accountName: "ALICE Studio", phone: "09-000-000-000" },
  ayapay: { enabled: true, qrPath: null, accountName: "ALICE Studio", phone: "09-000-000-000" },
  mmqr: { enabled: true, qrPath: null, accountName: "ALICE Studio", phone: "MMQR Merchant" },
  wavemoney: { enabled: true, qrPath: null, accountName: "ALICE Studio", phone: "09-000-000-000" },
  stripe: { enabled: false },
  mock: false,
};

const DEFAULT_PRICING: PricingSettings = {
  creditsPerMinute: 1,
  freeJobsPerDay: 3,
};

export async function getPaymentSettings(): Promise<PaymentSettings> {
  const row = await prisma.setting.findUnique({ where: { key: "payments" } });
  const raw = (row?.value ?? {}) as Record<string, unknown>;
  const legacyWave = (raw.wavemoney ?? raw.wavepay ?? {}) as Partial<ManualPayConfig>;
  return {
    kpay: { ...DEFAULT_PAYMENTS.kpay, ...((raw.kpay as Partial<ManualPayConfig>) ?? {}) },
    ayapay: { ...DEFAULT_PAYMENTS.ayapay, ...((raw.ayapay as Partial<ManualPayConfig>) ?? {}) },
    mmqr: { ...DEFAULT_PAYMENTS.mmqr, ...((raw.mmqr as Partial<ManualPayConfig>) ?? {}) },
    wavemoney: { ...DEFAULT_PAYMENTS.wavemoney, ...legacyWave },
    stripe: { ...DEFAULT_PAYMENTS.stripe, ...((raw.stripe as { enabled?: boolean }) ?? {}) },
    mock: Boolean(raw.mock) || env().PAYMENTS_MOCK,
  };
}

export async function getPricingSettings(): Promise<PricingSettings> {
  const row = await prisma.setting.findUnique({ where: { key: "pricing" } });
  const val = (row?.value ?? {}) as Partial<PricingSettings>;
  return {
    creditsPerMinute: Number(val.creditsPerMinute ?? env().CREDITS_PER_MINUTE ?? DEFAULT_PRICING.creditsPerMinute),
    freeJobsPerDay: Number(val.freeJobsPerDay ?? env().FREE_JOBS_PER_DAY ?? DEFAULT_PRICING.freeJobsPerDay),
  };
}

export function buildPublicPaymentConfig(cfg: PaymentSettings, amountLabel?: string) {
  const mk = (method: "KPAY" | "AYAPAY" | "MMQR" | "WAVEPAY", c: ManualPayConfig) => ({
    enabled: c.enabled,
    accountName: c.accountName,
    phone: c.phone,
    qrPath: c.qrPath,
    qrDataUrl:
      c.qrPath && c.qrPath.startsWith("data:")
        ? c.qrPath
        : buildPaymentQrSvgDataUrl({
            method,
            accountName: c.accountName,
            phone: c.phone,
            amountLabel,
          }),
  });

  return {
    kpay: mk("KPAY", cfg.kpay),
    ayapay: mk("AYAPAY", cfg.ayapay),
    mmqr: mk("MMQR", cfg.mmqr),
    wavemoney: mk("WAVEPAY", cfg.wavemoney),
    stripe: { enabled: cfg.stripe.enabled },
    mock: cfg.mock,
  };
}

export function isMethodEnabled(cfg: PaymentSettings, method: PayMethodCode): boolean {
  switch (method) {
    case "KPAY":
      return cfg.kpay.enabled;
    case "AYAPAY":
      return cfg.ayapay.enabled;
    case "MMQR":
      return cfg.mmqr.enabled;
    case "WAVEPAY":
      return cfg.wavemoney.enabled;
    case "STRIPE":
      return cfg.stripe.enabled;
  }
}

export function methodInstructions(
  method: PayMethodCode,
  cfg: PaymentSettings,
  order: { amountMinor: number; currency: string; id: string },
) {
  const publicCfg = buildPublicPaymentConfig(cfg, `${order.amountMinor} ${order.currency}`);
  if (method === "KPAY") {
    return {
      qrDataUrl: publicCfg.kpay.qrDataUrl,
      accountName: publicCfg.kpay.accountName,
      phone: publicCfg.kpay.phone,
      instructions: `Transfer ${order.amountMinor} ${order.currency} via KBZPay and upload screenshot with reference.`,
    };
  }
  if (method === "AYAPAY") {
    return {
      qrDataUrl: publicCfg.ayapay.qrDataUrl,
      accountName: publicCfg.ayapay.accountName,
      phone: publicCfg.ayapay.phone,
      instructions: `Transfer ${order.amountMinor} ${order.currency} via AYA Pay and upload screenshot with reference.`,
    };
  }
  if (method === "MMQR") {
    return {
      qrDataUrl: publicCfg.mmqr.qrDataUrl,
      accountName: publicCfg.mmqr.accountName,
      phone: publicCfg.mmqr.phone,
      instructions: `Scan MMQR to pay ${order.amountMinor} ${order.currency} and upload slip screenshot.`,
    };
  }
  if (method === "WAVEPAY") {
    return {
      qrDataUrl: publicCfg.wavemoney.qrDataUrl,
      accountName: publicCfg.wavemoney.accountName,
      phone: publicCfg.wavemoney.phone,
      instructions: `Transfer ${order.amountMinor} ${order.currency} via Wave Money and upload screenshot with reference.`,
    };
  }
  return {
    qrDataUrl: null,
    accountName: "Stripe",
    phone: "",
    instructions: "Complete card checkout via Stripe.",
  };
}

export async function createOrderForUser(params: {
  userId: string;
  planId: string;
  method: PayMethodCode;
  currency: CurrencyCode;
}) {
  const [plan, payCfg] = await Promise.all([
    prisma.plan.findUnique({ where: { id: params.planId } }),
    getPaymentSettings(),
  ]);

  if (!plan || !plan.active || plan.id === "free" || plan.credits <= 0) {
    throw new ApiError("VALIDATION_FAILED", "Selected plan is not available for purchase.");
  }

  if (!isMethodEnabled(payCfg, params.method)) {
    throw new ApiError("PAYMENTS_DISABLED", "This payment method is currently disabled.");
  }

  const amounts = computeOrderAmount(plan, params.currency);

  const order = await prisma.order.create({
    data: {
      userId: params.userId,
      planId: plan.id,
      amountMmk: amounts.amountMmk,
      amountThb: amounts.amountThb,
      currency: amounts.currency,
      amountMinor: amounts.amountMinor,
      method: params.method,
      status: "PENDING",
    },
  });

  await prisma.funnelEvent.create({
    data: {
      userId: params.userId,
      step: "order_created",
      meta: { orderId: order.id, planId: plan.id, method: params.method, currency: amounts.currency },
    },
  });

  const extra = methodInstructions(params.method, payCfg, order);
  return { order, plan, ...extra };
}

export async function resolveOrderByAdmin(params: {
  orderId: string;
  adminId: string;
  action: "approve" | "reject";
  note: string;
}) {
  const noteTrimmed = params.note.trim();
  if (params.action === "reject" && !noteTrimmed) {
    throw new ApiError("VALIDATION_FAILED", "Rejection note is required.");
  }

  return prisma.$transaction(async (tx) => {
    const existing = await tx.order.findUnique({ where: { id: params.orderId } });
    if (!existing) {
      throw new ApiError("ORDER_NOT_FOUND", "Order not found.");
    }
    if (!canResolveOrderStatus(existing.status)) {
      throw new ApiError("ORDER_ALREADY_RESOLVED", "This order was already resolved.");
    }

    const targetStatus = params.action === "approve" ? "APPROVED" : "REJECTED";
    const claimed = await tx.order.updateMany({
      where: {
        id: existing.id,
        status: { in: ["PENDING", "PROOF_UPLOADED"] },
      },
      data: {
        status: targetStatus,
        resolvedBy: params.adminId,
        resolvedAt: new Date(),
        note: noteTrimmed || (params.action === "approve" ? "Approved by admin" : "Rejected"),
      },
    });

    if (claimed.count === 0) {
      throw new ApiError("ORDER_ALREADY_RESOLVED", "This order was already resolved.");
    }

    let creditsAdded = 0;
    let newBalance: number | null = null;

    if (params.action === "approve") {
      const plan = await tx.plan.findUnique({ where: { id: existing.planId } });
      if (!plan || plan.credits <= 0) {
        throw new ApiError("VALIDATION_FAILED", "Order references an invalid plan.");
      }

      creditsAdded = plan.credits;
      const updatedUser = await tx.user.update({
        where: { id: existing.userId },
        data: {
          credits: { increment: creditsAdded },
          planId: plan.id,
          planSince: new Date(),
        },
      });
      newBalance = updatedUser.credits;

      await tx.ledgerEntry.create({
        data: {
          userId: existing.userId,
          type: "TOPUP",
          amount: creditsAdded,
          balanceAfter: updatedUser.credits,
          orderId: existing.id,
          idempotencyKey: `topup:${existing.id}`,
          note: `Order ${existing.id} (${existing.method} · ${plan.id}) approved`,
        },
      });

      await tx.funnelEvent.create({
        data: {
          userId: existing.userId,
          step: "order_paid",
          meta: { orderId: existing.id, planId: existing.planId, method: existing.method },
        },
      });
    }

    await tx.funnelEvent.create({
      data: {
        userId: params.adminId,
        step: `audit:order_${params.action}`,
        meta: {
          orderId: existing.id,
          targetUserId: existing.userId,
          planId: existing.planId,
          creditsAdded,
          note: noteTrimmed,
        },
      },
    });

    const updatedOrder = await tx.order.findUnique({ where: { id: existing.id } });
    return {
      order: updatedOrder,
      creditsAdded,
      balanceAfter: newBalance,
    };
  });
}

export async function completeOrderIdempotent(params: {
  orderId?: string;
  stripeSessionId?: string;
  actorId: string;
  source: "stripe" | "mock";
  note: string;
}) {
  return prisma.$transaction(async (tx) => {
    const order = params.orderId
      ? await tx.order.findUnique({ where: { id: params.orderId } })
      : params.stripeSessionId
        ? await tx.order.findUnique({ where: { stripeSessionId: params.stripeSessionId } })
        : null;

    if (!order) {
      throw new ApiError("ORDER_NOT_FOUND", "Order not found.");
    }

    if (order.status === "APPROVED") {
      return { order, alreadyResolved: true, creditsAdded: 0 };
    }

    if (!canResolveOrderStatus(order.status)) {
      throw new ApiError("ORDER_ALREADY_RESOLVED", "Order cannot be completed in its current state.");
    }

    const claimed = await tx.order.updateMany({
      where: {
        id: order.id,
        status: { in: ["PENDING", "PROOF_UPLOADED"] },
      },
      data: {
        status: "APPROVED",
        resolvedBy: params.actorId,
        resolvedAt: new Date(),
        note: params.note,
      },
    });

    if (claimed.count === 0) {
      return { order, alreadyResolved: true, creditsAdded: 0 };
    }

    const plan = await tx.plan.findUnique({ where: { id: order.planId } });
    if (!plan || plan.credits <= 0) {
      throw new ApiError("VALIDATION_FAILED", "Order plan has no credits.");
    }

    const updatedUser = await tx.user.update({
      where: { id: order.userId },
      data: {
        credits: { increment: plan.credits },
        planId: plan.id,
        planSince: new Date(),
      },
    });

    await tx.ledgerEntry.create({
      data: {
        userId: order.userId,
        type: "TOPUP",
        amount: plan.credits,
        balanceAfter: updatedUser.credits,
        orderId: order.id,
        idempotencyKey: `topup:${order.id}`,
        note: params.note,
      },
    });

    await tx.funnelEvent.create({
      data: {
        userId: order.userId,
        step: "order_paid",
        meta: {
          orderId: order.id,
          source: params.source,
          credits: plan.credits,
          stripeSessionId: params.stripeSessionId ?? null,
        },
      },
    });

    const refreshed = await tx.order.findUnique({ where: { id: order.id } });
    return { order: refreshed, alreadyResolved: false, creditsAdded: plan.credits };
  });
}

export async function adjustUserCreditsByAdmin(params: {
  targetUserId: string;
  adminId: string;
  amount: number;
  note: string;
}) {
  const note = params.note.trim();
  if (!note) {
    throw new ApiError("VALIDATION_FAILED", "Adjustment reason note is required.");
  }
  if (!Number.isInteger(params.amount) || params.amount === 0) {
    throw new ApiError("VALIDATION_FAILED", "Credit adjustment must be a non-zero integer.");
  }

  return prisma.$transaction(async (tx) => {
    const target = await tx.user.findUnique({ where: { id: params.targetUserId } });
    if (!target) {
      throw new ApiError("NOT_FOUND", "User not found.");
    }

    if (target.credits + params.amount < 0) {
      throw new ApiError("VALIDATION_FAILED", "Resulting credit balance cannot be negative.");
    }

    if (params.amount < 0) {
      const dec = await tx.user.updateMany({
        where: { id: target.id, credits: { gte: -params.amount } },
        data: { credits: { increment: params.amount } },
      });
      if (dec.count === 0) {
        throw new ApiError("VALIDATION_FAILED", "Resulting credit balance cannot be negative.");
      }
    } else {
      await tx.user.update({
        where: { id: target.id },
        data: { credits: { increment: params.amount } },
      });
    }

    const updated = await tx.user.findUnique({ where: { id: target.id } });
    const balanceAfter = updated?.credits ?? target.credits + params.amount;

    const entry = await tx.ledgerEntry.create({
      data: {
        userId: target.id,
        type: "ADMIN_ADJUST",
        amount: params.amount,
        balanceAfter,
        idempotencyKey: `adj:${randomUUID()}`,
        note: `[admin:${params.adminId}] ${note}`,
      },
    });

    await tx.funnelEvent.create({
      data: {
        userId: params.adminId,
        step: "audit:admin_credit_adjust",
        meta: { targetUserId: target.id, amount: params.amount, balanceAfter, note },
      },
    });

    return { userId: target.id, balanceAfter, entry };
  });
}
