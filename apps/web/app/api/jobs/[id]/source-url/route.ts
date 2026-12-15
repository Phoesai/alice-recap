import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@alice/db";
import { ApiError } from "@alice/core/errors";
import { DEFAULT_LOOK, lookSchema } from "@alice/core/look";
import { getOrderedRecapClips, type DubbingCue, type RecapPlan } from "@alice/core/pipeline";
import { resolveEffectiveRenderDimensions } from "@alice/core/render";
import { requireAuth } from "@/lib/auth";
import { createDownloadToken } from "@/lib/download-token";
import { jsonError } from "@/lib/http";
import { isServerFfmpegEnabled } from "@/lib/env";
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

    if (job.status === "EXPIRED") {
      throw new ApiError("JOB_EXPIRED", "This job has expired.");
    }

    const failedAfterStageFour = job.status === "FAILED" && job.stage === "render";
    if (
      job.status !== "AWAITING_BROWSER_RENDER" &&
      job.status !== "RUNNING" &&
      job.status !== "DONE" &&
      !failedAfterStageFour
    ) {
      throw new ApiError("JOB_NOT_READY", "Job media is not ready for browser rendering.");
    }

    const ttlSeconds = 30 * 60;
    const base = `/api/jobs/${encodeURIComponent(job.id)}/source-media`;

    const sourceToken = createDownloadToken({ jobId: job.id, userId: ctx.user.id, kind: "source", ttlSeconds });
    const hasNarration = Boolean(await storage.stat(`jobs/${job.id}/narration.wav`));
    const hasAss = Boolean(await storage.stat(`jobs/${job.id}/captions.ass`));

    const narrationToken = hasNarration
      ? createDownloadToken({ jobId: job.id, userId: ctx.user.id, kind: "narration", ttlSeconds })
      : null;
    const assToken = hasAss
      ? createDownloadToken({ jobId: job.id, userId: ctx.user.id, kind: "ass", ttlSeconds })
      : null;
    const srtToken = job.srtPath
      ? createDownloadToken({ jobId: job.id, userId: ctx.user.id, kind: "srt", ttlSeconds })
      : null;

    const parsedLook = lookSchema.parse(job.look ?? DEFAULT_LOOK);
    const look = job.lang === "my" && hasNarration
      ? {
          ...parsedLook,
          originalAudio: "mute" as const,
          dubbingVoices: { ...parsedLook.dubbingVoices, duckOriginalAudio: false },
        }
      : parsedLook;
    const dimensions = resolveEffectiveRenderDimensions(look);
    const script = (job.script as {
      recap?: RecapPlan | null;
      dubbingCues?: DubbingCue[] | null;
      narrationSeconds?: number;
      segments?: unknown[];
    } | null) ?? null;

    const recapClips =
      job.mode === "PRO" && script?.recap?.keep?.length
        ? getOrderedRecapClips(script.recap, job.sourceSeconds ?? undefined)
        : null;

    const hasServerVideo = Boolean(job.sourcePath && job.sourceKind !== "AUDIO");
    const [signedVideoUrl, signedAudioUrl, signedAssUrl, signedSrtUrl] =
      storage.driver === "r2"
        ? await Promise.all([
            hasServerVideo && job.sourcePath
              ? storage.getSignedDownloadUrl(job.sourcePath, { expiresInSeconds: ttlSeconds }).catch(() => null)
              : Promise.resolve(null),
            hasNarration
              ? storage.getSignedDownloadUrl(`jobs/${job.id}/narration.wav`, { expiresInSeconds: ttlSeconds }).catch(() => null)
              : Promise.resolve(null),
            hasAss
              ? storage.getSignedDownloadUrl(`jobs/${job.id}/captions.ass`, { expiresInSeconds: ttlSeconds }).catch(() => null)
              : Promise.resolve(null),
            job.srtPath
              ? storage.getSignedDownloadUrl(job.srtPath, { expiresInSeconds: ttlSeconds }).catch(() => null)
              : Promise.resolve(null),
          ])
        : [null, null, null, null];

    return NextResponse.json(
      {
        videoUrl: hasServerVideo
          ? signedVideoUrl ?? `${base}?kind=source&token=${encodeURIComponent(sourceToken.token)}`
          : null,
        audioUrl: narrationToken
          ? signedAudioUrl ?? `${base}?kind=narration&token=${encodeURIComponent(narrationToken.token)}`
          : null,
        assUrl: assToken
          ? signedAssUrl ?? `${base}?kind=ass&token=${encodeURIComponent(assToken.token)}`
          : null,
        srtUrl: srtToken
          ? signedSrtUrl ?? `${base}?kind=srt&token=${encodeURIComponent(srtToken.token)}`
          : null,
        mode: job.mode,
        sourceKind: job.sourceKind,
        lang: job.lang,
        look,
        dimensions,
        durationSeconds: script?.narrationSeconds ?? job.sourceSeconds ?? 30,
        sourceSeconds: job.sourceSeconds ?? null,
        sourceSize: job.sourceSize == null ? null : Number(job.sourceSize),
        serverFfmpegEnabled: isServerFfmpegEnabled(),
        requiresFfmpegAudioProcessing: Boolean(
          hasNarration && (
            (job.sourceKind !== "AUDIO" && parsedLook.originalAudio === "duck") ||
            (parsedLook.bgm.preset !== "none" &&
              parsedLook.bgm.volume > 0 &&
              parsedLook.bgm.autoDuck !== false)
          ),
        ),
        recapClips,
        dubbingCues: script?.dubbingCues ?? null,
        script,
        expiresAt: sourceToken.expiresAt.toISOString(),
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}
