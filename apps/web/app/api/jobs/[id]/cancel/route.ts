import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@alice/db";
import { ApiError } from "@alice/core/errors";
import { abortRunningJob } from "@alice/pipeline";
import { isPrismaConnectivityError, requireLocalSoloOrAuth } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { isLocalSoloModeEnabled } from "@/lib/env";
import { jsonError } from "@/lib/http";
import { TERMINAL_JOB_STATUSES, toPublicJob } from "@/lib/jobs";
import {
  cancelLocalSoloJob,
  isLocalSoloJobId,
  toPublicLocalSoloJob,
} from "@/lib/local-solo-jobs";
import { storage } from "@/lib/storage";

export const dynamic = "force-dynamic";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    verifyCsrf(request);
    const ctx = await requireLocalSoloOrAuth(request);
    const { id } = await context.params;

    if (isLocalSoloJobId(id)) {
      const cancelled = await cancelLocalSoloJob(ctx.user.id, id);
      return NextResponse.json(
        { job: toPublicLocalSoloJob(cancelled), offlineDbFallback: true },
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
        const cancelled = await cancelLocalSoloJob(ctx.user.id, id);
        return NextResponse.json(
          { job: toPublicLocalSoloJob(cancelled), offlineDbFallback: true },
          { status: 200, headers: { "Cache-Control": "no-store" } },
        );
      }
      throw err;
    }

    if (!job || job.userId !== ctx.user.id) {
      const cancelled = await cancelLocalSoloJob(ctx.user.id, id).catch(() => null);
      if (cancelled) {
        return NextResponse.json(
          { job: toPublicLocalSoloJob(cancelled), offlineDbFallback: true },
          { status: 200, headers: { "Cache-Control": "no-store" } },
        );
      }
      throw new ApiError("JOB_NOT_FOUND", "Job not found.");
    }

    if ((TERMINAL_JOB_STATUSES as readonly string[]).includes(job.status)) {
      throw new ApiError("JOB_NOT_READY", "This job is already finished.");
    }

    abortRunningJob(job.id);

    const updated = await prisma.$transaction(async (tx) => {
      const freshJob = await tx.job.findUnique({ where: { id: job.id } });
      if (!freshJob || (TERMINAL_JOB_STATUSES as readonly string[]).includes(freshJob.status)) {
        throw new ApiError("JOB_NOT_READY", "This job is already finished.");
      }

      const claimed = await tx.job.updateMany({
        where: { id: freshJob.id, status: { notIn: [...TERMINAL_JOB_STATUSES] } },
        data: {
          status: "CANCELLED",
          creditsHeld: 0,
          finishedAt: new Date(),
        },
      });
      if (claimed.count === 0) {
        throw new ApiError("JOB_NOT_READY", "This job is already finished.");
      }

      if (freshJob.creditsHeld > 0) {
        const existingSettles = await tx.ledgerEntry.findMany({
          where: { jobId: freshJob.id },
        });
        const settleCount = existingSettles.filter(
          (e) =>
            typeof e.idempotencyKey === "string" &&
            (e.idempotencyKey === `settle:${freshJob.id}` ||
              e.idempotencyKey.startsWith(`settle:${freshJob.id}:r`)),
        ).length;
        const idemKey = settleCount === 0 ? `settle:${freshJob.id}` : `settle:${freshJob.id}:r${settleCount}`;

        const updatedUser = await tx.user.update({
          where: { id: ctx.user.id },
          data: { credits: { increment: freshJob.creditsHeld } },
        });
        await tx.ledgerEntry.create({
          data: {
            userId: ctx.user.id,
            type: "REFUND",
            amount: freshJob.creditsHeld,
            balanceAfter: updatedUser.credits,
            jobId: freshJob.id,
            idempotencyKey: idemKey,
            note: "Refund on job cancel",
          },
        });
      }

      await tx.jobEvent.create({
        data: {
          jobId: freshJob.id,
          status: "CANCELLED",
          level: "info",
          message: "Cancelled by user",
        },
      });

      return (await tx.job.findUnique({ where: { id: freshJob.id } }))!;
    });

    await storage.removeJobDir(job.id);

    return NextResponse.json(
      { job: toPublicJob(updated) },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}
