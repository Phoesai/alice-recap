import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@alice/db";
import { ApiError } from "@alice/core/errors";
import { requireAuth } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { env } from "@/lib/env";
import { jsonError } from "@/lib/http";
import { completeOrderIdempotent, getPaymentSettings } from "@/lib/payments";

export const dynamic = "force-dynamic";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    verifyCsrf(request);
    const ctx = await requireAuth(request);
    const { id } = await context.params;

    const payCfg = await getPaymentSettings();
    const mockAllowed = (env().PAYMENTS_MOCK || payCfg.mock) && env().NODE_ENV !== "production";
    if (!mockAllowed) {
      throw new ApiError("PAYMENTS_DISABLED", "Mock payments are disabled.");
    }

    const order = await prisma.order.findUnique({ where: { id } });
    if (!order || order.userId !== ctx.user.id) {
      throw new ApiError("ORDER_NOT_FOUND", "Order not found.");
    }

    const result = await completeOrderIdempotent({
      orderId: order.id,
      actorId: ctx.user.id,
      source: "mock",
      note: "Mock payment completed in dev/test mode",
    });

    return NextResponse.json(
      {
        ok: true,
        order: result.order,
        alreadyResolved: result.alreadyResolved,
        creditsAdded: result.creditsAdded,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}
