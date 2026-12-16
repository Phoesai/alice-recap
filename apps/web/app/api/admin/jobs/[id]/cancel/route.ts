import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@alice/db";
import { ApiError } from "@alice/core/errors";
import { abortRunningJob } from "@alice/pipeline";
import { requireAdmin } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { jsonError } from "@/lib/http";
import { TERMINAL_JOB_STATUSES, toPublicJob } from "@/lib/jobs";
import { storage } from "@/lib/storage";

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



      await tx.jobEvent.create({
        data: {
          jobId: freshJob.id,
          status: "CANCELLED",
          level: "warn",
          message: `Cancelled by admin (${admin.user.email})`,
        },
      });

      await tx.funnelEvent.create({
        data: {
          userId: admin.user.id,
          step: "audit:admin_job_cancel",
          meta: { jobId: freshJob.id, ownerId: freshJob.userId, refunded: freshJob.creditsHeld },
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
