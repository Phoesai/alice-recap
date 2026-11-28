import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@alice/db";
import { ApiError } from "@alice/core/errors";
import { RECOVERABLE_STALLED_STATUSES } from "@alice/pipeline";
import { requireAuth } from "@/lib/auth";
import { jsonError } from "@/lib/http";
import { recoverStalledJobIfInline } from "@/lib/queue";

export const dynamic = "force-dynamic";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const ctx = await requireAuth(request);
    const { id } = await context.params;

    const job = await prisma.job.findUnique({ where: { id } });
    if (!job || job.userId !== ctx.user.id) {
      throw new ApiError("JOB_NOT_FOUND", "Job not found.");
    }

    if (RECOVERABLE_STALLED_STATUSES.has(job.status)) {
      await recoverStalledJobIfInline(job.id).catch(() => ({ recovered: false }));
    }

    const afterRaw = request.nextUrl.searchParams.get("after");
    let afterDate: Date | undefined;
    if (afterRaw) {
      const parsed = new Date(afterRaw);
      if (!Number.isNaN(parsed.getTime())) {
        afterDate = parsed;
      }
    }

    const events = await prisma.jobEvent.findMany({
      where: {
        jobId: job.id,
        ...(afterDate ? { at: { gt: afterDate } } : {}),
      },
      orderBy: { at: "asc" },
      take: 200,
    });

    return NextResponse.json(
      {
        events: events.map((ev) => ({
          id: ev.id,
          stage: ev.stage,
          status: ev.status,
          level: ev.level,
          message: ev.message,
          meta: ev.meta,
          at: ev.at,
        })),
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}
