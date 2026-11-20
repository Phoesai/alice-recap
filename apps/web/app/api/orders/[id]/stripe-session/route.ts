import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@alice/db";
import { ApiError } from "@alice/core/errors";
import { canResolveOrderStatus } from "@alice/core/payments";
import { requireAuth } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { env } from "@/lib/env";
import { jsonError } from "@/lib/http";
import { getPaymentSettings } from "@/lib/payments";

export const dynamic = "force-dynamic";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    verifyCsrf(request);
    const ctx = await requireAuth(request);
    const { id } = await context.params;

    const order = await prisma.order.findUnique({ where: { id } });
    if (!order || order.userId !== ctx.user.id) {
      throw new ApiError("ORDER_NOT_FOUND", "Order not found.");
    }
    if (!canResolveOrderStatus(order.status)) {
      throw new ApiError("ORDER_ALREADY_RESOLVED", "Order was already resolved.");
    }

    const payCfg = await getPaymentSettings();
    const stripeKey = env().STRIPE_SECRET_KEY;
    if (!payCfg.stripe.enabled || !stripeKey) {
      throw new ApiError("PAYMENTS_DISABLED", "Stripe checkout is not enabled.");
    }

    const plan = await prisma.plan.findUnique({ where: { id: order.planId } });
    if (!plan) {
      throw new ApiError("VALIDATION_FAILED", "Plan not found.");
    }

    const appUrl = env().APP_URL.replace(/\/$/, "");
    const form = new URLSearchParams({
      mode: "payment",
      success_url: `${appUrl}/wallet?paid=1&order=${encodeURIComponent(order.id)}`,
      cancel_url: `${appUrl}/plans?cancelled=1`,
      "line_items[0][price_data][currency]": order.currency.toLowerCase(),
      "line_items[0][price_data][product_data][name]": `ALICE Recap ${plan.id} (${plan.credits} credits)`,
      "line_items[0][price_data][unit_amount]": String(order.amountMinor),
      "line_items[0][quantity]": "1",
      "metadata[orderId]": order.id,
      "metadata[userId]": ctx.user.id,
    });

    const stripeRes = await fetch("https://api.stripe.com/v1/checkout/sessions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${stripeKey}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: form.toString(),
    });

    const data = (await stripeRes.json().catch(() => ({}))) as {
      id?: string;
      url?: string;
      error?: { message?: string };
    };
    if (!stripeRes.ok || !data.id || !data.url) {
      throw new ApiError("PAYMENTS_DISABLED", data.error?.message ?? "Stripe session creation failed.");
    }

    await prisma.order.update({
      where: { id: order.id },
      data: { stripeSessionId: data.id },
    });

    return NextResponse.json(
      { url: data.url, sessionId: data.id },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}
