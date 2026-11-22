import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@alice/db";
import { creditsForJob, isUnlimitedAdmin } from "@alice/core/credit";
import { ApiError } from "@alice/core/errors";
import { assertValidTransition } from "@alice/core/pipeline";
import { requireAdmin } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { jsonError } from "@/lib/http";
import { toPublicJob } from "@/lib/jobs";
import { enqueuePipelineStart } from "@/lib/queue";

export const dynamic = "force-dynamic";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    verifyCsrf(request);
    const admin = await requireAdmin(request);
    const { id } = await context.params;

    const job = await prisma.job.findUnique({ where: { id } });
    if (!job) {
      throw new ApiError("JOB_NOT_FOUND", "Job not found.");
    }
    if (job.status !== "FAILED" && job.status !== "CANCELLED") {
      throw new ApiError("JOB_NOT_READY", "Only failed or cancelled jobs can be retried.");
    }
    if (job.sourceKind !== "LINK" && !job.sourcePath) {
      throw new ApiError("UPLOAD_INCOMPLETE", "Source media is no longer available to retry.");
    }

    const updated = await prisma.$transaction(async (tx) => {
      const freshJob = await tx.job.findUnique({ where: { id: job.id } });
      if (!freshJob || (freshJob.status !== "FAILED" && freshJob.status !== "CANCELLED")) {
        throw new ApiError("JOB_NOT_READY", "Only failed or cancelled jobs can be retried.");
      }

      assertValidTransition(freshJob.status, "QUEUED");

      const owner = await tx.user.findUnique({ where: { id: freshJob.userId } });
      if (!owner) {
        throw new ApiError("NOT_FOUND", "Job owner not found.");
      }

      const cost =
        isUnlimitedAdmin(owner) || freshJob.mode === "MANUAL"
          ? 0
          : creditsForJob(freshJob.sourceSeconds ?? 60, freshJob.mode);

      if (cost > 0) {
        const debited = await tx.user.updateMany({
          where: { id: owner.id, credits: { gte: cost } },
          data: { credits: { decrement: cost } },
        });
        if (debited.count === 0) {
          throw new ApiError("INSUFFICIENT_CREDITS", "User lacks credits for retry.", {
            need: cost,
            have: owner.credits,
          });
        }

        const existingHolds = await tx.ledgerEntry.findMany({ where: { jobId: freshJob.id } });
        const holdCount = existingHolds.filter(
          (e) =>
            typeof e.idempotencyKey === "string" &&
            (e.idempotencyKey === `hold:${freshJob.id}` ||
              e.idempotencyKey.startsWith(`hold:${freshJob.id}:r`)),
        ).length;
        const holdKey = holdCount === 0 ? `hold:${freshJob.id}` : `hold:${freshJob.id}:r${holdCount}`;

        const afterUser = await tx.user.findUnique({ where: { id: owner.id } });
        await tx.ledgerEntry.create({
          data: {
            userId: owner.id,
            type: "HOLD",
            amount: -cost,
            balanceAfter: afterUser?.credits ?? owner.credits - cost,
            jobId: freshJob.id,
            idempotencyKey: holdKey,
            note: `Admin retry hold for ${freshJob.mode} job`,
          },
        });
      }

      const next = await tx.job.update({
        where: { id: freshJob.id },
        data: {
          status: "QUEUED",
          stage: "probe",
          progress: 0,
          errorCode: null,
          errorMessage: null,
          creditsHeld: cost,
          finishedAt: null,
        },
      });

      await tx.jobEvent.create({
        data: {
          jobId: freshJob.id,
          stage: "probe",
          status: "QUEUED",
          level: "info",
          message: `Job queued for retry by admin (${admin.user.email})`,
        },
      });

      await tx.funnelEvent.create({
        data: {
          userId: admin.user.id,
          step: "audit:admin_job_retry",
          meta: { jobId: freshJob.id, ownerId: freshJob.userId },
        },
      });

      return next;
    });

    await enqueuePipelineStart(updated.id, "probe");

    return NextResponse.json(
      { job: toPublicJob(updated) },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}
