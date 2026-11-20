import { decryptApiKey } from "@alice/core/crypto";
import { ApiError } from "@alice/core/errors";
import { DEFAULT_LOOK, lookSchema, type Look } from "@alice/core/look";
import { canRerenderJob } from "@alice/core/manual";
import {
  assertValidTransition,
  segmentsToSrt,
  type JobStatus,
  type RecapPlan,
  type TranscriptSegment,
} from "@alice/core/pipeline";
import {
  generatePostKit,
  resolveRenderDimensions,
  resolveVoiceConfig,
  segmentsToAss,
} from "@alice/core/render";
import { createAiRegistry, type AiRegistry, type Segment } from "@alice/ai";
import { prisma as defaultPrisma } from "@alice/db";
import { defaultMediaTools, type MediaTools } from "./media";
import { renderServerVideo, renderThumbnailJpeg } from "./render-server";
import { resolveSafeStoragePath, storage as defaultStorage } from "./storage";

export const PIPELINE_STAGES = [
  "probe",
  "extract",
  "transcribe",
  "translate",
  "recap-script",
  "tts",
  "captions",
  "render",
] as const;

export type PipelineStage = (typeof PIPELINE_STAGES)[number];

export const PIPELINE_STAGE_WEIGHT: Record<PipelineStage, number> = {
  probe: 3,
  extract: 7,
  transcribe: 25,
  translate: 15,
  "recap-script": 5,
  tts: 20,
  captions: 2,
  render: 23,
};

export const PIPELINE_STAGE_ATTEMPTS: Record<PipelineStage, number> = {
  probe: 1,
  extract: 2,
  transcribe: 3,
  translate: 3,
  "recap-script": 2,
  tts: 3,
  captions: 1,
  render: 1,
};

export function cumulativeProgress(stage: PipelineStage, withinStage: number): number {
  const order = PIPELINE_STAGES.indexOf(stage);
  const before = PIPELINE_STAGES.slice(0, order).reduce(
    (sum, s) => sum + PIPELINE_STAGE_WEIGHT[s],
    0,
  );
  return Math.min(
    100,
    Math.round(before + PIPELINE_STAGE_WEIGHT[stage] * Math.min(1, Math.max(0, withinStage))),
  );
}

const NON_RETRYABLE_CODES = new Set([
  "SOURCE_UNSUPPORTED",
  "SOURCE_NO_AUDIO",
  "SOURCE_TOO_LONG",
  "LINK_UNREACHABLE",
  "LINK_IP_BLOCKED",
  "KEY_INVALID_GROQ",
  "KEY_INVALID_ASSEMBLYAI",
  "GEMINI_KEY_NEEDED",
  "JOB_NOT_FOUND",
  "JOB_CANCELLED",
  "JOB_NOT_READY",
]);

export function isNonRetryableError(err: unknown): boolean {
  if (err instanceof DOMException && err.name === "AbortError") return true;
  if (err instanceof ApiError) return NON_RETRYABLE_CODES.has(err.code);
  return false;
}

const activeControllers = new Map<string, AbortController>();

export function registerJobAbort(jobId: string): AbortController {
  const existing = activeControllers.get(jobId);
  if (existing) existing.abort();
  const controller = new AbortController();
  activeControllers.set(jobId, controller);
  return controller;
}

export function clearJobAbort(jobId: string): void {
  activeControllers.delete(jobId);
}

export function abortRunningJob(jobId: string): boolean {
  const controller = activeControllers.get(jobId);
  if (!controller) return false;
  controller.abort();
  activeControllers.delete(jobId);
  return true;
}

export type JobScriptData = {
  sourceLanguage?: string;
  segments?: TranscriptSegment[];
  recap?: RecapPlan;
  narrationSeconds?: number;
};

export type PipelineDeps = {
  db?: typeof defaultPrisma;
  ai?: AiRegistry;
  media?: MediaTools;
  store?: typeof defaultStorage;
  aiMock?: boolean;
  retentionHoursFree?: number;
  retentionHoursPaid?: number;
  userKeysResolver?: (userId: string) => Promise<{
    groq?: string;
    assemblyai?: string;
    gemini?: string;
    openrouter?: string;
  }>;
};

