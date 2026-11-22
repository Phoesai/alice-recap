import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@alice/db";
import { ApiError } from "@alice/core/errors";
import { DEFAULT_LOOK, lookSchema } from "@alice/core/look";
import { estimateSpeechDurationSeconds, type TranscriptSegment } from "@alice/core/pipeline";
import { abortRunningJob, type JobScriptData } from "@alice/pipeline";
import { requireAuth } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { jsonError } from "@/lib/http";
import { TERMINAL_JOB_STATUSES, toPublicJob } from "@/lib/jobs";
import { storage } from "@/lib/storage";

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

    const script = (job.script as JobScriptData | null) ?? null;
    const segments: TranscriptSegment[] = Array.isArray(script?.segments) ? script.segments : [];
    const look = lookSchema.safeParse(job.look ?? DEFAULT_LOOK);
    const speed = look.success ? look.data.speed : 1;

    const beatText =
      script?.recap?.keep
        ?.map((k) => k.narration?.trim())
        .filter(Boolean)
        .join(" ") ?? "";
    const segText = segments
      .map((s) => (s.translated ?? s.text ?? "").trim())
      .filter(Boolean)
      .join(" ");
    const combinedText = beatText || segText;
    const estimatedSeconds = combinedText
      ? estimateSpeechDurationSeconds(combinedText, job.lang, speed)
      : Math.round(job.sourceSeconds ?? 0);

    return NextResponse.json(
      {
        job: toPublicJob(job),
        segments,
        recap: script?.recap ?? null,
        reviewSummary: {
          reviewed: Boolean(script?.reviewed),
          creditsHeld: job.creditsHeld,
          creditsCharged: job.creditsCharged,
          estimatedSeconds,
          characterCount: [...combinedText].length,
        },
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    verifyCsrf(request);
    const ctx = await requireAuth(request);
    const { id } = await context.params;

    const job = await prisma.job.findUnique({ where: { id } });
    if (!job || job.userId !== ctx.user.id) {
      throw new ApiError("JOB_NOT_FOUND", "Job not found.");
    }

    abortRunningJob(job.id);

    await prisma.$transaction(async (tx) => {
      const freshJob = await tx.job.findUnique({ where: { id: job.id } });
      if (!freshJob) return;
      const freshTerminal = (TERMINAL_JOB_STATUSES as readonly string[]).includes(freshJob.status);

      if (!freshTerminal && freshJob.creditsHeld > 0) {
        const claimed = await tx.job.updateMany({
          where: { id: freshJob.id, status: { notIn: [...TERMINAL_JOB_STATUSES] } },
          data: {
            status: "CANCELLED",
            creditsHeld: 0,
            sourcePath: null,
            outputPath: null,
            srtPath: null,
            thumbPath: null,
            postKitPath: null,
            finishedAt: freshJob.finishedAt ?? new Date(),
          },
        });
        if (claimed.count > 0) {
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
              idempotencyKey: `settle:${freshJob.id}`,
              note: "Refund on job delete",
            },
          });
        }
        return;
      }

      await tx.job.update({
        where: { id: freshJob.id },
        data: {
          status: freshTerminal ? freshJob.status : "CANCELLED",
          creditsHeld: 0,
          sourcePath: null,
          outputPath: null,
          srtPath: null,
          thumbPath: null,
          postKitPath: null,
          finishedAt: freshJob.finishedAt ?? new Date(),
        },
      });
    });

    await storage.removeJobDir(job.id);

    return NextResponse.json(
      { ok: true },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}
