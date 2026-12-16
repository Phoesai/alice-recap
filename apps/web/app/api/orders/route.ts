import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@alice/db";
import { requireAuth } from "@/lib/auth";
import { jsonError } from "@/lib/http";
import { legacyCreditsRetiredResponse } from "@/lib/legacy-credits";

export const dynamic = "force-dynamic";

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

export function POST(_request: NextRequest) {
  return legacyCreditsRetiredResponse();
}
