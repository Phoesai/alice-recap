import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@alice/db";
import { ApiError } from "@alice/core/errors";
import { autoAssignDubbingCuesToCast, castVoiceSlotsSchema, DEFAULT_LOOK, lookSchema } from "@alice/core/look";
import {
  analyzeDurationMismatch,
  appendApprovedRecapCommentary,
  applyCharacterReplacements,
  assertValidTransition,
  dubbingCueSchema,
  dubbingCuesToSegments,
  estimateSpeechDurationSeconds,
  partSpeechRateSchema,
  remapSegmentsToRecapTimeline,
  type DubbingCue,
  type RecapPlan,
  type TranscriptSegment,
} from "@alice/core/pipeline";
import { resolveVoiceConfig, resolveVoiceProsody } from "@alice/core/render";
import type { JobScriptData } from "@alice/pipeline";
import { requireActiveLicense, requireNotMaintenance } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { jsonError, parseJson } from "@/lib/http";
import { toPublicJob } from "@/lib/jobs";
import { enqueuePipelineStart } from "@/lib/queue";

export const dynamic = "force-dynamic";

const reviewSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  hook: z.string().trim().max(400).optional(),
  personalTake: z.string().trim().max(800).optional(),
  originalMovieCredit: z.string().trim().max(500).optional(),
  endingStyle: z.enum(["human-nature", "transformation", "question", "true-fact", "lighthearted"]).optional(),
  voiceId: z.string().trim().min(1).max(64).optional(),
  speechRate: z.number().min(0.75).max(1.75).optional(),
  durationFitMode: z.enum(["auto", "speed_up", "condense", "extend_video"]).optional(),
  characterReplacements: z
    .array(
      z.object({
        from: z.string().trim().min(1).max(80),
        to: z.string().trim().min(1).max(80),
      }),
    )
    .max(50)
    .optional(),
  beats: z
    .array(
      z.object({
        index: z.number().int().min(0).max(500),
        narration: z.string().trim().min(1).max(2000),
      }),
    )
    .max(500)
    .optional(),
  partSpeechRates: z
    .array(z.object({ index: z.number().int().min(0).max(5000), speechRate: partSpeechRateSchema }))
    .max(5000)
    .optional(),
  segments: z
    .array(
      z.object({
        index: z.number().int().min(0).max(5000),
        text: z.string().trim().min(1).max(2000),
      }),
    )
    .max(5000)
    .optional(),
  dubbingCues: z.array(dubbingCueSchema).max(5000).optional(),
  castVoices: castVoiceSlotsSchema.optional(),
  action: z.enum(["save", "approve"]).default("approve"),
});

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    verifyCsrf(request);
    const ctx = await requireActiveLicense(request);
    await requireNotMaintenance();
    const { id } = await context.params;
    const body = await parseJson(request, reviewSchema);

    const job = await prisma.job.findUnique({ where: { id } });
    if (!job || job.userId !== ctx.user.id) {
      throw new ApiError("JOB_NOT_FOUND", "Job not found.");
    }

    if (job.status !== "AWAITING_REVIEW") {
      throw new ApiError("JOB_NOT_READY", "This job is not waiting for script review.");
    }

    const currentScript = (job.script as JobScriptData | null) ?? {};
    const replacements = body.characterReplacements ?? [];

    let nextPlan: RecapPlan | undefined = currentScript.recap
      ? {
          ...currentScript.recap,
          keep: currentScript.recap.keep.map((k) => ({ ...k })),
          order: [...currentScript.recap.order],
        }
      : undefined;

    if (nextPlan) {
      if (body.title !== undefined) nextPlan.title = body.title;
      if (body.hook !== undefined) nextPlan.hook = body.hook;
      if (body.endingStyle !== undefined) nextPlan.endingStyle = body.endingStyle;
      if (body.personalTake !== undefined) nextPlan.personalTake = body.personalTake;
      if (body.originalMovieCredit !== undefined) nextPlan.originalMovieCredit = body.originalMovieCredit;

      if (body.beats && body.beats.length > 0) {
        for (const b of body.beats) {
          if (nextPlan.keep[b.index]) {
            nextPlan.keep[b.index]!.narration = b.narration;
          }
        }
      }

      if (replacements.length > 0) {
        nextPlan.title = applyCharacterReplacements(nextPlan.title, replacements);
        nextPlan.hook = applyCharacterReplacements(nextPlan.hook, replacements);
        nextPlan.keep = nextPlan.keep.map((k) => ({
          ...k,
          ...(k.narration
            ? { narration: applyCharacterReplacements(k.narration, replacements) }
            : {}),
        }));
      }
    }

    let nextSegments: TranscriptSegment[] = (currentScript.segments ?? []).map((s) => ({ ...s }));
    const sourceSegments: TranscriptSegment[] = currentScript.sourceSegments ?? nextSegments;
    let nextDubbingCues: DubbingCue[] | undefined = Array.isArray(currentScript.dubbingCues)
      ? currentScript.dubbingCues.map((c) => ({ ...c }))
      : undefined;

    if (body.dubbingCues && body.dubbingCues.length > 0) {
      nextDubbingCues = body.dubbingCues.map((c, idx) => ({ ...c, index: idx }));
      nextSegments = dubbingCuesToSegments(nextDubbingCues);
    }

    if (body.segments && body.segments.length > 0 && !(body.dubbingCues && body.dubbingCues.length > 0)) {
      for (const s of body.segments) {
        const target = nextSegments[s.index];
        if (target) {
          target.translated = s.text;
          if (!target.text) target.text = s.text;
        }
        if (nextDubbingCues?.[s.index]) {
          nextDubbingCues[s.index]!.translatedText = s.text;
        }
      }
    }

    if (replacements.length > 0) {
      nextSegments = nextSegments.map((seg) => ({
        ...seg,
        text: applyCharacterReplacements(seg.text, replacements),
        ...(seg.translated !== undefined
          ? { translated: applyCharacterReplacements(seg.translated, replacements) }
          : {}),
      }));
      if (nextDubbingCues) {
        nextDubbingCues = nextDubbingCues.map((cue) => ({
          ...cue,
          translatedText: applyCharacterReplacements(cue.translatedText, replacements),
        }));
      }
    }

    // For PRO beats edited without manual cue overrides, re-sync narration segments cleanly
    if (
      job.mode === "PRO" &&
      nextPlan &&
      nextPlan.keep.some((k) => Boolean(k.narration?.trim())) &&
      !(body.segments && body.segments.length > 0)
    ) {
      nextSegments = remapSegmentsToRecapTimeline(nextPlan, sourceSegments, job.lang);
      nextPlan.narrationSegments = nextSegments;
    }

    if (body.action === "approve") {
      nextSegments = appendApprovedRecapCommentary(
        nextPlan,
        nextSegments,
        nextPlan?.personalTake,
        nextPlan?.originalMovieCredit,
      );
      if (nextPlan?.keep.some((beat) => Boolean(beat.narration?.trim())) && !(body.segments && body.segments.length > 0)) {
        nextSegments = remapSegmentsToRecapTimeline(nextPlan, sourceSegments, job.lang);
        nextPlan.narrationSegments = nextSegments;
      } else if (body.segments && body.segments.length > 0) {
        nextSegments = appendApprovedRecapCommentary(undefined, nextSegments, nextPlan?.personalTake, nextPlan?.originalMovieCredit);
      }
    }

    const nextVoiceId = body.voiceId
      ? resolveVoiceConfig(body.voiceId, job.lang).id
      : job.voiceId;

    const currentLook = lookSchema.parse(job.look ?? DEFAULT_LOOK);
    let nextLook = lookSchema.parse({
      ...currentLook,
      ...(body.speechRate !== undefined ? { speechRate: body.speechRate } : {}),
      ...(body.durationFitMode !== undefined ? { durationFitMode: body.durationFitMode } : {}),
      ...(body.castVoices !== undefined ? { castVoices: body.castVoices } : {}),
    });
    if (nextDubbingCues && body.castVoices !== undefined) {
      const assignment = autoAssignDubbingCuesToCast(nextDubbingCues, nextLook.castVoices);
      nextDubbingCues = assignment.cues;
      nextLook = lookSchema.parse({ ...nextLook, castVoices: assignment.slots });
      nextSegments = dubbingCuesToSegments(nextDubbingCues);
    }
    const prosody = resolveVoiceProsody({
      voiceGenre: nextLook.voiceGenre,
      speechRate: nextLook.speechRate,
      movieTone: currentScript.movieContext?.suggestedTone,
      preserveExactRate: nextLook.durationFitMode === "speed_up",
      lang: job.lang,
      voiceId: nextVoiceId,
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
    const clipDurationSum =
      job.mode === "PRO" && nextPlan?.keep?.length
        ? nextPlan.keep.reduce((sum, k) => sum + Math.max(0.5, k.end - k.start), 0)
        : 0;
    const compareVideoSec = clipDurationSum > 0 ? clipDurationSum : job.sourceSeconds ?? 0;
    const durationMismatch = analyzeDurationMismatch({
      sourceDurationSec: compareVideoSec,
      narrationDurationSec: estimatedSeconds,
      currentSpeechRate: prosody.effectiveRate,
      lang: job.lang,
    });

    const nextScript: JobScriptData = {
      ...currentScript,
      ...(body.partSpeechRates !== undefined
        ? { partSpeechRates: Object.fromEntries(body.partSpeechRates.map(({ index, speechRate }) => [String(index), speechRate as import("@alice/core/pipeline").PartSpeechRate])) }
        : {}),
      segments: nextSegments,
      ...(nextDubbingCues ? { dubbingCues: nextDubbingCues } : {}),
      ...(nextPlan ? { recap: nextPlan } : {}),
      reviewed: body.action === "approve",
    };

    if (body.action === "save") {
      const saved = await prisma.job.update({
        where: { id: job.id },
        data: {
          voiceId: nextVoiceId,
          look: nextLook as object,
          script: nextScript as object,
        },
      });
      return NextResponse.json(
        {
          job: toPublicJob(saved),
          segments: nextSegments,
          recap: nextPlan ?? null,
          dubbingCues: nextDubbingCues ?? [],
          movieContext: nextScript.movieContext ?? null,
          reviewSummary: {
            reviewed: false,
            creditsHeld: saved.creditsHeld,
            creditsCharged: saved.creditsCharged,
            estimatedSeconds,
            characterCount: [...combinedText].length,
            durationMismatch,
          },
        },
        { status: 200, headers: { "Cache-Control": "no-store" } },
      );
    }

    assertValidTransition(job.status, "RUNNING");

    const updated = await prisma.$transaction(async (tx) => {
      const fresh = await tx.job.findUnique({ where: { id: job.id } });
      if (!fresh || fresh.status !== "AWAITING_REVIEW") {
        throw new ApiError("JOB_NOT_READY", "This job is not waiting for script review.");
      }

      const row = await tx.job.update({
        where: { id: job.id },
        data: {
          status: "RUNNING",
          stage: "tts",
          voiceId: nextVoiceId,
          look: nextLook as object,
          script: nextScript as object,
        },
      });

      await tx.jobEvent.create({
        data: {
          jobId: job.id,
          stage: "recap-script",
          status: "RUNNING",
          level: "info",
          message: `Script approved (${replacements.length} name replacements) — generating voiceover & rendering`,
          meta: {
            replacements: replacements.length,
            estimatedSeconds,
            voiceId: nextVoiceId,
            speechRate: prosody.effectiveRate,
            durationFitMode: nextLook.durationFitMode,
          },
        },
      });

      return row;
    });

    const { driver } = await enqueuePipelineStart(job.id, "tts");

    return NextResponse.json(
      {
        job: toPublicJob(updated),
        segments: nextSegments,
        recap: nextPlan ?? null,
        dubbingCues: nextDubbingCues ?? [],
        movieContext: nextScript.movieContext ?? null,
        reviewSummary: {
          reviewed: true,
          creditsHeld: updated.creditsHeld,
          creditsCharged: updated.creditsCharged,
          estimatedSeconds,
          characterCount: [...combinedText].length,
          durationMismatch,
        },
        driver,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}