export async function resolveUserKeysFromDb(
  db: typeof defaultPrisma,
  userId: string,
): Promise<{ groq?: string; assemblyai?: string; gemini?: string; openrouter?: string }> {
  const userKeyModel = (db as unknown as {
    userKey?: {
      findMany?: (args: { where: { userId: string } }) => Promise<
        Array<{ provider: string; cipherText: string }>
      >;
    };
  }).userKey;
  if (!userKeyModel?.findMany) return {};

  const rows = await userKeyModel.findMany({ where: { userId } });
  const secret =
    process.env.ENCRYPTION_KEY?.trim() ||
    process.env.SESSION_SECRET?.trim() ||
    "dev-only-encryption-key-change-me";
  const out: { groq?: string; assemblyai?: string; gemini?: string; openrouter?: string } = {};

  for (const row of rows) {
    try {
      const plain = decryptApiKey(row.cipherText, secret);
      if (row.provider === "GROQ") out.groq = plain;
      if (row.provider === "ASSEMBLYAI") out.assemblyai = plain;
      if (row.provider === "GEMINI") out.gemini = plain;
      if (row.provider === "OPENROUTER") out.openrouter = plain;
    } catch {
      // Skip malformed/unreadable key entry
    }
  }
  return out;
}

async function nextSettleIdempotencyKey(
  db: typeof defaultPrisma,
  jobId: string,
): Promise<string> {
  const entries = await db.ledgerEntry.findMany({ where: { jobId } });
  const existingSettles = entries.filter(
    (e) =>
      typeof e.idempotencyKey === "string" &&
      (e.idempotencyKey === `settle:${jobId}` || e.idempotencyKey.startsWith(`settle:${jobId}:r`)),
  );
  if (existingSettles.length === 0) return `settle:${jobId}`;
  return `settle:${jobId}:r${existingSettles.length}`;
}

export async function settleJobSuccess(
  jobId: string,
  patch: {
    srtPath?: string;
    outputPath?: string;
    outputBytes?: bigint;
    outputSeconds?: number;
    outputSha256?: string;
    thumbPath?: string;
    postKitPath?: string;
    renderPath?: string;
    engine?: string;
    script?: JobScriptData;
    progress?: number;
    stage?: string;
  },
  deps?: PipelineDeps,
): Promise<void> {
  const db = deps?.db ?? defaultPrisma;
  const freeHours = deps?.retentionHoursFree ?? Number(process.env.RETENTION_HOURS_FREE ?? 12);
  const paidHours = deps?.retentionHoursPaid ?? Number(process.env.RETENTION_HOURS_PAID ?? 168);

  await db.$transaction(async (tx) => {
    const job = await tx.job.findUnique({ where: { id: jobId } });
    if (!job) return;
    if (job.status === "CANCELLED" || job.status === "DONE") return;

    assertValidTransition(job.status, "DONE");

    const user = await tx.user.findUnique({ where: { id: job.userId } });
    const retHours = user?.planId === "free" ? freeHours : paidHours;
    const expiresAt = new Date(Date.now() + retHours * 3600 * 1000);

    const held = job.creditsHeld;
    if (held > 0 && user) {
      const idemKey = await nextSettleIdempotencyKey(tx as unknown as typeof defaultPrisma, job.id);
      await tx.ledgerEntry.create({
        data: {
          userId: user.id,
          type: "COMMIT",
          amount: 0,
          balanceAfter: user.credits,
          jobId: job.id,
          idempotencyKey: idemKey,
          note: `Commit ${held} credit(s) on job completion`,
        },
      });
    }

    await tx.job.update({
      where: { id: job.id },
      data: {
        status: "DONE",
        stage: patch.stage ?? job.stage ?? "render",
        progress: patch.progress ?? 100,
        srtPath: patch.srtPath ?? job.srtPath,
        outputPath: patch.outputPath ?? job.outputPath,
        outputBytes: patch.outputBytes ?? job.outputBytes,
        outputSeconds: patch.outputSeconds ?? job.outputSeconds,
        outputSha256: patch.outputSha256 ?? job.outputSha256,
        thumbPath: patch.thumbPath ?? job.thumbPath,
        postKitPath: patch.postKitPath ?? job.postKitPath,
        renderPath: patch.renderPath ?? job.renderPath,
        engine: patch.engine ?? job.engine,
        script: (patch.script ?? job.script) as object,
        creditsHeld: 0,
        creditsCharged: job.creditsCharged + held,
        finishedAt: new Date(),
        expiresAt,
      },
    });

    await tx.jobEvent.create({
      data: {
        jobId: job.id,
        stage: patch.stage ?? job.stage ?? "render",
        status: "DONE",
        level: "info",
        message: patch.renderPath
          ? `Render complete via ${patch.renderPath}`
          : "Pipeline finished — output ready for download",
      },
    });

    await tx.funnelEvent.create({
      data: {
        userId: job.userId,
        step: "job_done",
        meta: { jobId: job.id, mode: job.mode },
      },
    });
  });
}

