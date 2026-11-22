import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@alice/db";
import { requireAdmin } from "@/lib/auth";
import { jsonError } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    await requireAdmin(request);
    const sp = request.nextUrl.searchParams;
    const page = Math.max(1, Number.parseInt(sp.get("page") ?? "1", 10) || 1);
    const limit = Math.min(200, Math.max(1, Number.parseInt(sp.get("limit") ?? "50", 10) || 50));

    const where = { step: { startsWith: "audit:" } };

    const [items, total] = await Promise.all([
      prisma.funnelEvent.findMany({
        where,
        orderBy: { at: "desc" },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.funnelEvent.count({ where }),
    ]);

    return NextResponse.json(
      { items, total, page, limit },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}
