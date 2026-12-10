import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@alice/db";
import { checkJobAdmission, creditsForJob, isUnlimitedAdmin } from "@alice/core/credit";
import { ApiError } from "@alice/core/errors";
import { assertValidTransition } from "@alice/core/pipeline";
import {
  abortRunningJob,
  cumulativeProgress,
  registerEphemeralJobKeys,
  resolveCheckpointResumeStage,
  type JobScriptData,
} from "@alice/pipeline";
import { requireAuth, requireNotMaintenance } from "@/lib/auth";
import { localByokKeysSchema, localByokKeysFromHeaders, toEphemeralUserKeys } from "@/lib/byok-local";
import { verifyCsrf } from "@/lib/csrf";
import { env } from "@/lib/env";
import { jsonError } from "@/lib/http";
import { ACTIVE_JOB_STATUSES, toPublicJob } from "@/lib/jobs";
import { enqueuePipelineStart } from "@/lib/queue";
import { storage } from "@/lib/storage";

export const dynamic = "force-dynamic";

const resumeBodySchema = z.object({
  localByokKeys: localByokKeysSchema.optional(),
});

const RESUMABLE_STATUSES = new Set([
  "FAILED",
  "CANCELLED",
  "PAUSED",
  "QUEUED",
  "RUNNING",
  "AWAITING_TRANSLATION",
  "AWAITING_REVIEW",
  "AWAITING_BROWSER_RENDER",
]);

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    verifyCsrf(request);
    const ctx = await requireAuth(request);
    await requireNotMaintenance();
    const { id } = await context.params;
    const cfg = env();

    const rawBody = await request.text().catch(() => "");
    let localByokKeys: z.infer<typeof localByokKeysSchema> | undefined;
    if (rawBody.trim()) {
      const parsed = resumeBodySchema.safeParse(JSON.parse(rawBody));
      if (!parsed.success) {
        throw new ApiError("VALIDATION_FAILED", "Invalid resume parameters.");
      }
      localByokKeys = parsed.data.localByokKeys;
    }
    localByokKeys ??= localByokKeysFromHeaders(request.headers);

    const job = await prisma.job.findUnique({ where: { id } });
    if (!job || job.userId !== ctx.user.id) {
      throw new ApiError("JOB_NOT_FOUND", "Job not found.");
    }

    if (!RESUMABLE_STATUSES.has(job.status)) {
      throw new ApiError("JOB_NOT_READY", "This job cannot be resumed from its current state.");
    }

    const runToken = randomUUID();
    const plan = await resolveCheckpointResumeStage(job, storage);
    const stageProgress = cumulativeProgress(plan.startStage, 0);

    if (
      plan.startStage === "probe" &&
      job.sourceKind !== "LINK" &&
      job.sourcePath &&
      !cfg.AI_MOCK
    ) {
      const st = await storage.stat(job.sourcePath).catch(() => null);
      if (!st || st.size <= 0) {
        throw new ApiError(
          "UPLOAD_INCOMPLETE",
          "Source media was not found on server — please start a new upload.",
        );
      }
    }

    const ephemeral = toEphemeralUserKeys(localByokKeys);
    if (ephemeral) {
      registerEphemeralJobKeys(job.id, ephemeral);
    }

    const updated = await prisma.$transaction(async (tx) => {
      const freshUser = await tx.user.findUnique({ where: { id: ctx.user.id } });
      if (!freshUser) throw new ApiError("AUTH_REQUIRED", "Please sign in first.");
      if (freshUser.banned) throw new ApiError("ACCOUNT_BANNED", "This account has been suspended.");

      const freshJob = await tx.job.findUnique({ where: { id: job.id } });
      if (!freshJob || !RESUMABLE_STATUSES.has(freshJob.status)) {
        throw new ApiError("JOB_NOT_READY", "This job cannot be resumed from its current state.");
      }

      const wasTerminal = freshJob.status === "FAILED" || freshJob.status === "CANCELLED" || freshJob.status === "PAUSED";
      const nextStatus =
        wasTerminal || freshJob.status === "QUEUED" ? "QUEUED" : "RUNNING";

      if (freshJob.status !== nextStatus) {
        assertValidTransition(freshJob.status, nextStatus);
      }

      const concurrentJobs = await tx.job.count({
        where: {
          userId: ctx.user.id,
          id: { not: freshJob.id },
          status: { in: [...ACTIVE_JOB_STATUSES] },
        },
      });

      const fullCost =
        isUnlimitedAdmin(freshUser) || freshJob.mode === "MANUAL"
          ? 0
          : creditsForJob(freshJob.sourceSeconds ?? 60, freshJob.mode);

      // Verify net ledger debits so stalled/requeued jobs are NEVER double-charged
      // and refunded FAILED/CANCELLED jobs re-hold at most 1x cost.
      const ledgerEntries = await tx.ledgerEntry.findMany({
        where: { jobId: freshJob.id },
      });
      const netDebited = -ledgerEntries.reduce((sum, entry) => sum + entry.amount, 0);
      const additionalHoldNeeded =
        fullCost > 0 && netDebited < fullCost && freshJob.creditsHeld < fullCost
          ? Math.max(0, fullCost - Math.max(netDebited, freshJob.creditsHeld))
          : 0;

      const admission = checkJobAdmission({
        role: freshUser.role,
        credits: freshUser.credits,
        cost: additionalHoldNeeded,
        planId: freshUser.planId,
        dailyJobsCount: 0,
        freeJobsPerDay: cfg.FREE_JOBS_PER_DAY,
        concurrentJobs,
        maxConcurrentJobs: cfg.CONCURRENT_JOBS_PER_USER,
        mode: freshJob.mode,
      });

      if (!admission.ok) {
        throw new ApiError(admission.code, undefined, admission.details);
      }

      if (additionalHoldNeeded > 0) {
        const debited = await tx.user.updateMany({
          where: { id: freshUser.id, credits: { gte: additionalHoldNeeded } },
          data: { credits: { decrement: additionalHoldNeeded } },
        });
        if (debited.count === 0) throw new ApiError("INSUFFICIENT_CREDITS");

        const holdCount = ledgerEntries.filter(
          (e) =>
            typeof e.idempotencyKey === "string" &&
            (e.idempotencyKey === `hold:${freshJob.id}` ||
              e.idempotencyKey.startsWith(`hold:${freshJob.id}:r`)),
        ).length;
        const holdKey =
          holdCount === 0 ? `hold:${freshJob.id}` : `hold:${freshJob.id}:r${holdCount}`;

        const afterUser = await tx.user.findUnique({ where: { id: freshUser.id } });
        await tx.ledgerEntry.create({
          data: {
            userId: freshUser.id,
            jobId: freshJob.id,
            type: "HOLD",
            amount: -additionalHoldNeeded,
            balanceAfter: afterUser?.credits ?? freshUser.credits - additionalHoldNeeded,
            idempotencyKey: holdKey,
            note: `Hold credits for job resume (${freshJob.id})`,
          },
        });
      }

      const prevScript = (freshJob.script as JobScriptData | null) ?? {};
      const nextScript: JobScriptData = {
        ...prevScript,
        userPausedAt: undefined,
        activeRunToken: runToken,
        heartbeatAt: new Date().toISOString(),
      };

      const nextRow = await tx.job.update({
        where: { id: freshJob.id },
        data: {
          status: nextStatus,
          stage: plan.startStage,
          progress: Math.max(freshJob.progress ?? 0, stageProgress),
          errorCode: null,
          errorMessage: null,
          creditsHeld:
            additionalHoldNeeded > 0
              ? freshJob.creditsHeld + additionalHoldNeeded
              : freshJob.creditsHeld,
          finishedAt: null,
          script: nextScript as object,
        },
      });

      await tx.jobEvent.create({
        data: {
          jobId: freshJob.id,
          stage: plan.startStage,
          status: nextStatus,
          level: "info",
          message:
            plan.completedCheckpoints.length > 0
              ? `Resuming from stage ${plan.startStage} (reusing ${plan.completedCheckpoints.join(", ")})`
              : `Resuming job from stage ${plan.startStage}`,
          meta: {
            resumedFromStage: plan.startStage,
            reusedCheckpoints: plan.completedCheckpoints,
            additionalHoldNeeded,
          },
        },
      });

      return nextRow;
    });

    abortRunningJob(updated.id);
    await enqueuePipelineStart(updated.id, plan.startStage, { forceNewJobId: true, forceInline: process.env.RENDER === "true", runToken });

    return NextResponse.json(
      {
        job: toPublicJob(updated),
        resumedFromStage: plan.startStage,
        reusedCheckpoints: plan.completedCheckpoints,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}