export async function settleJobFailure(
  jobId: string,
  stage: PipelineStage,
  err: unknown,
  deps?: PipelineDeps,
): Promise<void> {
  const db = deps?.db ?? defaultPrisma;
  const code =
    err instanceof ApiError
      ? err.code
      : err instanceof DOMException && err.name === "AbortError"
        ? "JOB_CANCELLED"
        : "INTERNAL";
  const message = err instanceof Error ? err.message : "Pipeline failed";

  await db.$transaction(async (tx) => {
    const job = await tx.job.findUnique({ where: { id: jobId } });
    if (!job) return;
    if (
      job.status === "CANCELLED" ||
      job.status === "FAILED" ||
      job.status === "DONE" ||
      job.status === "EXPIRED"
    ) {
      return;
    }

    const targetStatus: JobStatus = code === "JOB_CANCELLED" ? "CANCELLED" : "FAILED";
    assertValidTransition(job.status, targetStatus);

    const claimed = await tx.job.updateMany({
      where: {
        id: job.id,
        status: { notIn: ["DONE", "FAILED", "CANCELLED", "EXPIRED"] },
      },
      data: {
        status: targetStatus,
        stage,
        errorCode: code,
        errorMessage: message.slice(0, 500),
        creditsHeld: 0,
        finishedAt: new Date(),
      },
    });
    if (claimed.count === 0) return;

    if (job.creditsHeld > 0) {
      const idemKey = await nextSettleIdempotencyKey(tx as unknown as typeof defaultPrisma, job.id);
      const updatedUser = await tx.user.update({
        where: { id: job.userId },
        data: { credits: { increment: job.creditsHeld } },
      });
      await tx.ledgerEntry.create({
        data: {
          userId: job.userId,
          type: "REFUND",
          amount: job.creditsHeld,
          balanceAfter: updatedUser.credits,
          jobId: job.id,
          idempotencyKey: idemKey,
          note: `Refund on ${targetStatus.toLowerCase()} at stage ${stage} (${code})`,
        },
      });
    }

    await tx.jobEvent.create({
      data: {
        jobId: job.id,
        stage,
        status: targetStatus,
        level: "error",
        message: message.slice(0, 500),
        meta: { code },
      },
    });
  });
}

