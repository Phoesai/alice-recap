import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@alice/db";
import { getAuthContext } from "@/lib/auth";
import { jsonError, parseJson } from "@/lib/http";

export const dynamic = "force-dynamic";

const funnelBodySchema = z.object({
  step: z.enum(["visit", "plan_view"]),
  anonId: z.string().trim().max(64).optional(),
  path: z.string().trim().max(120).optional(),
});

export async function POST(request: NextRequest) {
  try {
    const body = await parseJson(request, funnelBodySchema);
    const ctx = await getAuthContext(request).catch(() => null);

    await prisma.funnelEvent.create({
      data: {
        userId: ctx?.user.id ?? null,
        anonId: body.anonId ?? null,
        step: body.step,
        meta: body.path ? { path: body.path } : undefined,
      },
    });

    return NextResponse.json({ ok: true }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return jsonError(err);
  }
}
