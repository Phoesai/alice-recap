import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@alice/db";
import { ApiError } from "@alice/core/errors";
import { requireAdmin } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { jsonError, parseJson } from "@/lib/http";
import { getPaymentSettings } from "@/lib/payments";

export const dynamic = "force-dynamic";

const VALID_METHODS = new Set(["kpay", "ayapay", "mmqr", "wavemoney", "wavepay", "stripe", "mock"]);

function normalizeMethodKey(raw: string): string {
  const lower = raw.toLowerCase();
  return lower === "wavepay" ? "wavemoney" : lower;
}

const manualPatchSchema = z.object({
  enabled: z.boolean().optional(),
  accountName: z.string().trim().max(120).optional(),
  phone: z.string().trim().max(60).optional(),
  qrPath: z.string().trim().max(800_000).nullable().optional(),
  mock: z.boolean().optional(),
});

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ method: string }> },
) {
  try {
    await requireAdmin(request);
    const { method } = await context.params;
    const rawKey = method.toLowerCase();
    if (!VALID_METHODS.has(rawKey)) {
      throw new ApiError("NOT_FOUND", "Unknown payment method.");
    }
    const key = normalizeMethodKey(rawKey);
    const cfg = await getPaymentSettings();
    const value =
      key === "mock"
        ? { mock: cfg.mock }
        : cfg[key as "kpay" | "ayapay" | "mmqr" | "wavemoney" | "stripe"];

    return NextResponse.json({ method: key, config: value }, { status: 200 });
  } catch (err) {
    return jsonError(err);
  }
}

export async function PUT(
  request: NextRequest,
  context: { params: Promise<{ method: string }> },
) {
  try {
    verifyCsrf(request);
    const admin = await requireAdmin(request);
    const { method } = await context.params;
    const rawKey = method.toLowerCase();
    if (!VALID_METHODS.has(rawKey)) {
      throw new ApiError("NOT_FOUND", "Unknown payment method.");
    }
    const key = normalizeMethodKey(rawKey);

    const body = await parseJson(request, manualPatchSchema);
    const current = await getPaymentSettings();

    if (key === "mock") {
      current.mock = Boolean(body.mock ?? body.enabled);
    } else if (key === "stripe") {
      current.stripe = { enabled: Boolean(body.enabled ?? current.stripe.enabled) };
    } else {
      const mKey = key as "kpay" | "ayapay" | "mmqr" | "wavemoney";
      current[mKey] = {
        enabled: body.enabled ?? current[mKey].enabled,
        accountName: body.accountName ?? current[mKey].accountName,
        phone: body.phone ?? current[mKey].phone,
        qrPath: body.qrPath !== undefined ? body.qrPath : current[mKey].qrPath,
      };
    }

    await prisma.setting.upsert({
      where: { key: "payments" },
      create: { key: "payments", value: current as object },
      update: { value: current as object },
    });

    await prisma.funnelEvent.create({
      data: {
        userId: admin.user.id,
        step: "audit:admin_payment_config",
        meta: { method: key },
      },
    });

    return NextResponse.json({ ok: true, payments: current }, { status: 200 });
  } catch (err) {
    return jsonError(err);
  }
}