export async function runStage(
  stage: PipelineStage,
  jobId: string,
  opts?: { signal?: AbortSignal; deps?: PipelineDeps },
): Promise<{ nextStage: PipelineStage | null; status: JobStatus }> {
  const db = opts?.deps?.db ?? defaultPrisma;
  const ai = opts?.deps?.ai ?? createAiRegistry({ aiMock: opts?.deps?.aiMock });
  const media = opts?.deps?.media ?? defaultMediaTools;
  const store = opts?.deps?.store ?? defaultStorage;
  const aiMock = opts?.deps?.aiMock ?? process.env.AI_MOCK !== "false";
  const signal = opts?.signal;

  const job = await db.job.findUnique({ where: { id: jobId } });
  if (!job) throw new ApiError("JOB_NOT_FOUND", "Job not found.");
  if (job.status === "CANCELLED") {
    return { nextStage: null, status: "CANCELLED" };
  }
  if (job.status === "DONE" || job.status === "EXPIRED") {
    return { nextStage: null, status: job.status as JobStatus };
  }

  if (stage === "probe" && job.status === "QUEUED") {
    assertValidTransition(job.status, "RUNNING");
    await db.job.update({
      where: { id: job.id },
      data: {
        status: "RUNNING",
        stage: "probe",
        progress: cumulativeProgress("probe", 0.1),
        startedAt: job.startedAt ?? new Date(),
      },
    });
  } else if (stage === "render" && job.status === "AWAITING_BROWSER_RENDER") {
    assertValidTransition(job.status, "RUNNING");
    await db.job.update({
      where: { id: job.id },
      data: {
        status: "RUNNING",
        stage: "render",
        progress: cumulativeProgress("render", 0.1),
      },
    });
  } else {
    await db.job.update({
      where: { id: job.id },
      data: { stage, progress: cumulativeProgress(stage, 0.1) },
    });
  }

  await db.jobEvent.create({
    data: {
      jobId: job.id,
      stage,
      status: "RUNNING",
      level: "info",
      message: `Stage started: ${stage}`,
    },
  });

  if (signal?.aborted) {
    throw new DOMException("Cancelled", "AbortError");
  }

  switch (stage) {
    case "probe": {
      const user = await db.user.findUnique({ where: { id: job.userId } });
      const plan = user ? await db.plan.findUnique({ where: { id: user.planId } }) : null;
      const maxLenMin = plan?.maxLenMin ?? Number(process.env.MAX_VIDEO_MINUTES ?? 15);

      let probeResult;
      let resolvedSourcePath = job.sourcePath ?? `jobs/${job.id}/source.bin`;

      if (job.sourceKind === "LINK") {
        if (!job.sourceUrl) {
          throw new ApiError("LINK_UNREACHABLE", "Missing video URL.");
        }
        resolvedSourcePath = `jobs/${job.id}/source.bin`;
        const absOut = resolveSafeStoragePath(resolvedSourcePath);
        probeResult = await media.downloadLink({
          url: job.sourceUrl,
          outAbsPath: absOut,
          maxLenMin,
          aiMock,
          signal,
        });
      } else {
        const absIn = resolveSafeStoragePath(resolvedSourcePath);
        probeResult = await media.probe({
          absPath: absIn,
          sourceKind: job.sourceKind === "AUDIO" ? "AUDIO" : "VIDEO",
          durationHintSec: job.sourceSeconds,
          maxLenMin,
          aiMock,
          signal,
        });
      }

      await db.job.update({
        where: { id: job.id },
        data: {
          sourcePath: resolvedSourcePath,
          sourceSeconds: probeResult.durationSeconds,
          progress: cumulativeProgress("probe", 1),
        },
      });
      await db.jobEvent.create({
        data: {
          jobId: job.id,
          stage: "probe",
          status: "RUNNING",
          level: "info",
          message: `Media verified (${Math.round(probeResult.durationSeconds)}s, ${probeResult.format})`,
        },
      });
      return { nextStage: "extract", status: "RUNNING" };
    }

    case "extract": {
      const srcRel = job.sourcePath ?? `jobs/${job.id}/source.bin`;
      const audioRel = `jobs/${job.id}/audio.wav`;
      await media.extractAudio({
        sourceAbsPath: resolveSafeStoragePath(srcRel),
        outAudioAbsPath: resolveSafeStoragePath(audioRel),
        sourceKind: job.sourceKind === "AUDIO" ? "AUDIO" : job.sourceKind === "LINK" ? "LINK" : "VIDEO",
        aiMock,
        signal,
      });

      await db.job.update({
        where: { id: job.id },
        data: { progress: cumulativeProgress("extract", 1) },
      });
      await db.jobEvent.create({
        data: {
          jobId: job.id,
          stage: "extract",
          status: "RUNNING",
          level: "info",
          message: "16 kHz mono audio ready",
        },
      });
      return { nextStage: "transcribe", status: "RUNNING" };
    }

    case "transcribe": {
      const audioBuf = await store.readFile(`jobs/${job.id}/audio.wav`);
      const userKeys =
        job.mode === "MANUAL"
          ? opts?.deps?.userKeysResolver
            ? await opts.deps.userKeysResolver(job.userId)
            : await resolveUserKeysFromDb(db, job.userId)
          : undefined;

      const sttRes = await ai.transcribe(
        {
          audio: audioBuf,
          languageCode: job.sourceLang ?? undefined,
          durationHintSec: job.sourceSeconds ?? 30,
        },
        { mode: job.mode, userKeys, signal },
      );

      if (sttRes.fallback) {
        await db.jobEvent.create({
          data: {
            jobId: job.id,
            stage: "transcribe",
            status: "RUNNING",
            level: "warn",
            message: `Switched STT provider ${sttRes.fallback.from} -> ${sttRes.fallback.to}`,
            meta: sttRes.fallback,
          },
        });
      }

      const nextScript: JobScriptData = {
        ...((job.script as JobScriptData | null) ?? {}),
        sourceLanguage: sttRes.language,
        segments: sttRes.segments,
      };

      if (job.mode === "MANUAL") {
        const draftSrt = segmentsToSrt(sttRes.segments, sttRes.language);
        const srtRel = `jobs/${job.id}/subtitles.srt`;
        await store.writeFile(srtRel, draftSrt);

        assertValidTransition("RUNNING", "AWAITING_TRANSLATION");
        await db.job.update({
          where: { id: job.id },
          data: {
            status: "AWAITING_TRANSLATION",
            stage: "translate",
            progress: cumulativeProgress("transcribe", 1),
            sourceLang: job.sourceLang ?? sttRes.language,
            srtPath: srtRel,
            script: nextScript as object,
          },
        });
        await db.jobEvent.create({
          data: {
            jobId: job.id,
            stage: "transcribe",
            status: "AWAITING_TRANSLATION",
            level: "info",
            message: `Transcribed ${sttRes.segments.length} segments via ${sttRes.provider} — awaiting manual translation`,
            meta: {
              provider: sttRes.provider,
              usedUserKey: sttRes.provider.startsWith("user-"),
            },
          },
        });
        return { nextStage: null, status: "AWAITING_TRANSLATION" };
      }

      await db.job.update({
        where: { id: job.id },
        data: {
          progress: cumulativeProgress("transcribe", 1),
          sourceLang: job.sourceLang ?? sttRes.language,
          script: nextScript as object,
        },
      });
      await db.jobEvent.create({
        data: {
          jobId: job.id,
          stage: "transcribe",
          status: "RUNNING",
          level: "info",
          message: `Transcribed ${sttRes.segments.length} segments via ${sttRes.provider}`,
          meta: {
            provider: sttRes.provider,
            usedUserKey: sttRes.provider.startsWith("user-"),
          },
        },
      });
      return { nextStage: "translate", status: "RUNNING" };
    }

    case "translate": {
      const currentScript = (job.script as JobScriptData | null) ?? {};
      const segments: Segment[] = currentScript.segments ?? [];
      if (segments.length === 0) {
        throw new ApiError("SOURCE_NO_AUDIO", "No speech segments to translate.");
      }

      const userKeys =
        job.mode === "MANUAL"
          ? opts?.deps?.userKeysResolver
            ? await opts.deps.userKeysResolver(job.userId)
            : await resolveUserKeysFromDb(db, job.userId)
          : undefined;

      const trRes = await ai.translate(
        {
          segments,
          from: job.sourceLang ?? currentScript.sourceLanguage ?? "en",
          to: job.lang,
          style: job.mode === "SUBTITLE" ? "literal" : "recap",
        },
        { mode: job.mode, userKeys, signal },
      );

      if (trRes.fallback) {
        await db.jobEvent.create({
          data: {
            jobId: job.id,
            stage: "translate",
            status: "RUNNING",
            level: "warn",
            message: `Switched translate provider ${trRes.fallback.from} -> ${trRes.fallback.to}`,
            meta: trRes.fallback,
          },
        });
      }

      const nextScript: JobScriptData = {
        ...currentScript,
        segments: trRes.segments,
      };

      await db.job.update({
        where: { id: job.id },
        data: {
          progress: cumulativeProgress("translate", 1),
          script: nextScript as object,
        },
      });
      await db.jobEvent.create({
        data: {
          jobId: job.id,
          stage: "translate",
          status: "RUNNING",
          level: "info",
          message: `Translated ${trRes.segments.length} segments (${trRes.cacheHits} cached)`,
          meta: {
            provider: trRes.provider,
            usedUserKey: trRes.provider.startsWith("user-"),
            cacheHits: trRes.cacheHits,
          },
        },
      });

      const nextStage: PipelineStage =
        job.mode === "AI" || job.mode === "PRO" ? "recap-script" : "captions";
      return { nextStage, status: "RUNNING" };
    }

    case "recap-script": {
      const currentScript = (job.script as JobScriptData | null) ?? {};
      const segments = currentScript.segments ?? [];
      const plan = await ai.planRecap(
        {
          segments,
          durationSeconds: job.sourceSeconds ?? 60,
          mode: job.mode === "PRO" ? "PRO" : "AI",
          lang: job.lang,
        },
        { signal },
      );

      const nextScript: JobScriptData = {
        ...currentScript,
        recap: plan,
      };
      await db.job.update({
        where: { id: job.id },
        data: {
          progress: cumulativeProgress("recap-script", 1),
          script: nextScript as object,
        },
      });
      await db.jobEvent.create({
        data: {
          jobId: job.id,
          stage: "recap-script",
          status: "RUNNING",
          level: "info",
          message: `Planned recap (${plan.keep.length} clip ranges)`,
        },
      });
      return { nextStage: "tts", status: "RUNNING" };
    }

    case "tts": {
      const currentScript = (job.script as JobScriptData | null) ?? {};
      const segments = currentScript.segments ?? [];
      const narrationText = segments
        .map((s) => (s.translated ?? s.text ?? "").trim())
        .filter(Boolean)
        .join(" ");

      const voice = resolveVoiceConfig(job.voiceId, job.lang);
      const look = lookSchema.parse(job.look ?? DEFAULT_LOOK);

      const ttsRes = await ai.synthesizeTts(
        {
          text: narrationText || "Recap narration.",
          voiceId: voice.id,
          rate: look.speed,
        },
        { signal },
      );

      if (ttsRes.fallback) {
        await db.jobEvent.create({
          data: {
            jobId: job.id,
            stage: "tts",
            status: "RUNNING",
            level: "warn",
            message: `Switched TTS provider ${ttsRes.fallback.from} -> ${ttsRes.fallback.to}`,
            meta: ttsRes.fallback,
          },
        });
      }

      await store.writeFile(`jobs/${job.id}/narration.wav`, ttsRes.audio);

      const nextScript: JobScriptData = {
        ...currentScript,
        narrationSeconds: ttsRes.seconds,
      };
      await db.job.update({
        where: { id: job.id },
        data: {
          progress: cumulativeProgress("tts", 1),
          script: nextScript as object,
        },
      });
      await db.jobEvent.create({
        data: {
          jobId: job.id,
          stage: "tts",
          status: "RUNNING",
          level: "info",
          message: `Voiceover ready (${Math.round(ttsRes.seconds)}s via ${ttsRes.provider})`,
        },
      });
      return { nextStage: "captions", status: "RUNNING" };
    }

    case "captions": {
      const currentScript = (job.script as JobScriptData | null) ?? {};
      const segments = currentScript.segments ?? [];
      const look = lookSchema.parse(job.look ?? DEFAULT_LOOK);
      const dims = resolveRenderDimensions(look.ratio, look.quality);

      const srtText = segmentsToSrt(segments, job.lang);
      const srtRel = `jobs/${job.id}/subtitles.srt`;
      await store.writeFile(srtRel, srtText);

      const assText = segmentsToAss(segments, look, job.lang, dims);
      await store.writeFile(`jobs/${job.id}/captions.ass`, assText);

      const postKitText = generatePostKit({
        title: currentScript.recap?.title ?? job.sourceName ?? "Video Recap",
        hook: currentScript.recap?.hook,
        segments,
        lang: job.lang,
      });
      const postKitRel = `jobs/${job.id}/postkit.txt`;
      await store.writeFile(postKitRel, postKitText);

      if (job.mode === "SUBTITLE" || job.mode === "MANUAL") {
        await settleJobSuccess(
          job.id,
          {
            srtPath: srtRel,
            postKitPath: postKitRel,
            script: currentScript,
            progress: 100,
            stage: "captions",
          },
          opts?.deps,
        );
        return { nextStage: null, status: "DONE" };
      }

      // AI / PRO: captions, ASS, narration & PostKit ready -> hand off to 3-path render ladder
      assertValidTransition("RUNNING", "AWAITING_BROWSER_RENDER");
      await db.job.update({
        where: { id: job.id },
        data: {
          status: "AWAITING_BROWSER_RENDER",
          stage: "render",
          progress: cumulativeProgress("captions", 1),
          srtPath: srtRel,
          postKitPath: postKitRel,
        },
      });
      await db.jobEvent.create({
        data: {
          jobId: job.id,
          stage: "captions",
          status: "AWAITING_BROWSER_RENDER",
          level: "info",
          message: "Captions & narration ready — awaiting browser or server render",
        },
      });
      return { nextStage: null, status: "AWAITING_BROWSER_RENDER" };
    }

    case "render": {
      const currentScript = (job.script as JobScriptData | null) ?? {};
      const segments = currentScript.segments ?? [];
      const look = lookSchema.parse(job.look ?? DEFAULT_LOOK);
      const dims = resolveRenderDimensions(look.ratio, look.quality);

      const assRel = `jobs/${job.id}/captions.ass`;
      if (!(await store.stat(assRel))) {
        await store.writeFile(assRel, segmentsToAss(segments, look, job.lang, dims));
      }

      const postKitRel = job.postKitPath ?? `jobs/${job.id}/postkit.txt`;
      if (!(await store.stat(postKitRel))) {
        await store.writeFile(
          postKitRel,
          generatePostKit({
            title: currentScript.recap?.title ?? job.sourceName ?? "Video Recap",
            hook: currentScript.recap?.hook,
            segments,
            lang: job.lang,
          }),
        );
      }

      const srtRel = job.srtPath ?? `jobs/${job.id}/subtitles.srt`;
      if (!(await store.stat(srtRel))) {
        await store.writeFile(srtRel, segmentsToSrt(segments, job.lang));
      }

      const narrationRel = `jobs/${job.id}/narration.wav`;
      const hasNarration = Boolean(await store.stat(narrationRel));
      const srcRel = job.sourcePath ?? `jobs/${job.id}/source.bin`;
      const outRel = `jobs/${job.id}/output.mp4`;
      const thumbRel = `jobs/${job.id}/thumb.jpg`;

      const rendered = await renderServerVideo({
        sourceAbsPath: resolveSafeStoragePath(srcRel),
        narrationAbsPath: hasNarration ? resolveSafeStoragePath(narrationRel) : null,
        assAbsPath: resolveSafeStoragePath(assRel),
        outVideoAbsPath: resolveSafeStoragePath(outRel),
        look,
        dims,
        durationSeconds: currentScript.narrationSeconds ?? job.sourceSeconds ?? 30,
        aiMock,
        signal,
      });

      await renderThumbnailJpeg({
        sourceAbsPath: resolveSafeStoragePath(srcRel),
        outThumbAbsPath: resolveSafeStoragePath(thumbRel),
        aiMock,
        signal,
      });

      await settleJobSuccess(
        job.id,
        {
          srtPath: srtRel,
          outputPath: outRel,
          outputBytes: BigInt(rendered.bytes),
          outputSeconds: rendered.seconds,
          outputSha256: rendered.sha256,
          thumbPath: thumbRel,
          postKitPath: postKitRel,
          renderPath: "server",
          engine: "ffmpeg-server",
          progress: 100,
          stage: "render",
        },
        opts?.deps,
      );

      return { nextStage: null, status: "DONE" };
    }
  }
}

