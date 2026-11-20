import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@alice/db";
import { buildFunnelStats } from "@alice/core/ops";
import { requireAdmin } from "@/lib/auth";
import { jsonError } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    await requireAdmin(request);
    const sp = request.nextUrl.searchParams;
    const days = Math.max(1, Math.min(90, Number.parseInt(sp.get("days") ?? "7", 10) || 7));
    const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

    const events = await prisma.funnelEvent.findMany({
      where: { at: { gte: cutoff } },
      orderBy: { at: "desc" },
      take: 10_000,
    });

    const stats = buildFunnelStats(events, { days });
    return NextResponse.json(stats, { status: 200, headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return jsonError(err);
  }
}
