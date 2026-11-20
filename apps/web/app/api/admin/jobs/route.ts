import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@alice/db";
import { requireAdmin } from "@/lib/auth";
import { jsonError } from "@/lib/http";
import { toPublicJob } from "@/lib/jobs";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    await requireAdmin(request);
    const sp = request.nextUrl.searchParams;
    const statusFilter = (sp.get("status") ?? "").trim().toUpperCase();
    const modeFilter = (sp.get("mode") ?? "").trim().toUpperCase();
    const userIdFilter = (sp.get("userId") ?? "").trim();
    const q = (sp.get("q") ?? "").trim().toLowerCase();
    const page = Math.max(1, Number.parseInt(sp.get("page") ?? "1", 10) || 1);
    const limit = Math.min(200, Math.max(1, Number.parseInt(sp.get("limit") ?? "50", 10) || 50));

    const where: {
      status?: string;
      mode?: string;
      userId?: string;
    } = {};
    if (statusFilter) where.status = statusFilter;
    if (modeFilter) where.mode = modeFilter;
    if (userIdFilter) where.userId = userIdFilter;

    const all = await prisma.job.findMany({
      where: where as never,
      orderBy: { createdAt: "desc" },
      take: 500,
    });

    const userIds = [...new Set(all.map((j) => j.userId))];
    const users =
      userIds.length > 0
        ? await prisma.user.findMany({
            where: { id: { in: userIds } },
            take: 500,
          })
        : [];
    const userById = new Map(users.map((u) => [u.id, u]));

    const filtered = q
      ? all.filter((j) => {
          const email = userById.get(j.userId)?.email?.toLowerCase() ?? "";
          const name = (j.sourceName ?? "").toLowerCase();
          return (
            j.id.toLowerCase().includes(q) ||
            email.includes(q) ||
            name.includes(q) ||
            (j.errorCode ?? "").toLowerCase().includes(q)
          );
        })
      : all;

    const total = filtered.length;
    const start = (page - 1) * limit;
    const sliced = filtered.slice(start, start + limit);

    return NextResponse.json(
      {
        items: sliced.map((j) => {
          const u = userById.get(j.userId);
          return {
            ...toPublicJob(j),
            userEmail: u?.email ?? j.userId,
          };
        }),
        total,
        page,
        limit,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}