export async function runJobPipeline(
  jobId: string,
  opts?: {
    startStage?: PipelineStage;
    retryDelayMs?: number;
    deps?: PipelineDeps;
  },
): Promise<{ status: JobStatus }> {
  const controller = registerJobAbort(jobId);
  const retryDelay = opts?.retryDelayMs ?? 1500;
  let currentStage: PipelineStage | null = opts?.startStage ?? "probe";
  let lastStatus: JobStatus = "QUEUED";

  try {
    while (currentStage) {
      if (controller.signal.aborted) {
        await settleJobFailure(
          jobId,
          currentStage,
          new DOMException("Cancelled", "AbortError"),
          opts?.deps,
        );
        return { status: "CANCELLED" };
      }

      const maxAttempts = PIPELINE_STAGE_ATTEMPTS[currentStage];
      let attempt = 0;
      let outcome: { nextStage: PipelineStage | null; status: JobStatus } | null = null;

      while (attempt < maxAttempts) {
        attempt += 1;
        try {
          outcome = await runStage(currentStage, jobId, {
            signal: controller.signal,
            deps: opts?.deps,
          });
          break;
        } catch (err) {
          if (attempt >= maxAttempts || isNonRetryableError(err)) {
            await settleJobFailure(jobId, currentStage, err, opts?.deps);
            const db = opts?.deps?.db ?? defaultPrisma;
            const latest = await db.job.findUnique({ where: { id: jobId } });
            return { status: (latest?.status as JobStatus) ?? "FAILED" };
          }
          if (retryDelay > 0) {
            await new Promise((r) => setTimeout(r, retryDelay * attempt));
          }
        }
      }

      if (!outcome) break;
      lastStatus = outcome.status;
      currentStage = outcome.nextStage;
    }

    return { status: lastStatus };
  } finally {
    clearJobAbort(jobId);
  }
}

