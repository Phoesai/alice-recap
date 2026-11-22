import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@alice/db";
import { requireAuth } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { jsonError, parseJson } from "@/lib/http";
import { createOrderForUser } from "@/lib/payments";

export const dynamic = "force-dynamic";

const createOrderSchema = z.object({
  planId: z.string().trim().min(1).max(40),
  method: z.enum(["KPAY", "AYAPAY", "MMQR", "WAVEPAY", "STRIPE"]),
  currency: z.enum(["MMK", "USD"]).default("MMK"),
});

export async function GET(request: NextRequest) {
  try {
    const ctx = await requireAuth(request);
    const sp = request.nextUrl.searchParams;
    const page = Math.max(1, Number.parseInt(sp.get("page") ?? "1", 10) || 1);
    const limit = Math.min(200, Math.max(1, Number.parseInt(sp.get("limit") ?? "50", 10) || 50));

    const [items, total] = await Promise.all([
      prisma.order.findMany({
        where: { userId: ctx.user.id },
        orderBy: { createdAt: "desc" },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.order.count({ where: { userId: ctx.user.id } }),
    ]);

    return NextResponse.json(
      { items, total, page, limit },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    verifyCsrf(request);
    const ctx = await requireAuth(request);
    const body = await parseJson(request, createOrderSchema);

    const created = await createOrderForUser({
      userId: ctx.user.id,
      planId: body.planId,
      method: body.method,
      currency: body.currency ?? "MMK",
    });

    return NextResponse.json(
      {
        order: {
          ...created.order,
          credits: created.plan.credits,
          instructions: created.instructions,
          qrDataUrl: created.qrDataUrl,
          accountName: created.accountName,
          phone: created.phone,
        },
      },
      { status: 201, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}
