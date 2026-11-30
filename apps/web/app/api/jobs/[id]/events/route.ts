import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@alice/db";
import { ApiError } from "@alice/core/errors";
import { RECOVERABLE_STALLED_STATUSES } from "@alice/pipeline";
import { isPrismaConnectivityError, requireLocalSoloOrAuth } from "@/lib/auth";
import { isLocalSoloModeEnabled } from "@/lib/env";
import { jsonError } from "@/lib/http";
import { isLocalSoloJobId, readLocalSoloJobLogs } from "@/lib/local-solo-jobs";
import { recoverStalledJobIfInline } from "@/lib/queue";

export const dynamic = "force-dynamic";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const ctx = await requireLocalSoloOrAuth(request);
    const { id } = await context.params;
    const afterRaw = request.nextUrl.searchParams.get("after") ?? undefined;

    if (isLocalSoloJobId(id)) {
      const events = await readLocalSoloJobLogs(ctx.user.id, id, afterRaw);
      return NextResponse.json(
        { events, offlineDbFallback: true },
        { status: 200, headers: { "Cache-Control": "no-store" } },
      );
    }

    let job;
    try {
      job = await prisma.job.findUnique({ where: { id } });
    } catch (err) {
      if (
        (isLocalSoloModeEnabled() || process.env.NODE_ENV !== "production") &&
        isPrismaConnectivityError(err)
      ) {
        const events = await readLocalSoloJobLogs(ctx.user.id, id, afterRaw);
        return NextResponse.json(
          { events, offlineDbFallback: true },
          { status: 200, headers: { "Cache-Control": "no-store" } },
        );
      }
      throw err;
    }

    if (!job || job.userId !== ctx.user.id) {
      const events = await readLocalSoloJobLogs(ctx.user.id, id, afterRaw).catch(() => null);
      if (events) {
        return NextResponse.json(
          { events, offlineDbFallback: true },
          { status: 200, headers: { "Cache-Control": "no-store" } },
        );
      }
      throw new ApiError("JOB_NOT_FOUND", "Job not found.");
    }

    if (RECOVERABLE_STALLED_STATUSES.has(job.status)) {
      await recoverStalledJobIfInline(job.id).catch(() => ({ recovered: false }));
    }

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