/**
 * Re-renders an existing DONE job with an updated Look/Voice without re-running STT or charging extra credits (plan §17 T6.4).
 * Throws RERENDER_UNAVAILABLE (409) if artifacts or transcript segments are missing/expired.
 */
export async function rerenderJobWithLook(
  jobId: string,
  opts: {
    look: Look;
    voiceId?: string;
    lang?: string;
    deps?: PipelineDeps;
  },
) {
  const db = opts.deps?.db ?? defaultPrisma;
  const store = opts.deps?.store ?? defaultStorage;
  const ai = opts.deps?.ai ?? createAiRegistry({ aiMock: opts.deps?.aiMock });
  const aiMock = opts.deps?.aiMock ?? process.env.AI_MOCK !== "false";

  const job = await db.job.findUnique({ where: { id: jobId } });
  if (!job) throw new ApiError("JOB_NOT_FOUND", "Job not found.");

  const check = canRerenderJob(job);
  if (!check.ok) {
    throw new ApiError("RERENDER_UNAVAILABLE", check.reason);
  }

  const nextLook = lookSchema.parse(opts.look);
  const nextLang = opts.lang ?? job.lang;
  const nextVoiceId = opts.voiceId ?? job.voiceId;
  const currentScript = (job.script as JobScriptData | null) ?? {};
  const segments = currentScript.segments ?? [];
  const dims = resolveRenderDimensions(nextLook.ratio, nextLook.quality);

  const srtRel = `jobs/${job.id}/subtitles.srt`;
  const assRel = `jobs/${job.id}/captions.ass`;
  const postKitRel = `jobs/${job.id}/postkit.txt`;

  await store.writeFile(srtRel, segmentsToSrt(segments, nextLang));
  await store.writeFile(assRel, segmentsToAss(segments, nextLook, nextLang, dims));
  await store.writeFile(
    postKitRel,
    generatePostKit({
      title: currentScript.recap?.title ?? job.sourceName ?? "Video Recap",
      hook: currentScript.recap?.hook,
      segments,
      lang: nextLang,
    }),
  );

  let outputPath = job.outputPath;
  let outputBytes = job.outputBytes;
  let outputSeconds = job.outputSeconds;
  let outputSha256 = job.outputSha256;
  let thumbPath = job.thumbPath;
  let renderPath = job.renderPath;
  let engine = job.engine;
  let updatedScript: JobScriptData = currentScript;

  if (job.mode === "AI" || job.mode === "PRO") {
    const srcRel = job.sourcePath;
    if (!srcRel || !(await store.stat(srcRel))) {
      throw new ApiError(
        "RERENDER_UNAVAILABLE",
        "There is no saved source media to re-render this video.",
      );
    }

    const narrationRel = `jobs/${job.id}/narration.wav`;
    const prevLook = lookSchema.parse(job.look ?? DEFAULT_LOOK);
    const needTts =
      nextVoiceId !== job.voiceId ||
      nextLang !== job.lang ||
      Math.abs(nextLook.speed - prevLook.speed) > 0.01 ||
      !(await store.stat(narrationRel));

    if (needTts) {
      const narrationText = segments
        .map((s) => (s.translated ?? s.text ?? "").trim())
        .filter(Boolean)
        .join(" ");
      const voice = resolveVoiceConfig(nextVoiceId, nextLang);
      const ttsRes = await ai.synthesizeTts({
        text: narrationText || "Recap narration.",
        voiceId: voice.id,
        rate: nextLook.speed,
      });
      await store.writeFile(narrationRel, ttsRes.audio);
      updatedScript = { ...currentScript, narrationSeconds: ttsRes.seconds };
    }

    const hasNarration = Boolean(await store.stat(narrationRel));
    const outRel = `jobs/${job.id}/output.mp4`;
    const thumbRel = `jobs/${job.id}/thumb.jpg`;

    const rendered = await renderServerVideo({
      sourceAbsPath: resolveSafeStoragePath(srcRel),
      narrationAbsPath: hasNarration ? resolveSafeStoragePath(narrationRel) : null,
      assAbsPath: resolveSafeStoragePath(assRel),
      outVideoAbsPath: resolveSafeStoragePath(outRel),
      look: nextLook,
      dims,
      durationSeconds: updatedScript.narrationSeconds ?? job.sourceSeconds ?? 30,
      aiMock,
    });

    await renderThumbnailJpeg({
      sourceAbsPath: resolveSafeStoragePath(srcRel),
      outThumbAbsPath: resolveSafeStoragePath(thumbRel),
      aiMock,
    });

    outputPath = outRel;
    outputBytes = BigInt(rendered.bytes);
    outputSeconds = rendered.seconds;
    outputSha256 = rendered.sha256;
    thumbPath = thumbRel;
    renderPath = "server";
    engine = "ffmpeg-server";
  }

  const updated = await db.$transaction(async (tx) => {
    const row = await tx.job.update({
      where: { id: job.id },
      data: {
        lang: nextLang,
        voiceId: nextVoiceId,
        fontId: nextLook.fontId,
        look: nextLook as object,
        script: updatedScript as object,
        srtPath: srtRel,
        postKitPath: postKitRel,
        outputPath,
        outputBytes,
        outputSeconds,
        outputSha256,
        thumbPath,
        renderPath,
        engine,
      },
    });

    await tx.jobEvent.create({
      data: {
        jobId: job.id,
        stage: "render",
        status: "DONE",
        level: "info",
        message: `Re-rendered Look (${nextLook.ratio}, ${nextLook.quality}, ${nextLook.fontId})`,
        meta: { rerender: true, ratio: nextLook.ratio, quality: nextLook.quality },
      },
    });

    return row;
  });

  return updated;
}
