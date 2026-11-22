import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@alice/db";
import { requireAdmin } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { jsonError, parseJson } from "@/lib/http";
import { getPricingSettings } from "@/lib/payments";

export const dynamic = "force-dynamic";

const pricingSchema = z.object({
  creditsPerMinute: z.number().int().min(1).max(20),
  freeJobsPerDay: z.number().int().min(1).max(100),
});

export async function GET(request: NextRequest) {
  try {
    await requireAdmin(request);
    const pricing = await getPricingSettings();
    return NextResponse.json(pricing, { status: 200, headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return jsonError(err);
  }
}

export async function PUT(request: NextRequest) {
  try {
    verifyCsrf(request);
    const admin = await requireAdmin(request);
    const body = await parseJson(request, pricingSchema);

    await prisma.setting.upsert({
      where: { key: "pricing" },
      create: { key: "pricing", value: body },
      update: { value: body },
    });

    await prisma.funnelEvent.create({
      data: {
        userId: admin.user.id,
        step: "audit:admin_pricing_update",
        meta: body,
      },
    });

    return NextResponse.json(body, { status: 200, headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return jsonError(err);
  }
}
