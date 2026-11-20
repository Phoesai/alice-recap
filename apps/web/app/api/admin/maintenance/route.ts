import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@alice/db";
import { requireAdmin } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { jsonError, parseJson } from "@/lib/http";

const maintenanceSchema = z.object({
  on: z.boolean(),
  message: z.string().trim().max(240).optional().default(""),
});

export async function POST(request: NextRequest) {
  try {
    verifyCsrf(request);
    const admin = await requireAdmin(request);
    const body = await parseJson(request, maintenanceSchema);

    await prisma.setting.upsert({
      where: { key: "maintenance" },
      create: { key: "maintenance", value: { on: body.on, message: body.message } },
      update: { value: { on: body.on, message: body.message } },
    });

    await prisma.funnelEvent.create({
      data: {
        userId: admin.user.id,
        step: "audit:admin_maintenance",
        meta: { on: body.on, message: body.message },
      },
    });

    return NextResponse.json(
      { maintenance: body.on, banner: body.message },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}
