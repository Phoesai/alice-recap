import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@alice/db";
import { checkJobAdmission } from "@alice/core/credit";
import { ApiError } from "@alice/core/errors";
import { assertValidTransition } from "@alice/core/pipeline";
import { requireActiveLicense, requireNotMaintenance } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { env } from "@/lib/env";
import { jsonError } from "@/lib/http";
import { ACTIVE_JOB_STATUSES, toPublicJob } from "@/lib/jobs";
import { enqueuePipelineStart } from "@/lib/queue";
import { storage } from "@/lib/storage";

export const dynamic = "force-dynamic";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    verifyCsrf(request);
    const ctx = await requireActiveLicense(request);
    await requireNotMaintenance();
    const { id } = await context.params;
    const cfg = env();

    const job = await prisma.job.findUnique({ where: { id } });
    if (!job || job.userId !== ctx.user.id) {
      throw new ApiError("JOB_NOT_FOUND", "Job not found.");
    }

    if (job.status !== "FAILED" && job.status !== "CANCELLED") {
      throw new ApiError("JOB_NOT_READY", "Only failed or cancelled jobs can be retried.");
    }

    if (job.sourceKind !== "LINK") {
      if (!job.sourcePath) {
        throw new ApiError("UPLOAD_INCOMPLETE", "Source media is no longer available to retry.");
      }
      if (!cfg.AI_MOCK) {
        const st = await storage.stat(job.sourcePath).catch(() => null);
        if (!st || st.size <= 0) {
          throw new ApiError(
            "UPLOAD_INCOMPLETE",
            "Uploaded media file was not found on server — please start a new upload.",
          );
        }
      }
    }

    const updated = await prisma.$transaction(async (tx) => {
      const freshUser = await tx.user.findUnique({ where: { id: ctx.user.id } });
      if (!freshUser) throw new ApiError("AUTH_REQUIRED", "Please sign in first.");
      if (freshUser.banned) throw new ApiError("ACCOUNT_BANNED", "This account has been suspended.");

      const freshJob = await tx.job.findUnique({ where: { id: job.id } });
      if (!freshJob || (freshJob.status !== "FAILED" && freshJob.status !== "CANCELLED")) {
        throw new ApiError("JOB_NOT_READY", "Only failed or cancelled jobs can be retried.");
      }

      assertValidTransition(freshJob.status, "QUEUED");

      const concurrentJobs = await tx.job.count({
        where: {
          userId: ctx.user.id,
          status: { in: [...ACTIVE_JOB_STATUSES] },
        },
      });

      const cost = 0;

      const admission = checkJobAdmission({
        role: freshUser.role,
        credits: freshUser.credits,
        cost,
        planId: freshUser.planId,
        dailyJobsCount: 0, // retry does not consume a fresh daily quota slot
        freeJobsPerDay: cfg.FREE_JOBS_PER_DAY,
        concurrentJobs,
        maxConcurrentJobs: cfg.CONCURRENT_JOBS_PER_USER,
        mode: freshJob.mode,
      });

      if (!admission.ok) {
        throw new ApiError(admission.code, undefined, admission.details);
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
          message: "Job queued for retry",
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
