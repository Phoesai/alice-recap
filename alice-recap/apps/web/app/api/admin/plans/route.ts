import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@alice/db";
import { requireAdmin } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { jsonError, parseJson } from "@/lib/http";

export const dynamic = "force-dynamic";

const planItemSchema = z.object({
  id: z.string().trim().min(1).max(32),
  credits: z.number().int().min(0),
  priceMmk: z.number().int().min(0),
  priceThb: z.number().int().min(0).default(0),
  priceUsd: z.number().int().min(0),
  maxLenMin: z.number().int().min(1).max(180),
  priority: z.boolean().default(false),
  popular: z.boolean().default(false),
  manualOnly: z.boolean().default(false),
  perDay: z.number().int().positive().nullable().default(null),
  active: z.boolean().default(true),
  sort: z.number().int().min(0).default(0),
});

const putPlansSchema = z.object({
  plans: z.array(planItemSchema).min(1).max(20),
});

export async function GET(request: NextRequest) {
  try {
    await requireAdmin(request);
    const plans = await prisma.plan.findMany({ orderBy: { sort: "asc" } });
    return NextResponse.json({ plans }, { status: 200, headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return jsonError(err);
  }
}

export async function PUT(request: NextRequest) {
  try {
    verifyCsrf(request);
    const admin = await requireAdmin(request);
    const body = await parseJson(request, putPlansSchema);

    const updated = [];
    for (const p of body.plans) {
      const row = await prisma.plan.upsert({
        where: { id: p.id },
        create: {
          ...p,
          priceThb: p.priceThb ?? 0,
        },
        update: {
          credits: p.credits,
          priceMmk: p.priceMmk,
          priceThb: p.priceThb ?? 0,
          priceUsd: p.priceUsd,
          maxLenMin: p.maxLenMin,
          priority: p.priority ?? false,
          popular: p.popular ?? false,
          manualOnly: p.manualOnly ?? false,
          perDay: p.perDay ?? null,
          active: p.active ?? true,
          sort: p.sort ?? 0,
        },
      });
      updated.push(row);
    }

    await prisma.funnelEvent.create({
      data: {
        userId: admin.user.id,
        step: "audit:admin_plans_update",
        meta: { count: updated.length },
      },
    });

    return NextResponse.json({ plans: updated }, { status: 200, headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return jsonError(err);
  }
}
