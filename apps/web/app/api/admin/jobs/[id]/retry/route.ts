import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@alice/db";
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

      const next = await tx.job.update({
        where: { id: freshJob.id },
        data: {
          status: "QUEUED",
          stage: "probe",
          progress: 0,
          errorCode: null,
          errorMessage: null,
          creditsHeld: 0,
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
