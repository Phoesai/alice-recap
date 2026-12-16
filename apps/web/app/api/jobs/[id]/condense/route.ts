import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { createAiRegistry } from "@alice/ai";
import { ApiError } from "@alice/core/errors";
import { DEFAULT_LOOK, lookSchema } from "@alice/core/look";
import {
  analyzeDurationMismatch,
  estimateSpeechDurationSeconds,
  remapSegmentsToRecapTimeline,
  type RecapPlan,
  type TranscriptSegment,
} from "@alice/core/pipeline";
import { resolveVoiceProsody } from "@alice/core/render";
import { prisma } from "@alice/db";
import type { JobScriptData } from "@alice/pipeline";
import { requireActiveLicense, requireNotMaintenance } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { env } from "@/lib/env";
import { jsonError } from "@/lib/http";
import { toPublicJob } from "@/lib/jobs";

export const dynamic = "force-dynamic";

const condenseBodySchema = z
  .object({
    targetDurationSec: z.number().positive().max(3600).optional(),
  })
  .optional();

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    verifyCsrf(request);
    const ctx = await requireActiveLicense(request);
    await requireNotMaintenance();
    const { id } = await context.params;
    const rawBody = await request.text();
    const body = rawBody.trim()
      ? condenseBodySchema.parse(JSON.parse(rawBody))
      : undefined;

    const job = await prisma.job.findUnique({ where: { id } });
    if (!job || job.userId !== ctx.user.id) {
      throw new ApiError("JOB_NOT_FOUND", "Job not found.");
    }
    if (job.status !== "AWAITING_REVIEW") {
      throw new ApiError("JOB_NOT_READY", "Only scripts waiting for review can be condensed.");
    }

    const currentScript = (job.script as JobScriptData | null) ?? {};
    const parsedLook = lookSchema.parse(job.look ?? DEFAULT_LOOK);
    const prosody = resolveVoiceProsody({
      voiceGenre: parsedLook.voiceGenre,
      speechRate: parsedLook.speechRate,
      movieTone: currentScript.movieContext?.suggestedTone,
      preserveExactRate: parsedLook.durationFitMode === "speed_up",
      lang: job.lang,
      voiceId: job.voiceId,
    });

    const existingPlan: RecapPlan | undefined = currentScript.recap
      ? {
          ...currentScript.recap,
          keep: currentScript.recap.keep.map((k) => ({ ...k })),
          order: [...currentScript.recap.order],
        }
      : undefined;

    const clipDurationSum =
      job.mode === "PRO" && existingPlan?.keep?.length
        ? existingPlan.keep.reduce((sum, k) => sum + Math.max(0.5, k.end - k.start), 0)
        : 0;
    const sourceSeconds = clipDurationSum > 0 ? clipDurationSum : job.sourceSeconds ?? 60;
    const targetSeconds = Math.max(
      4,
      Number(((body?.targetDurationSec ?? sourceSeconds) * 0.94).toFixed(2)),
    );

    const existingSegments: TranscriptSegment[] = (currentScript.segments ?? []).map((s) => ({ ...s }));
    const sourceSegments: TranscriptSegment[] = currentScript.sourceSegments ?? existingSegments;

    const usingBeats =
      job.mode === "PRO" &&
      Boolean(existingPlan) &&
      existingPlan!.keep.some((k) => Boolean(k.narration?.trim()));

    const items = usingBeats
      ? existingPlan!.keep
          .map((k, index) => ({ index, text: (k.narration ?? "").trim() }))
          .filter((x) => x.text.length > 0)
      : existingSegments
          .map((s, index) => ({
            index,
            text: (s.translated ?? s.text ?? "").trim(),
          }))
          .filter((x) => x.text.length > 0);

    if (items.length === 0) {
      throw new ApiError("VALIDATION_FAILED", "No narration lines available to condense.");
    }

    const ai = createAiRegistry({ aiMock: env().AI_MOCK });
    const condensed = await ai.condenseScript(
      {
        title: existingPlan?.title ?? currentScript.movieTitle ?? job.sourceName ?? "Video Recap",
        hook: existingPlan?.hook ?? "",
        items,
        targetSeconds,
        lang: job.lang,
        speechRate: prosody.effectiveRate,
        movieContext: currentScript.movieContext ?? undefined,
      },
      { providerPreference: currentScript.aiProvider },
    );

    const itemMap = new Map(condensed.items.map((it) => [it.index, it.text]));

    let nextPlan = existingPlan;
    let nextSegments = existingSegments;

    if (usingBeats && nextPlan) {
      nextPlan.title = condensed.title || nextPlan.title;
      nextPlan.hook = condensed.hook || nextPlan.hook;
      nextPlan.keep = nextPlan.keep.map((k, idx) => ({
        ...k,
        ...(itemMap.has(idx) ? { narration: itemMap.get(idx)! } : {}),
      }));
      nextSegments = remapSegmentsToRecapTimeline(nextPlan, sourceSegments, job.lang);
      nextPlan.narrationSegments = nextSegments;
    } else {
      if (nextPlan) {
        nextPlan.title = condensed.title || nextPlan.title;
        nextPlan.hook = condensed.hook || nextPlan.hook;
      }
      nextSegments = nextSegments.map((seg, idx) => {
        const nextText = itemMap.get(idx);
        if (!nextText) return seg;
        return {
          ...seg,
          translated: nextText,
          ...(seg.text ? {} : { text: nextText }),
        };
      });
    }

    const nextLook = lookSchema.parse({
      ...parsedLook,
      durationFitMode: "condense",
    });

    const beatText =
      nextPlan?.keep
        ?.map((k) => k.narration?.trim())
        .filter(Boolean)
        .join(" ") ?? "";
    const segText = nextSegments
      .map((s) => (s.translated ?? s.text ?? "").trim())
      .filter(Boolean)
      .join(" ");
    const combinedText = beatText || segText;
    const estimatedSeconds = estimateSpeechDurationSeconds(
      combinedText,
      job.lang,
      prosody.effectiveRate,
    );
    const durationMismatch = analyzeDurationMismatch({
      sourceDurationSec: sourceSeconds,
      narrationDurationSec: estimatedSeconds,
      currentSpeechRate: prosody.effectiveRate,
      lang: job.lang,
    });

    const nextScript: JobScriptData = {
      ...currentScript,
      segments: nextSegments,
      ...(nextPlan ? { recap: nextPlan } : {}),
      reviewed: false,
    };

    const updated = await prisma.job.update({
      where: { id: job.id },
      data: {
        look: nextLook as object,
        script: nextScript as object,
      },
    });

    return NextResponse.json(
      {
        job: toPublicJob(updated),
        segments: nextSegments,
        recap: nextPlan ?? null,
        reviewSummary: {
          reviewed: false,
          creditsHeld: updated.creditsHeld,
          creditsCharged: updated.creditsCharged,
          estimatedSeconds,
          characterCount: [...combinedText].length,
          durationMismatch,
        },
        provider: condensed.provider,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}
