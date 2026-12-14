import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@alice/db";
import { ApiError } from "@alice/core/errors";
import { DEFAULT_LOOK, lookSchema } from "@alice/core/look";
import {
  analyzeDurationMismatch,
  estimateSpeechDurationSeconds,
  type TranscriptSegment,
} from "@alice/core/pipeline";
import { resolveVoiceProsody } from "@alice/core/render";
import {
  abortRunningJob,
  RECOVERABLE_STALLED_STATUSES,
  type JobScriptData,
  type PipelineStage,
} from "@alice/pipeline";
import { isPrismaConnectivityError, requireLocalSoloOrAuth } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { isLocalSoloModeEnabled } from "@/lib/env";
import { jsonError } from "@/lib/http";
import { TERMINAL_JOB_STATUSES, toPublicJob } from "@/lib/jobs";
import {
  deleteLocalSoloJob,
  isLocalSoloJobId,
  readLocalSoloJob,
  toPublicLocalSoloJob,
  type LocalSoloJobRecord,
} from "@/lib/local-solo-jobs";
import { kickInlineJobRunner, recoverStalledJobIfInline } from "@/lib/queue";
import { storage } from "@/lib/storage";

export const dynamic = "force-dynamic";

async function buildLocalSoloJobDetail(local: LocalSoloJobRecord) {
  const script = local.script ?? null;
  const segments: TranscriptSegment[] = Array.isArray(script?.segments) ? script.segments : [];
  const parsedLook = lookSchema.parse(local.look ?? DEFAULT_LOOK);
  const prosody = resolveVoiceProsody({
    voiceGenre: parsedLook.voiceGenre,
    speechRate: parsedLook.speechRate,
    movieTone: script?.movieContext?.suggestedTone,
    preserveExactRate: parsedLook.durationFitMode === "speed_up",
    lang: local.lang,
    voiceId: local.voiceId,
  });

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
    ? estimateSpeechDurationSeconds(combinedText, local.lang, prosody.effectiveRate)
    : Math.round(local.sourceSeconds ?? 0);
  const clipDurationSum =
    local.mode === "PRO" && script?.recap?.keep?.length
      ? script.recap.keep.reduce((sum, k) => sum + Math.max(0.5, k.end - k.start), 0)
      : 0;
  const compareVideoSec = clipDurationSum > 0 ? clipDurationSum : local.sourceSeconds ?? 0;
  const durationMismatch = analyzeDurationMismatch({
    sourceDurationSec: compareVideoSec,
    narrationDurationSec: estimatedSeconds,
    currentSpeechRate: prosody.effectiveRate,
    lang: local.lang,
  });

  return NextResponse.json(
    {
      job: {
        ...toPublicLocalSoloJob(local),
        hasAudio: Boolean(await storage.stat(`jobs/${local.id}/narration.wav`).catch(() => null)),
        hasScript: Boolean(await storage.stat(`jobs/${local.id}/script.txt`).catch(() => null)),
      },
      segments,
      recap: script?.recap ?? null,
      partSpeechRates: script?.partSpeechRates ?? {},
      dubbingCues: Array.isArray(script?.dubbingCues) ? script.dubbingCues : [],
      movieContext: script?.movieContext ?? null,
      reviewSummary: {
        reviewed: Boolean(script?.reviewed),
        creditsHeld: local.creditsHeld,
        creditsCharged: local.creditsCharged,
        estimatedSeconds,
        characterCount: [...combinedText].length,
        durationMismatch,
      },
      offlineDbFallback: true,
    },
    { status: 200, headers: { "Cache-Control": "no-store" } },
  );
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const ctx = await requireLocalSoloOrAuth(request);
    const { id } = await context.params;

    if (isLocalSoloJobId(id)) {
      const local = await readLocalSoloJob(ctx.user.id, id);
      if (!local) throw new ApiError("JOB_NOT_FOUND", "Job not found.");
      return await buildLocalSoloJobDetail(local);
    }

    let job;
    try {
      job = await prisma.job.findUnique({ where: { id } });
    } catch (err) {
      if (
        (isLocalSoloModeEnabled() || process.env.NODE_ENV !== "production") &&
        isPrismaConnectivityError(err)
      ) {
        const local = await readLocalSoloJob(ctx.user.id, id);
        if (!local) throw new ApiError("JOB_NOT_FOUND", "Job not found.");
        return await buildLocalSoloJobDetail(local);
      }
      throw err;
    }

    if (!job || job.userId !== ctx.user.id) {
      const local = await readLocalSoloJob(ctx.user.id, id);
      if (local) return await buildLocalSoloJobDetail(local);
      throw new ApiError("JOB_NOT_FOUND", "Job not found.");
    }

    if (RECOVERABLE_STALLED_STATUSES.has(job.status)) {
      const recovery = await recoverStalledJobIfInline(job.id, { thresholdMs: 15_000 }).catch(() => ({
        recovered: false,
      }));
      if (recovery.recovered) {
        job = (await prisma.job.findUnique({ where: { id } })) ?? job;
      }
    }

    const currentScript = (job.script as JobScriptData | null) ?? null;
    if (job.status === "QUEUED") {
      const heartbeatMs = Date.parse(currentScript?.heartbeatAt ?? "");
      const lastTouchMs = Math.max(
        Number.isFinite(heartbeatMs) ? heartbeatMs : 0,
        new Date(job.startedAt ?? job.createdAt).getTime(),
      );
      if (Date.now() - lastTouchMs > 3_000) {
        const validStages: PipelineStage[] = ["probe", "extract", "transcribe", "translate", "recap-script", "tts", "captions", "render"];
        const startStage = validStages.includes(job.stage as PipelineStage) ? job.stage as PipelineStage : "probe";
        void kickInlineJobRunner(job.id, startStage).catch((err) => {
          console.error("[pipeline:queued-job-kick]", job.id, err instanceof Error ? err.message : err);
        });
      }
    }

    const script = currentScript;
    const segments: TranscriptSegment[] = Array.isArray(script?.segments) ? script.segments : [];
    const parsedLook = lookSchema.parse(job.look ?? DEFAULT_LOOK);
    const prosody = resolveVoiceProsody({
      voiceGenre: parsedLook.voiceGenre,
      speechRate: parsedLook.speechRate,
      movieTone: script?.movieContext?.suggestedTone,
      preserveExactRate: parsedLook.durationFitMode === "speed_up",
      lang: job.lang,
      voiceId: job.voiceId,
    });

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
      ? estimateSpeechDurationSeconds(combinedText, job.lang, prosody.effectiveRate)
      : Math.round(job.sourceSeconds ?? 0);
    const clipDurationSum =
      job.mode === "PRO" && script?.recap?.keep?.length
        ? script.recap.keep.reduce((sum, k) => sum + Math.max(0.5, k.end - k.start), 0)
        : 0;
    const compareVideoSec = clipDurationSum > 0 ? clipDurationSum : job.sourceSeconds ?? 0;
    const durationMismatch = analyzeDurationMismatch({
      sourceDurationSec: compareVideoSec,
      narrationDurationSec: estimatedSeconds,
      currentSpeechRate: prosody.effectiveRate,
      lang: job.lang,
    });

    return NextResponse.json(
      {
        job: {
          ...toPublicJob(job),
          hasAudio: Boolean(await storage.stat(`jobs/${job.id}/narration.wav`).catch(() => null)),
          hasScript: Boolean(await storage.stat(`jobs/${job.id}/script.txt`).catch(() => null)),
        },
        segments,
        recap: script?.recap ?? null,
        partSpeechRates: script?.partSpeechRates ?? {},
        dubbingCues: Array.isArray(script?.dubbingCues) ? script.dubbingCues : [],
        movieContext: script?.movieContext ?? null,
        reviewSummary: {
          reviewed: Boolean(script?.reviewed),
          creditsHeld: job.creditsHeld,
          creditsCharged: job.creditsCharged,
          estimatedSeconds,
          characterCount: [...combinedText].length,
          durationMismatch,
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
    const ctx = await requireLocalSoloOrAuth(request);
    const { id } = await context.params;

    if (isLocalSoloJobId(id)) {
      const removed = await deleteLocalSoloJob(ctx.user.id, id);
      if (!removed) throw new ApiError("JOB_NOT_FOUND", "Job not found.");
      return NextResponse.json(
        { ok: true, offlineDbFallback: true },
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
        const removed = await deleteLocalSoloJob(ctx.user.id, id);
        if (!removed) throw new ApiError("JOB_NOT_FOUND", "Job not found.");
        return NextResponse.json(
          { ok: true, offlineDbFallback: true },
          { status: 200, headers: { "Cache-Control": "no-store" } },
        );
      }
      throw err;
    }

    if (!job || job.userId !== ctx.user.id) {
      const removed = await deleteLocalSoloJob(ctx.user.id, id);
      if (removed) {
        return NextResponse.json(
          { ok: true, offlineDbFallback: true },
          { status: 200, headers: { "Cache-Control": "no-store" } },
        );
      }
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
              jobId: null,
              idempotencyKey: `settle:${freshJob.id}`,
              note: "Refund on job delete",
            },
          });
        }
      }

      // Preserve every LedgerEntry for audit / I1 invariance while detaching the deleted Job FK
      await tx.ledgerEntry.updateMany({
        where: { jobId: freshJob.id },
        data: { jobId: null },
      });

      await tx.job.delete({
        where: { id: freshJob.id },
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
