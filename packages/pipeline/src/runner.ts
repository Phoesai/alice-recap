import { randomUUID } from "node:crypto";
import path from "node:path";
import fs from "node:fs/promises";
import type { AiEnginePreference } from "@alice/core/ai-gateway";
import { ADMIN_UNLIMITED_MAX_LEN_MIN, isUnlimitedAdmin } from "@alice/core/credit";
import { decryptApiKey, decryptCookieSecret } from "@alice/core/crypto";
import { ApiError } from "@alice/core/errors";
import { autoAssignDubbingCuesToCast, castVoiceModelForLanguage, defaultCastGenderForSpeaker, findCastVoiceSlot, DEFAULT_LOOK, lookSchema, resolveLookSplitSeconds, type Look } from "@alice/core/look";
import { canRerenderJob } from "@alice/core/manual";
import {
  applyCharacterReplacements,
  assertValidTransition,
  buildFallbackCreatorPostKit,
  creatorPostKitToText,
  buildSubtitleSegmentsForLook,
  dubbingCuesToSegments,
  getOrderedRecapClips,
  hasTargetLanguageScript,
  remapSegmentsToRecapTimeline,
  sanitizeMovieTitle,
  isNoSpeechOrBgmText,
  skipNoSpeechOrBgmSegments,
  withAutoRetry,
  segmentsToSrt,
  type DubbingCue,
  type JobStatus,
  type PartSpeechRate,
  type MovieContext,
  type RecapPlan,
  type RecapSplitPart,
  type TranscriptSegment,
} from "@alice/core/pipeline";
import {
  DEFAULT_SOURCE_DUCK_VOLUME,
  generatePostKit,
  resolveEffectiveRenderDimensions,
  resolveVoiceConfig,
  resolveVoiceProsody,
  segmentsToAss,
  shapeTtsTextForProsody,
} from "@alice/core/render";
import { detectCookiePlatformForUrl } from "@alice/core/upload";
import {
  createAiRegistry,
  ensureProRecapLocalized,
  classifyTerminalProviderFailure,
  redactSecrets,
  inferHeuristicMovieContext,
  resolveVoiceProfileTarget,
  type AiRegistry,
  type Segment,
  type UserVoiceProfileRef,
} from "@alice/ai";
import { getRuntimeEnvValue, prisma as defaultPrisma } from "@alice/db";
import { defaultMediaTools, type MediaTools } from "./media";
import { renderServerVideo, renderThumbnailJpeg, splitVideoIntoParts } from "./render-server";
import {
  createScopedTempDir,
  resolveSafeStoragePath,
  storage as defaultStorage,
} from "./storage";
import { readTtsClip, writeTtsClip } from "./tts-cache";
import { notifyTelegramJobStage, type TelegramJobRef } from "./telegram";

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
  probe: 15,
  extract: 5,
  transcribe: 25,
  translate: 15,
  "recap-script": 5,
  tts: 15,
  captions: 2,
  render: 18,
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
  "SOURCE_FILE_MISSING",
  "SOURCE_NO_AUDIO",
  "SOURCE_TOO_LONG",
  "LINK_UNREACHABLE",
  "LINK_IP_BLOCKED",
  "CLOUD_IP_BLOCKED",
  "KEY_INVALID_GROQ",
  "KEY_INVALID_ASSEMBLYAI",
  "GEMINI_KEY_NEEDED",
  "JOB_NOT_FOUND",
  "JOB_CANCELLED",
  "JOB_NOT_READY",
]);

export const TTS_SEGMENT_TIMEOUT_MS = 95_000;
export const TTS_SEGMENT_CONCURRENCY = 2;
export const TTS_SEGMENT_TIMEOUT_RETRIES = 0;

export const STAGE_TIMEOUT_MS = {
  probe: 90_000,
  extract: 120_000,
  storage: 30_000,
  stt: 60_000,
  translate: 180_000,
  tts: 240_000,
  render: 300_000,
} as const;

export async function withStageTimeout<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  ms: number,
  label: string,
  callerSignal?: AbortSignal,
): Promise<T> {
  const controller = new AbortController();
  if (callerSignal?.aborted) {
    const reason = callerSignal.reason ?? new DOMException("Aborted", "AbortError");
    controller.abort(reason);
    throw reason;
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  const clearTimeoutTimer = () => {
    if (timer) {
      clearTimeout(timer);
      timer = undefined;
    }
  };
  let onCallerAbort: (() => void) | undefined;
  const callerAbortPromise = new Promise<never>((_, reject) => {
    if (!callerSignal) return;
    onCallerAbort = () => {
      const reason = callerSignal.reason ?? new DOMException("Aborted", "AbortError");
      clearTimeoutTimer();
      reject(reason);
      controller.abort(reason);
    };
    callerSignal.addEventListener("abort", onCallerAbort, { once: true });
  });
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const timeoutError = new ApiError(
        "INTERNAL",
        `${label} timed out after ${Math.round(ms / 1000)}s.`,
      );
      reject(timeoutError);
      controller.abort(timeoutError);
    }, ms);
  });
  let rawOperationPromise: Promise<T>;
  try {
    rawOperationPromise = Promise.resolve(operation(controller.signal));
  } catch (err) {
    rawOperationPromise = Promise.reject(err);
  }
  const operationPromise = rawOperationPromise.then(
    (value) => {
      clearTimeoutTimer();
      return value;
    },
    (err: unknown) => {
      clearTimeoutTimer();
      throw err;
    },
  );

  try {
    return await Promise.race([operationPromise, callerAbortPromise, timeoutPromise]);
  } catch (err) {
    if (controller.signal.aborted) {
      // Let signal-aware work finish its abort/cleanup handlers before this stage
      // rejects and the worker can retry it.
      await operationPromise.catch(() => {});
    }
    throw err;
  } finally {
    clearTimeoutTimer();
    if (callerSignal && onCallerAbort) {
      callerSignal.removeEventListener("abort", onCallerAbort);
    }
  }
}

export function isNonRetryableError(err: unknown): boolean {
  if (err instanceof DOMException && err.name === "AbortError") return true;
  if (err instanceof ApiError) {
    if (NON_RETRYABLE_CODES.has(err.code)) return true;
    const httpStatus = typeof err.details?.httpStatus === "number" ? err.details.httpStatus : undefined;
    const terminal = classifyTerminalProviderFailure({
      httpStatus,
      detail: err.details?.detail,
      message: err.message,
    });
    // Gemini TTS 400/401/402/403 responses are deterministic for the same key/request.
    return Boolean(terminal) || (err.details?.provider === "gemini" && [400, 401, 402, 403].includes(httpStatus ?? 0));
  }
  return false;
}

const activeControllers = new Map<string, AbortController>();
const activeRunTokens = new Map<string, string>();
const recoveryLocks = new Set<string>();

export type EphemeralUserKeys = {
  groq?: string;
  assemblyai?: string;
  gemini?: string;
  openrouter?: string;
  openai?: string;
  openaiBaseUrl?: string;
  geminiKeys?: string[];
  groqKeys?: string[];
  assemblyaiKeys?: string[];
};

export const EPHEMERAL_KEYS_TTL_MS = 60 * 60 * 1000;
const EPHEMERAL_KEYS_SWEEP_INTERVAL_MS = 60 * 1000;
const ephemeralJobKeys = new Map<
  string,
  { keys: EphemeralUserKeys; expiresAt: number }
>();

export function sweepExpiredEphemeralJobKeys(now = Date.now()): number {
  let removed = 0;
  for (const [jobId, entry] of ephemeralJobKeys) {
    if (entry.expiresAt <= now) {
      ephemeralJobKeys.delete(jobId);
      removed += 1;
    }
  }
  return removed;
}

const ephemeralKeySweepTimer = setInterval(
  () => sweepExpiredEphemeralJobKeys(),
  EPHEMERAL_KEYS_SWEEP_INTERVAL_MS,
);
ephemeralKeySweepTimer.unref?.();

/**
 * Registers browser-local BYOK keys strictly in process memory for a single
 * job execution (never written to the database or storage).
 */
export function registerEphemeralJobKeys(
  jobId: string,
  keys?: EphemeralUserKeys | null,
): void {
  if (!keys) return;
  const cleaned: EphemeralUserKeys = {
    ...(keys.groq?.trim() ? { groq: keys.groq.trim() } : {}),
    ...(keys.assemblyai?.trim() ? { assemblyai: keys.assemblyai.trim() } : {}),
    ...(keys.gemini?.trim() ? { gemini: keys.gemini.trim() } : {}),
    ...(keys.openrouter?.trim() ? { openrouter: keys.openrouter.trim() } : {}),
    ...(keys.openai?.trim() ? { openai: keys.openai.trim() } : {}),
    ...(keys.openaiBaseUrl?.trim() ? { openaiBaseUrl: keys.openaiBaseUrl.trim() } : {}),
    ...(keys.geminiKeys?.length ? { geminiKeys: keys.geminiKeys.map((key) => key.trim()).filter(Boolean) } : {}),
    ...(keys.groqKeys?.length ? { groqKeys: keys.groqKeys.map((key) => key.trim()).filter(Boolean) } : {}),
    ...(keys.assemblyaiKeys?.length ? { assemblyaiKeys: keys.assemblyaiKeys.map((key) => key.trim()).filter(Boolean) } : {}),
  };
  if (Object.keys(cleaned).length === 0) return;
  ephemeralJobKeys.set(jobId, {
    keys: cleaned,
    expiresAt: Date.now() + EPHEMERAL_KEYS_TTL_MS,
  });
}

export function getEphemeralJobKeys(jobId: string): EphemeralUserKeys | undefined {
  const entry = ephemeralJobKeys.get(jobId);
  if (!entry) return undefined;
  if (Date.now() > entry.expiresAt) {
    ephemeralJobKeys.delete(jobId);
    return undefined;
  }
  return entry.keys;
}

export function clearEphemeralJobKeys(jobId: string, expectedKeys?: EphemeralUserKeys): void {
  const entry = ephemeralJobKeys.get(jobId);
  if (expectedKeys && entry?.keys !== expectedKeys) return;
  ephemeralJobKeys.delete(jobId);
}

export const STALLED_JOB_THRESHOLD_MS = 45_000;
export const HEARTBEAT_INTERVAL_MS = 15_000;

export const RECOVERABLE_STALLED_STATUSES = new Set<string>([
  "QUEUED",
  "RUNNING",
  "PROBING",
  "TRANSCRIBING",
  "TRANSLATING",
  "SYNTHESIZING",
]);

export function isInlineQueueMode(
  rawEnv: Record<string, string | undefined> = process.env,
): boolean {
  const inlineFlag = String(rawEnv.INLINE_QUEUE ?? "").trim().toLowerCase();
  if (inlineFlag === "1" || inlineFlag === "true" || inlineFlag === "yes") {
    return true;
  }
  return !rawEnv.REDIS_URL?.trim();
}

export function isJobActiveInMemory(jobId: string): boolean {
  return activeControllers.has(jobId) || recoveryLocks.has(jobId);
}

export function clearRecoveryLocksForTests(): void {
  recoveryLocks.clear();
}

export function resolveResumeStageFromJob(
  status: string,
  stage?: string | null,
): PipelineStage {
  if (stage && (PIPELINE_STAGES as readonly string[]).includes(stage)) {
    return stage as PipelineStage;
  }
  switch (status.toUpperCase()) {
    case "PROBING":
      return "probe";
    case "TRANSCRIBING":
      return "transcribe";
    case "TRANSLATING":
      return "translate";
    case "SYNTHESIZING":
      return "tts";
    default:
      return "probe";
  }
}

export type CheckpointResumePlan = {
  startStage: PipelineStage;
  completedCheckpoints: string[];
  awaitingTranslation?: boolean;
  awaitingReview?: boolean;
};

/**
 * Inspects saved disk/storage & JSON checkpoints on a job (`sourcePath`,
 * `wavPath`, `sttSegments`, `translatedSegments`, `recapScript`, `dubbingCues`,
 * `ttsAudioPath`, `captions.ass`) and selects the exact stage to resume from
 * without re-running already completed stages.
 */
export async function resolveCheckpointResumeStage(
  job: {
    id: string;
    mode: string;
    status: string;
    stage?: string | null;
    sourceKind?: string | null;
    sourcePath?: string | null;
    sourceSeconds?: number | null;
    srtPath?: string | null;
    postKitPath?: string | null;
    voiceId?: string | null;
    script?: unknown;
  },
  store: typeof defaultStorage = defaultStorage,
): Promise<CheckpointResumePlan> {
  const completed: string[] = [];
  const script = (job.script as JobScriptData | null) ?? {};

  const sourceRel = job.sourcePath ?? `jobs/${job.id}/source.bin`;
  const sourceStat = job.sourcePath ? await store.stat(sourceRel).catch(() => null) : null;
  if (!sourceStat || sourceStat.size <= 0) {
    return { startStage: "probe", completedCheckpoints: completed };
  }
  completed.push("sourcePath");

  const wavStat = await store.stat(`jobs/${job.id}/audio.wav`).catch(() => null);
  if (!wavStat || wavStat.size <= 0) {
    return { startStage: "extract", completedCheckpoints: completed };
  }
  completed.push("wavPath");

  const segments = Array.isArray(script.segments) ? script.segments : [];
  const sourceSegments = Array.isArray(script.sourceSegments) ? script.sourceSegments : [];
  const hasStt = sourceSegments.length > 0 || segments.length > 0;
  if (!hasStt) {
    return { startStage: "transcribe", completedCheckpoints: completed };
  }
  completed.push("sttSegments");

  const hasTranslations = segments.some((s) => Boolean(s.translated?.trim()));
  if (hasTranslations) {
    completed.push("translatedSegments");
  }

  if (job.mode === "MANUAL") {
    if (!hasTranslations) {
      return {
        startStage: "transcribe",
        completedCheckpoints: completed,
        awaitingTranslation: true,
      };
    }
    const assStat = await store.stat(`jobs/${job.id}/captions.ass`).catch(() => null);
    const srtStat = job.srtPath ? await store.stat(job.srtPath).catch(() => null) : null;
    const postStat = job.postKitPath ? await store.stat(job.postKitPath).catch(() => null) : null;
    const narStat = await store.stat(`jobs/${job.id}/narration.wav`).catch(() => null);
    if (narStat && narStat.size > 0) completed.push("ttsAudioPath");
    if (assStat && assStat.size > 0 && srtStat && srtStat.size > 0 && postStat && postStat.size > 0) {
      completed.push("captions");
      return { startStage: "render", completedCheckpoints: completed };
    }
    return { startStage: "captions", completedCheckpoints: completed };
  }

  if (job.mode === "SUBTITLE") {
    if (!hasTranslations) {
      return { startStage: "translate", completedCheckpoints: completed };
    }
    const assStat = await store.stat(`jobs/${job.id}/captions.ass`).catch(() => null);
    const srtStat = job.srtPath ? await store.stat(job.srtPath).catch(() => null) : null;
    const postStat = job.postKitPath ? await store.stat(job.postKitPath).catch(() => null) : null;
    if (assStat && assStat.size > 0 && srtStat && srtStat.size > 0 && postStat && postStat.size > 0) {
      completed.push("captions");
      return { startStage: "render", completedCheckpoints: completed };
    }
    return { startStage: "captions", completedCheckpoints: completed };
  }

  if (job.mode === "DUBBING") {
    const hasDubbingCues = Array.isArray(script.dubbingCues) && script.dubbingCues.length > 0;
    if (!hasDubbingCues) {
      return { startStage: "recap-script", completedCheckpoints: completed };
    }
    completed.push("dubbingCues");

    const narStat = await store.stat(`jobs/${job.id}/narration.wav`).catch(() => null);
    if (!narStat || narStat.size <= 0) {
      return { startStage: "tts", completedCheckpoints: completed };
    }
    completed.push("ttsAudioPath");

    const assStat = await store.stat(`jobs/${job.id}/captions.ass`).catch(() => null);
    const srtStat = job.srtPath ? await store.stat(job.srtPath).catch(() => null) : null;
    const postStat = job.postKitPath ? await store.stat(job.postKitPath).catch(() => null) : null;
    if (assStat && assStat.size > 0 && srtStat && srtStat.size > 0 && postStat && postStat.size > 0) {
      completed.push("captions");
      return { startStage: "render", completedCheckpoints: completed };
    }
    return { startStage: "captions", completedCheckpoints: completed };
  }

  // AI & PRO modes
  const hasRecap = Boolean(script.recap?.keep && script.recap.keep.length > 0);
  if (hasRecap) {
    completed.push("recapScript");
  }

  // A failed TTS/render stage must keep its generated script and translated
  // segments. Re-enter TTS directly; its per-segment disk cache reuses completed
  // narration requests and avoids repeating translate/recap-script.
  if ((job.stage === "tts" || job.stage === "render") && hasRecap && hasTranslations) {
    return { startStage: "tts", completedCheckpoints: completed };
  }

  if (!hasRecap) {
    if (job.mode === "AI" && !hasTranslations) {
      return { startStage: "translate", completedCheckpoints: completed };
    }
    if (job.mode === "PRO" && !hasTranslations && !hasProDirectLlmKey()) {
      return { startStage: "translate", completedCheckpoints: completed };
    }
    return { startStage: "recap-script", completedCheckpoints: completed };
  }

  const narStat = await store.stat(`jobs/${job.id}/narration.wav`).catch(() => null);
  if (!narStat || narStat.size <= 0) {
    if (!script.reviewed) {
      return {
        startStage: "tts",
        completedCheckpoints: completed,
        awaitingReview: true,
      };
    }
    return { startStage: "tts", completedCheckpoints: completed };
  }
  completed.push("ttsAudioPath");

  const assStat = await store.stat(`jobs/${job.id}/captions.ass`).catch(() => null);
  const srtStat = job.srtPath ? await store.stat(job.srtPath).catch(() => null) : null;
  const postStat = job.postKitPath ? await store.stat(job.postKitPath).catch(() => null) : null;
  if (assStat && assStat.size > 0 && srtStat && srtStat.size > 0 && postStat && postStat.size > 0) {
    completed.push("captions");
    return { startStage: "render", completedCheckpoints: completed };
  }
  return { startStage: "captions", completedCheckpoints: completed };
}

function parseTimestampMs(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  if (raw instanceof Date) {
    const ms = raw.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return raw;
  }
  if (typeof raw === "string" && raw.trim()) {
    const ms = Date.parse(raw);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

export function resolveJobLastHeartbeatMs(
  job: {
    createdAt?: Date | string | null;
    startedAt?: Date | string | null;
    updatedAt?: Date | string | null;
    script?: unknown;
  },
  latestEventAt?: Date | string | null,
): number {
  const scriptObj = (job.script as JobScriptData | null) ?? null;
  const scriptHeartbeatMs = parseTimestampMs(scriptObj?.heartbeatAt);
  const eventMs = parseTimestampMs(latestEventAt);
  const updatedAtMs = parseTimestampMs(job.updatedAt);

  if (scriptHeartbeatMs !== null) {
    return Math.max(scriptHeartbeatMs, eventMs ?? 0);
  }
  if (updatedAtMs !== null) {
    return Math.max(updatedAtMs, eventMs ?? 0);
  }
  const startedMs = parseTimestampMs(job.startedAt);
  const createdMs = parseTimestampMs(job.createdAt);
  return Math.max(eventMs ?? 0, startedMs ?? 0, createdMs ?? 0);
}

export function registerJobAbort(jobId: string, runToken?: string): AbortController {
  const existing = activeControllers.get(jobId);
  const existingRunToken = activeRunTokens.get(jobId);
  if (existing && existingRunToken && existingRunToken !== runToken) {
    const staleController = new AbortController();
    staleController.abort(new DOMException("Superseded run token", "AbortError"));
    return staleController;
  }
  if (existing) existing.abort();
  const controller = new AbortController();
  activeControllers.set(jobId, controller);
  if (runToken) activeRunTokens.set(jobId, runToken);
  else activeRunTokens.delete(jobId);
  return controller;
}

export function clearJobAbort(jobId: string, controller?: AbortController): void {
  if (controller && activeControllers.get(jobId) !== controller) return;
  activeControllers.delete(jobId);
  activeRunTokens.delete(jobId);
}

export function abortRunningJob(jobId: string): boolean {
  const controller = activeControllers.get(jobId);
  if (!controller) return false;
  controller.abort();
  activeControllers.delete(jobId);
  activeRunTokens.delete(jobId);
  return true;
}

function hasProDirectLlmKey(): boolean {
  if (
    process.env.GEMINI_API_KEY?.trim() ||
    process.env.GEMINI_API_KEYS?.trim() ||
    process.env.GOOGLE_API_KEY?.trim() ||
    process.env.GROQ_API_KEY?.trim() ||
    process.env.GROQ_API_KEYS?.trim() ||
    process.env.OPENROUTER_API_KEY?.trim() ||
    process.env.OPENROUTER_API_KEYS?.trim() ||
    process.env.OPENAI_API_KEY?.trim() ||
    process.env.OPENAI_BASE_URL?.trim() ||
    process.env.DEEPSEEK_API_KEY?.trim()
  ) {
    return true;
  }
  for (let i = 1; i <= 20; i += 1) {
    if (process.env[`GEMINI_API_KEY_${i}`]?.trim()) return true;
    if (process.env[`GROQ_API_KEY_${i}`]?.trim()) return true;
    if (process.env[`OPENROUTER_API_KEY_${i}`]?.trim()) return true;
  }
  return false;
}

async function ensureSecondarySubtitles(params: {
  segments: TranscriptSegment[];
  voiceLang: string;
  subtitleLang: Look["subtitleLang"];
  mode: string;
  providerPreference?: AiEnginePreference | string | null;
  movieContext?: MovieContext | null;
  ai: AiRegistry;
  signal?: AbortSignal;
}): Promise<TranscriptSegment[]> {
  const { segments, voiceLang, subtitleLang, mode, providerPreference, movieContext, ai, signal } = params;
  if (
    !subtitleLang ||
    subtitleLang === "none" ||
    subtitleLang === "same" ||
    subtitleLang === voiceLang ||
    mode === "MANUAL" ||
    segments.length === 0
  ) {
    return segments;
  }

  const neededLang =
    subtitleLang === "dual" ? (voiceLang === "my" ? "en" : "my") : subtitleLang;

  const alreadyHasNeeded = segments.every((s) => {
    if (s.subtitleText && hasTargetLanguageScript(s.subtitleText, neededLang)) return true;
    const raw = (s.text ?? "").trim();
    if (neededLang === "my") return hasTargetLanguageScript(raw, "my");
    return Boolean(raw) && !hasTargetLanguageScript(raw, "my");
  });
  if (alreadyHasNeeded) return segments;

  try {
    const trInput: Segment[] = segments.map((s) => ({
      start: s.start,
      end: s.end,
      text: (s.translated ?? s.text ?? "").trim(),
    }));
    const res = await ai.translate(
      {
        segments: trInput,
        from: voiceLang,
        to: neededLang,
        style: "literal",
        movieContext: movieContext ?? undefined,
      },
      { mode, providerPreference, signal },
    );
    return segments.map((s, idx) => ({
      ...s,
      subtitleText: res.segments[idx]?.translated?.trim() || s.subtitleText,
    }));
  } catch {
    return segments;
  }
}

export type BurmeseLexiconRule = {
  from: string;
  to: string;
};

export type JobScriptData = {
  sourceLanguage?: string;
  /** Timed cues supplied by the user; these bypass audio extraction and STT. */
  sttSegments?: TranscriptSegment[];
  /** SRT-only jobs have no source media to probe or render. */
  subtitleOnly?: boolean;
  aiProvider?: AiEnginePreference;
  movieTitle?: string | null;
  movieContext?: MovieContext | null;
  segments?: TranscriptSegment[];
  sourceSegments?: TranscriptSegment[];
  recap?: RecapPlan;
  dubbingCues?: DubbingCue[];
  narrationSeconds?: number;
  partSpeechRates?: Record<string, PartSpeechRate>;
  reviewed?: boolean;
  manualAutoRender?: boolean;
  clientLocalVideo?: boolean;
  preparedSourceId?: string;
  preferServerRender?: boolean;
  burmeseLexicon?: BurmeseLexiconRule[];
  keepNames?: string[];
  splitParts?: RecapSplitPart[];
  telegram?: TelegramJobRef;
  heartbeatAt?: string;
  activeRunToken?: string;
  lastRecoveredAt?: string;
  recoveryCount?: number;
  userPausedAt?: string;
  preferredRenderEngine?: "auto" | "webcodecs" | "wasm" | "server";
  renderResumeAttempts?: number;
  renderAttemptStarted?: boolean;
};

function applyLexiconToSegments(
  segments: readonly TranscriptSegment[],
  rules?: readonly BurmeseLexiconRule[],
): TranscriptSegment[] {
  if (!rules || rules.length === 0) return [...segments];
  return segments.map((seg) => ({
    ...seg,
    ...(seg.translated !== undefined
      ? { translated: applyCharacterReplacements(seg.translated, rules) }
      : {}),
  }));
}

function applyLexiconToPlan(
  plan: RecapPlan,
  rules?: readonly BurmeseLexiconRule[],
): RecapPlan {
  if (!rules || rules.length === 0) return plan;
  return {
    ...plan,
    title: applyCharacterReplacements(plan.title, rules),
    hook: applyCharacterReplacements(plan.hook, rules),
    keep: plan.keep.map((k) =>
      k.narration !== undefined
        ? { ...k, narration: applyCharacterReplacements(k.narration, rules) }
        : k,
    ),
    ...(plan.narrationSegments
      ? { narrationSegments: applyLexiconToSegments(plan.narrationSegments, rules) }
      : {}),
  };
}

function applyLexiconToDubbingCues(
  cues: readonly DubbingCue[],
  rules?: readonly BurmeseLexiconRule[],
): DubbingCue[] {
  if (!rules || rules.length === 0) return [...cues];
  return cues.map((cue) => ({
    ...cue,
    translatedText: applyCharacterReplacements(cue.translatedText, rules),
  }));
}

type JobPrepCache = {
  mode: string;
  lang: string;
  completedStages: string[];
  durationSeconds?: number | null;
  sourceLanguage?: string | null;
  script?: JobScriptData | null;
};

async function readJobPrepCache(
  store: typeof defaultStorage,
  jobId: string,
): Promise<JobPrepCache | null> {
  try {
    const buf = await store.readFile(`jobs/${jobId}/prep.json`);
    return JSON.parse(buf.toString("utf8")) as JobPrepCache;
  } catch {
    return null;
  }
}

async function materializeInputAbs(
  store: typeof defaultStorage,
  relPath: string,
): Promise<string> {
  if (store.driver === "r2" && typeof store.ensureLocalFile === "function") {
    return store.ensureLocalFile(relPath);
  }
  return resolveSafeStoragePath(relPath);
}

async function withPipelineTimeout<T>(operation: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => {
          const error = new Error(`${label} timed out after ${Math.round(timeoutMs / 1000)} seconds.`);
          (error as NodeJS.ErrnoException).code = "ETIMEDOUT";
          reject(error);
        }, timeoutMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function resolveOptionalPosterAbs(
  store: typeof defaultStorage,
  userId: string,
  posterRel: string,
): Promise<string | null> {
  if (!posterRel || !posterRel.startsWith(`posters/${userId}/`) || posterRel.includes("..")) {
    return null;
  }
  if (store.driver === "r2") {
    const exists = await store.stat(posterRel).catch(() => null);
    if (!exists) return null;
    return materializeInputAbs(store, posterRel).catch(() => null);
  }
  return resolveSafeStoragePath(posterRel);
}

async function uploadSplitPartsIfRemote(
  store: typeof defaultStorage,
  partsRelDir: string,
  tmpPartsDir: string,
  splitParts: RecapSplitPart[],
): Promise<void> {
  if (store.driver !== "r2") return;
  await store.removePrefix(`${partsRelDir}/`).catch(() => 0);
  for (const part of splitParts) {
    const localPartAbs = path.join(tmpPartsDir, path.posix.basename(part.path));
    await store.writeFileFromPath(part.path, localPartAbs, { contentType: "video/mp4" });
  }
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  mapper: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  let failed = false;
  let firstError: unknown;
  const workers = Array.from({ length: Math.min(items.length, Math.max(1, concurrency)) }, async () => {
    while (!failed) {
      const index = nextIndex++;
      if (index >= items.length) return;
      try {
        results[index] = await mapper(items[index]!, index);
      } catch (error) {
        if (!failed) firstError = error;
        failed = true;
      }
    }
  });
  await Promise.all(workers);
  if (failed) throw firstError;
  return results;
}

function approvedRecapNarrationLines(script: JobScriptData): string[] {
  const segments = script.segments ?? [];
  const recapLines = script.recap
    ? getOrderedRecapClips(script.recap).map((clip) => {
        const authoredNarration = clip.narration?.trim();
        if (authoredNarration) return authoredNarration;
        return segments
          .filter((segment) => segment.end > clip.start && segment.start < clip.end)
          .map((segment) => segment.translated?.trim() ?? "")
          .filter(Boolean)
          .join(" ");
      }).filter(Boolean)
    : [];
  if (recapLines.length > 0) return recapLines;

  // Direct narration calls can supply the recap script in different cue shapes.
  // Deliberately do not read sourceSegments, translatedSegments, or sttSegments:
  // those are subtitle/transcription inputs, not an approved recap script.
  const rawScript = script as JobScriptData & Record<string, unknown>;
  const containers = [rawScript, rawScript.recapScript, rawScript.recap].filter(
    (value): value is Record<string, unknown> => Boolean(value && typeof value === "object"),
  );
  const cueText = (cue: unknown): string => {
    if (typeof cue === "string") return cue.trim();
    if (!cue || typeof cue !== "object") return "";
    const item = cue as Record<string, unknown>;
    for (const key of ["narration", "line", "translated", "text", "content"]) {
      if (typeof item[key] === "string" && (item[key] as string).trim()) {
        return (item[key] as string).trim();
      }
    }
    return "";
  };
  const cueLines = (value: unknown): string[] => {
    const cues = Array.isArray(value) ? value : value === undefined || value === null ? [] : [value];
    return cues.map(cueText).filter(Boolean);
  };
  for (const container of containers) {
    for (const field of ["clips", "segments", "cues", "lines", "narration"] as const) {
      const lines = cueLines(container[field]);
      if (lines.length > 0) return lines;
    }
  }
  return [];
}

export async function synthesizeJobNarration(params: {
  jobId: string;
  mode: string;
  lang: string;
  voiceId: string | null;
  look: Look;
  script: JobScriptData;
  userVoiceProfiles?: readonly UserVoiceProfileRef[];
  ai: AiRegistry;
  media: MediaTools;
  store: typeof defaultStorage;
  aiMock: boolean;
  signal?: AbortSignal;
}): Promise<{
  script: JobScriptData;
  seconds: number;
  provider: string;
  fallback?: { from: string; to: string; reason: string };
}> {
  const {
    jobId,
    mode,
    lang,
    voiceId,
    look,
    script,
    userVoiceProfiles,
    ai,
    media,
    store,
    aiMock,
    signal,
  } = params;
  const voice = resolveVoiceConfig(voiceId, lang);
  const moodRate = Math.max(0.5, Math.min(2, look.ttsRate ?? 1));
  const moodPitch = Math.max(-8, Math.min(8, look.ttsPitch ?? 0));
  if (mode === "AI" || mode === "PRO") {
    const recapLines = approvedRecapNarrationLines(script);
    if (recapLines.length === 0) {
      throw new ApiError("TTS_FAILED", "Approved recap narration is required for AI and PRO speech synthesis.");
    }
  }
  const prosody = resolveVoiceProsody({
    voiceGenre: look.voiceGenre,
    speechRate: look.speechRate * moodRate,
    movieTone: script.movieContext?.suggestedTone,
    preserveExactRate: look.durationFitMode === "speed_up",
    lang,
    voiceId: voice.id,
  });
  const narrationRel = `jobs/${jobId}/narration.wav`;
  const segments = skipNoSpeechOrBgmSegments(script.segments ?? [], look.skipSilentOrBgmSegments);
  const synthesizeCachedClip = async (
    index: number,
    input: Parameters<AiRegistry["synthesizeTts"]>[0],
  ): ReturnType<AiRegistry["synthesizeTts"]> => {
    const resolved = resolveVoiceProfileTarget({
      voiceId: input.voiceId,
      userVoiceProfiles,
    });
    const provider = input.provider ?? resolved.provider;
    const voiceRef = input.externalVoiceId ?? resolved.externalVoiceId ?? resolved.voiceId;
    const model = input.modelId ?? (provider === "elevenlabs"
      ? lang === "my" ? "eleven_v3" : "eleven_multilingual_v2"
      : provider);
    const cacheKey = {
      text: input.text.trim(),
      provider,
      voiceId: voiceRef,
      model,
      speed: input.rate ?? 1,
      pitch: input.pitch ?? 0,
    };
    const cached = await readTtsClip(jobId, index, cacheKey, store);
    const estimatedSeconds = Math.max(1, Number((cacheKey.text.length / (13 * Math.max(0.5, cacheKey.speed))).toFixed(2)));
    if (cached) {
      console.info(`[pipeline:tts] Cache hit job=${jobId} clip=${index + 1} provider=${provider}`);
      return { audio: cached, seconds: estimatedSeconds, provider, cacheHit: true };
    }
    let result: Awaited<ReturnType<AiRegistry["synthesizeTts"]>> | undefined;
    for (let attempt = 0; attempt <= TTS_SEGMENT_TIMEOUT_RETRIES; attempt += 1) {
      try {
        result = await withStageTimeout(
          (segmentSignal) => ai.synthesizeTts({ ...input, modelId: model }, { signal: segmentSignal }),
          TTS_SEGMENT_TIMEOUT_MS,
          `TTS segment ${index + 1}`,
          signal,
        );
        break;
      } catch (error) {
        if (signal?.aborted || attempt >= TTS_SEGMENT_TIMEOUT_RETRIES ||
          !(error instanceof ApiError && error.message.includes(`timed out after ${Math.round(TTS_SEGMENT_TIMEOUT_MS / 1000)}s`))) {
          throw error;
        }
        console.warn(`[pipeline:tts] Segment ${index + 1} timed out; retrying with provider failover available`);
      }
    }
    if (!result) throw new ApiError("TTS_FAILED", `TTS segment ${index + 1} returned no audio.`);
    console.info(`[pipeline:tts] Synthesized job=${jobId} clip=${index + 1} provider=${result.provider} voice=${voiceRef}`);
    const actualProviderKey = result.provider === provider
      ? cacheKey
      : { ...cacheKey, provider: result.provider };
    await writeTtsClip(jobId, index, actualProviderKey, result.audio, store);
    if (actualProviderKey !== cacheKey) {
      // Keep a lookup alias for the requested provider while preserving the
      // actual provider identity in its own deterministic cache key as well.
      await writeTtsClip(jobId, index, cacheKey, result.audio, store);
    }
    return result;
  };

  if (mode === "DUBBING") {
    const dubbingVoices = look.dubbingVoices ?? {
      maleVoiceId: lang === "en" ? "en-US-GuyNeural" : "my-MM-ThihaNeural",
      femaleVoiceId: lang === "en" ? "en-US-JennyNeural" : "my-MM-NilarNeural",
      duckOriginalAudio: true,
    };
    const rawCues: DubbingCue[] =
      script.dubbingCues && script.dubbingCues.length > 0
        ? (look.skipSilentOrBgmSegments ? script.dubbingCues.filter((cue) => !isNoSpeechOrBgmText(cue.translatedText)) : script.dubbingCues)
        : segments.map((seg, idx) => ({
            index: idx,
            start: seg.start,
            end: Math.max(seg.start + 0.35, seg.end),
            speaker: idx % 2 === 0 ? "MALE" : "FEMALE",
            originalText: seg.text,
            translatedText: (seg.translated ?? seg.text).trim() || seg.text,
          }));

    const synthCues: Array<{
      index: number;
      start: number;
      end: number;
      audio: Buffer;
      estimatedSec: number;
    }> = [];
    let provider = "edge";
    let fallbackNotice: { from: string; to: string; reason: string } | undefined;

    const synthesizedCues = await mapWithConcurrency(
      rawCues,
      TTS_SEGMENT_CONCURRENCY,
      async (cue) => {
        const castSlot = cue.castVoiceId
          ? findCastVoiceSlot(look.castVoices, cue.castVoiceId, defaultCastGenderForSpeaker(cue.speaker))
          : undefined;
        const targetVoiceId = castSlot
          ? castVoiceModelForLanguage(castSlot, lang)
          : cue.speaker === "FEMALE"
            ? dubbingVoices.femaleVoiceId
            : cue.speaker === "NARRATOR"
              ? dubbingVoices.narratorVoiceId || dubbingVoices.femaleVoiceId || voice.id
              : dubbingVoices.maleVoiceId;

        const cueProsody = resolveVoiceProsody({
          voiceGenre: look.voiceGenre,
          speechRate: (script.partSpeechRates?.[String(cue.index)] ?? look.speechRate) + (castSlot?.rateOffset ?? 0),
          movieTone: script.movieContext?.suggestedTone,
          preserveExactRate: false,
          lang,
          voiceId: targetVoiceId,
        });
        const res = await synthesizeCachedClip(cue.index, {
          text: shapeTtsTextForProsody(
            cue.translatedText.trim() || cue.originalText.trim() || "...",
            lang,
          ) || "...",
          voiceId: targetVoiceId,
          lang,
          userVoiceProfiles,
          rate: cueProsody.effectiveRate,
          pitch: lang === "my" ? 0 : Math.max(-12, Math.min(12, cueProsody.pitchHz + (castSlot?.pitchOffset ?? 0))),
          genre: cueProsody.resolvedGenre,
        });
        return { cue, res };
      },
    );
    for (const { cue, res } of synthesizedCues) {
      provider = res.provider;
      if (res.fallback && !fallbackNotice) fallbackNotice = res.fallback;
      synthCues.push({
        index: cue.index,
        start: cue.start,
        end: cue.end,
        audio: res.audio,
        estimatedSec: res.seconds,
      });
    }

    let totalSeconds = 0;
    if (media.alignDubbingAudioClips) {
      const work = store.driver === "r2" ? await createScopedTempDir("alice-dub-") : null;
      try {
        const outWavAbsPath = work
          ? path.join(work.dir, "narration.wav")
          : resolveSafeStoragePath(narrationRel);
        const aligned = await media.alignDubbingAudioClips({
          cues: synthCues,
          outWavAbsPath,
          aiMock,
          signal,
        });
        if (work) {
          await store.writeFileFromPath(narrationRel, outWavAbsPath, { contentType: "audio/wav" });
        }
        totalSeconds = aligned.totalSeconds;
      } finally {
        await work?.cleanup();
      }
    } else if (synthCues.length > 0) {
      await store.writeFile(narrationRel, Buffer.concat(synthCues.map((c) => c.audio)));
      totalSeconds = synthCues.reduce((sum, c) => sum + c.estimatedSec, 0);
    }

    const updatedSegments = dubbingCuesToSegments(rawCues);
    return {
      script: {
        ...script,
        dubbingCues: rawCues,
        segments: updatedSegments,
        narrationSeconds: totalSeconds,
      },
      seconds: totalSeconds,
      provider,
      fallback: fallbackNotice,
    };
  }

  if ((mode === "PRO" || mode === "AI") && script.recap && script.recap.keep.length > 0) {
    const order =
      script.recap.order.length > 0
        ? script.recap.order
        : script.recap.keep.map((_, idx) => idx);
    const orderedEntries = order
      .map((keepIdx) => ({ keepIdx, clip: script.recap!.keep[keepIdx] }))
      .filter((x): x is { keepIdx: number; clip: NonNullable<typeof x.clip> } => Boolean(x.clip))
      .filter(({ clip }) => !look.skipSilentOrBgmSegments || !isNoSpeechOrBgmText(clip.narration ?? ""));

    const hasBeatNarrations =
      orderedEntries.length > 0 &&
      orderedEntries.every((entry) => Boolean(entry.clip.narration?.trim()));

    if (hasBeatNarrations && media.syncBeatAudioClips) {
      let provider = "edge";
      let fallbackNotice: { from: string; to: string; reason: string } | undefined;

      const synthesizedBeats = await mapWithConcurrency(
        orderedEntries,
        TTS_SEGMENT_CONCURRENCY,
        async (entry) => {
          const beatRate = (script.partSpeechRates?.[String(entry.keepIdx)] ?? look.speechRate) * moodRate;
          const beatProsody = resolveVoiceProsody({
            voiceGenre: look.voiceGenre,
            speechRate: beatRate,
            movieTone: script.movieContext?.suggestedTone,
            preserveExactRate: false,
            lang,
            voiceId: voice.id,
          });
          const res = await synthesizeCachedClip(entry.keepIdx, {
            text: shapeTtsTextForProsody(entry.clip.narration!.trim(), lang) || entry.clip.narration!.trim(),
            voiceId: voice.id,
            lang,
            userVoiceProfiles,
            rate: beatProsody.effectiveRate,
            pitch: moodPitch !== 0 ? moodPitch : beatProsody.pitchHz,
            genre: beatProsody.resolvedGenre,
          });
          return {
            entry,
            res,
            beat: {
              audio: res.audio,
              minDurationSec: Math.max(2, Number((entry.clip.end - entry.clip.start).toFixed(2))),
              estimatedSec: res.seconds,
            },
          };
        },
      );
      const beats = synthesizedBeats.map(({ res, beat }) => {
        provider = res.provider;
        if (res.fallback && !fallbackNotice) fallbackNotice = res.fallback;
        return beat;
      });

      const work = store.driver === "r2" ? await createScopedTempDir("alice-beats-") : null;
      let synced: Awaited<ReturnType<NonNullable<MediaTools["syncBeatAudioClips"]>>>;
      try {
        const outWavAbsPath = work
          ? path.join(work.dir, "narration.wav")
          : resolveSafeStoragePath(narrationRel);
        synced = await media.syncBeatAudioClips({
          beats,
          outWavAbsPath,
          aiMock,
          signal,
        });
        if (work) {
          await store.writeFileFromPath(narrationRel, outWavAbsPath, { contentType: "audio/wav" });
        }
      } finally {
        await work?.cleanup();
      }

      const nextKeep = script.recap.keep.map((r) => ({ ...r }));
      for (let i = 0; i < orderedEntries.length; i += 1) {
        const keepIdx = orderedEntries[i]!.keepIdx;
        const syncedDur = synced.beatDurationsSec[i];
        if (nextKeep[keepIdx] && typeof syncedDur === "number" && syncedDur > 0) {
          nextKeep[keepIdx]!.targetSeconds = syncedDur;
        }
      }

      const updatedPlan: RecapPlan = {
        ...script.recap,
        keep: nextKeep,
      };
      const sourceSegs = script.sourceSegments ?? segments;
      const syncedSegments = remapSegmentsToRecapTimeline(updatedPlan, sourceSegs, lang);
      updatedPlan.narrationSegments = syncedSegments;

      return {
        script: {
          ...script,
          segments: syncedSegments,
          recap: updatedPlan,
          narrationSeconds: synced.totalSeconds,
        },
        seconds: synced.totalSeconds,
        provider,
        fallback: fallbackNotice,
      };
    }
  }

  if (mode === "AI" && !script.recap?.keep.length && segments.length > 0 && media.alignDubbingAudioClips) {
    type GroupedNarrationCue = {
      index: number;
      start: number;
      end: number;
      text: string;
      speechRate: number;
      segIndices: number[];
    };
    const grouped: GroupedNarrationCue[] = [];
    for (let idx = 0; idx < segments.length; idx += 1) {
      const seg = segments[idx]!;
      const line = (seg.translated ?? seg.text ?? "").trim();
      if (!line) continue;
      const prev = grouped[grouped.length - 1];
      const gapFromPrev = prev ? seg.start - prev.end : 999;
      const combinedLen = prev ? `${prev.text} ${line}`.length : line.length;
      const segmentSpeechRate = (script.partSpeechRates?.[String(idx)] ?? look.speechRate) * moodRate;
      if (prev && prev.speechRate === segmentSpeechRate && gapFromPrev <= 1.2 && combinedLen <= 220 && prev.segIndices.length < 3) {
        prev.text = `${prev.text} ${line}`.trim();
        prev.end = Math.max(prev.end, seg.end);
        prev.segIndices.push(idx);
      } else {
        grouped.push({
          index: grouped.length,
          start: Math.max(0, seg.start),
          end: Math.max(Math.max(0, seg.start) + 0.6, seg.end),
          text: line,
          speechRate: segmentSpeechRate,
          segIndices: [idx],
        });
      }
    }

    if (grouped.length > 0) {
      const synthCues: Array<{
        index: number;
        start: number;
        end: number;
        audio: Buffer;
        estimatedSec: number;
      }> = [];
      let provider = "edge";
      let fallbackNotice: { from: string; to: string; reason: string } | undefined;

      const synthesizedGroups = await mapWithConcurrency(
        grouped,
        TTS_SEGMENT_CONCURRENCY,
        async (cue) => {
          const shaped = shapeTtsTextForProsody(cue.text, lang) || cue.text;
          const cueProsody = resolveVoiceProsody({
            voiceGenre: look.voiceGenre,
            speechRate: cue.speechRate,
            movieTone: script.movieContext?.suggestedTone,
            preserveExactRate: false,
            lang,
            voiceId: voice.id,
          });
          const res = await synthesizeCachedClip(cue.index, {
            text: shaped,
            voiceId: voice.id,
            lang,
            userVoiceProfiles,
            rate: cueProsody.effectiveRate,
            pitch: moodPitch !== 0 ? moodPitch : cueProsody.pitchHz,
            genre: cueProsody.resolvedGenre,
          });
          return { cue, res };
        },
      );
      for (const { cue, res } of synthesizedGroups) {
        provider = res.provider;
        if (res.fallback && !fallbackNotice) fallbackNotice = res.fallback;
        synthCues.push({
          index: cue.index,
          start: cue.start,
          end: cue.end,
          audio: res.audio,
          estimatedSec: res.seconds,
        });
      }

      const work = store.driver === "r2" ? await createScopedTempDir("alice-ai-nar-") : null;
      let aligned: Awaited<ReturnType<NonNullable<MediaTools["alignDubbingAudioClips"]>>>;
      try {
        const outWavAbsPath = work
          ? path.join(work.dir, "narration.wav")
          : resolveSafeStoragePath(narrationRel);
        aligned = await media.alignDubbingAudioClips({
          cues: synthCues,
          mode: "narration",
          outWavAbsPath,
          aiMock,
          signal,
        });
        if (work) {
          await store.writeFileFromPath(narrationRel, outWavAbsPath, { contentType: "audio/wav" });
        }
      } finally {
        await work?.cleanup();
      }

      const nextSegments = segments.map((s) => ({ ...s }));
      for (const placed of aligned.placedCues) {
        const group = grouped[placed.index];
        if (!group || group.segIndices.length === 0) continue;
        const count = group.segIndices.length;
        const span = Math.max(0.4, placed.placedEnd - placed.placedStart);
        const weights = group.segIndices.map((sIdx) => {
          const t = (nextSegments[sIdx]?.translated ?? nextSegments[sIdx]?.text ?? "").trim();
          return Math.max(1, [...t].length);
        });
        const totalW = weights.reduce((a, b) => a + b, 0);
        let cursor = placed.placedStart;
        for (let j = 0; j < count; j += 1) {
          const sIdx = group.segIndices[j]!;
          const segDur = j === count - 1 ? placed.placedEnd - cursor : (span * weights[j]!) / totalW;
          const segStart = Number(cursor.toFixed(3));
          const segEnd = Number(Math.max(segStart + 0.25, cursor + segDur).toFixed(3));
          nextSegments[sIdx] = {
            ...nextSegments[sIdx]!,
            start: segStart,
            end: segEnd,
          };
          cursor = segEnd;
        }
      }

      return {
        script: {
          ...script,
          segments: nextSegments,
          narrationSeconds: aligned.totalSeconds,
        },
        seconds: aligned.totalSeconds,
        provider,
        fallback: fallbackNotice,
      };
    }
  }

  const recapNarration = (mode === "AI" || mode === "PRO")
    ? approvedRecapNarrationLines(script).join(" ")
    : "";
  const rawNarrationText = recapNarration || segments
    .map((s) => (s.translated ?? s.text ?? "").trim())
    .filter(Boolean)
    .join(" ");
  const narrationText = shapeTtsTextForProsody(rawNarrationText, lang) || rawNarrationText;

  const ttsRes = await synthesizeCachedClip(
    0,
    {
      text: narrationText || "Recap narration.",
      voiceId: voice.id,
      lang,
      userVoiceProfiles,
      rate: prosody.effectiveRate,
      pitch: moodPitch !== 0 ? moodPitch : prosody.pitchHz,
      genre: prosody.resolvedGenre,
    },
  );

  let finalSeconds = ttsRes.seconds;
  if (media.masterNarrationAudio) {
    const work = store.driver === "r2" ? await createScopedTempDir("alice-nar-m-") : null;
    try {
      const outWavAbsPath = work
        ? path.join(work.dir, "narration.wav")
        : resolveSafeStoragePath(narrationRel);
      const mastered = await media.masterNarrationAudio({
        audio: ttsRes.audio,
        outWavAbsPath,
        estimatedSec: ttsRes.seconds,
        aiMock,
        signal,
      });
      if (work) {
        await store.writeFileFromPath(narrationRel, outWavAbsPath, { contentType: "audio/wav" });
      }
      finalSeconds = mastered.totalSeconds;
    } finally {
      await work?.cleanup();
    }
  } else {
    await store.writeFile(narrationRel, ttsRes.audio);
  }

  return {
    script: {
      ...script,
      narrationSeconds: finalSeconds,
    },
    seconds: finalSeconds,
    provider: ttsRes.provider,
    fallback: ttsRes.fallback,
  };
}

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
  userVoiceProfilesResolver?: (userId: string) => Promise<UserVoiceProfileRef[]>;
};

export async function resolveUserVoiceProfilesFromDb(
  db: typeof defaultPrisma,
  userId: string,
): Promise<UserVoiceProfileRef[]> {
  const model = (db as unknown as {
    userVoiceProfile?: {
      findMany?: (args: { where: { userId: string } }) => Promise<UserVoiceProfileRef[]>;
    };
  }).userVoiceProfile;
  if (!model?.findMany) return [];
  try {
    return await model.findMany({ where: { userId } });
  } catch {
    return [];
  }
}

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
    (await getRuntimeEnvValue("ENCRYPTION_KEY")) ||
    (await getRuntimeEnvValue("APP_SECRET")) ||
    (await getRuntimeEnvValue("SESSION_SECRET")) ||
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
  expectedRunToken?: string,
): Promise<void> {
  const db = deps?.db ?? defaultPrisma;
  const freeHours = deps?.retentionHoursFree ?? Number(process.env.RETENTION_HOURS_FREE ?? 12);
  const paidHours = deps?.retentionHoursPaid ?? Number(process.env.RETENTION_HOURS_PAID ?? 168);
  let settled = false;

  await db.$transaction(async (tx) => {
    const job = await tx.job.findUnique({ where: { id: jobId } });
    if (!job) return;
    const jobScript = (job.script as JobScriptData | null) ?? {};
    if (expectedRunToken && jobScript.activeRunToken !== expectedRunToken) return;
    if (job.status === "CANCELLED" || job.status === "DONE") return;
    if (expectedRunToken) {
      const tokenClaim = await tx.job.updateMany({
        where: {
          id: job.id,
          status: job.status,
          script: { path: ["activeRunToken"], equals: expectedRunToken },
        },
        data: { status: job.status },
      });
      if (tokenClaim.count === 0) return;
    }

    assertValidTransition(job.status, "DONE");

    const user = await tx.user.findUnique({ where: { id: job.userId } });
    const retHours = isUnlimitedAdmin(user) || user?.planId !== "free" ? paidHours : freeHours;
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
    settled = true;
  });

  if (!settled) return;
  const latest = await db.job.findUnique({ where: { id: jobId } });
  const latestScript = (latest?.script as JobScriptData | null) ?? patch.script;
  if (latest && latestScript?.telegram?.chatId) {
    void notifyTelegramJobStage({
      jobId: latest.id,
      mode: latest.mode,
      sourceName: latest.sourceName,
      creditsHeld: 0,
      status: "DONE",
      telegram: latestScript.telegram,
      title: latestScript.recap?.title,
      outputSeconds: latest.outputSeconds,
      splitParts: latestScript.splitParts,
    }).catch(() => {});
  }
}

export async function settleJobFailure(
  jobId: string,
  stage: PipelineStage,
  err: unknown,
  deps?: PipelineDeps,
  expectedRunToken?: string,
): Promise<void> {
  const db = deps?.db ?? defaultPrisma;
  const code =
    err instanceof ApiError
      ? err.code
      : err instanceof DOMException && err.name === "AbortError"
        ? "JOB_CANCELLED"
        : "INTERNAL";
  const message = redactSecrets(err instanceof Error ? err.message : "Pipeline failed");
  let settled = false;

  await db.$transaction(async (tx) => {
    const job = await tx.job.findUnique({ where: { id: jobId } });
    if (!job) return;
    if (
      job.status === "CANCELLED" ||
      job.status === "PAUSED" ||
      job.status === "FAILED" ||
      job.status === "DONE" ||
      job.status === "EXPIRED"
    ) {
      return;
    }

    const jobScript = (job.script as JobScriptData | null) ?? {};
    if (expectedRunToken && jobScript.activeRunToken !== expectedRunToken) return;
    const userPaused = code === "JOB_CANCELLED" && Boolean(jobScript.userPausedAt);
    const targetStatus: JobStatus = userPaused ? "PAUSED" : code === "JOB_CANCELLED" ? "CANCELLED" : "FAILED";
    assertValidTransition(job.status, targetStatus);

    const claimed = await tx.job.updateMany({
      where: {
        id: job.id,
        status: { notIn: ["DONE", "FAILED", "CANCELLED", "EXPIRED"] },
        ...(expectedRunToken ? { script: { path: ["activeRunToken"], equals: expectedRunToken } } : {}),
      },
      data: {
        status: targetStatus,
        stage,
        errorCode: userPaused ? null : code,
        errorMessage: userPaused ? null : message.slice(0, 500),
        creditsHeld: userPaused ? job.creditsHeld : 0,
        finishedAt: userPaused ? null : new Date(),
      },
    });
    if (claimed.count === 0) return;
    settled = true;

    if (!userPaused && job.creditsHeld > 0) {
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
        level: userPaused ? "warn" : "error",
        message: userPaused
          ? `Paused by user at stage ${stage}; completed artifacts retained.`
          : redactSecrets(`[error] ${message}`).slice(0, 500),
        meta: { code: userPaused ? "USER_PAUSED" : code },
      },
    });
  });

  if (!settled) return;
  const latest = await db.job.findUnique({ where: { id: jobId } });
  const latestScript = latest?.script as JobScriptData | null;
  if (latest && (latest.status === "FAILED" || latest.status === "CANCELLED") && latestScript?.telegram?.chatId) {
    void notifyTelegramJobStage({
      jobId: latest.id,
      mode: latest.mode,
      sourceName: latest.sourceName,
      creditsHeld: 0,
      status: latest.status === "CANCELLED" ? "CANCELLED" : "FAILED",
      telegram: latestScript.telegram,
      errorMessage: latest.errorMessage ?? undefined,
    }).catch(() => {});
  }
}

async function touchJobHeartbeat(
  db: typeof defaultPrisma,
  jobId: string,
  expectedStage: PipelineStage,
): Promise<void> {
  const cur = await db.job.findUnique({ where: { id: jobId } });
  if (!cur || !RECOVERABLE_STALLED_STATUSES.has(cur.status) || cur.stage !== expectedStage) {
    return;
  }
  const curScript = (cur.script as JobScriptData | null) ?? {};
  const nextScript: JobScriptData = {
    ...curScript,
    heartbeatAt: new Date().toISOString(),
  };
  const heartbeatProgress = Math.min(
    cumulativeProgress(expectedStage, 0.9),
    Math.max(cur.progress ?? 0, (cur.progress ?? 0) + 1),
  );
  await db.job.updateMany({
    where: { id: jobId, status: cur.status },
    data: { script: nextScript as object, progress: heartbeatProgress },
  });
  await db.jobEvent.create({
    data: {
      jobId,
      stage: expectedStage,
      status: cur.status,
      level: "info",
      message: `[${expectedStage}] Still processing — ${heartbeatProgress}% complete.`,
    },
  });
}

function stageTimeoutFor(stage: PipelineStage): number {
  switch (stage) {
    case "probe":
      return STAGE_TIMEOUT_MS.probe;
    case "extract":
      return STAGE_TIMEOUT_MS.extract;
    case "captions":
      return STAGE_TIMEOUT_MS.storage;
    case "transcribe":
      return STAGE_TIMEOUT_MS.stt;
    case "translate":
    case "recap-script":
      return STAGE_TIMEOUT_MS.translate;
    case "tts":
      return STAGE_TIMEOUT_MS.tts;
    case "render":
      return STAGE_TIMEOUT_MS.render;
  }
}

export async function runStage(
  stage: PipelineStage,
  jobId: string,
  opts?: { signal?: AbortSignal; deps?: PipelineDeps; heartbeatIntervalMs?: number; runToken?: string },
): Promise<{ nextStage: PipelineStage | null; status: JobStatus }> {
  const db = opts?.deps?.db ?? defaultPrisma;
  const intervalMs = opts?.heartbeatIntervalMs ?? HEARTBEAT_INTERVAL_MS;
  const timer =
    intervalMs > 0
      ? setInterval(() => {
          void touchJobHeartbeat(db, jobId, stage).catch(() => {});
        }, intervalMs)
      : null;
  timer?.unref?.();

  try {
    return await withStageTimeout(
      (signal) => executeStageBody(stage, jobId, { ...opts, signal }),
      stageTimeoutFor(stage),
      `Pipeline ${stage} stage`,
      opts?.signal,
    );
  } finally {
    if (timer) clearInterval(timer);
  }
}

async function executeStageBody(
  stage: PipelineStage,
  jobId: string,
  opts?: { signal?: AbortSignal; deps?: PipelineDeps; runToken?: string },
): Promise<{ nextStage: PipelineStage | null; status: JobStatus }> {
  const db = opts?.deps?.db ?? defaultPrisma;
  const aiBase =
    opts?.deps?.ai ??
    createAiRegistry({
      aiMock: opts?.deps?.aiMock,
      onProviderEvent: (ev) => {
        void db.jobEvent
          .create({
            data: {
              jobId,
              stage,
              status: "RUNNING",
              level: ev.status === "failover" || ev.status === "failed" ? "warn" : "info",
              message: ev.message,
              meta: {
                operation: ev.operation,
                provider: ev.provider,
                ...(ev.nextProvider ? { nextProvider: ev.nextProvider } : {}),
                ...(typeof ev.httpStatus === "number" ? { httpStatus: ev.httpStatus } : {}),
                ...(ev.reason ? { reason: ev.reason } : {}),
              },
            },
          })
          .catch(() => {});
      },
    });
  let autoRetry = { enabled: false, maxRetries: 0 };
  const ai = new Proxy(aiBase, {
    get(target, property, receiver) {
      const method = Reflect.get(target, property, receiver);
      if (typeof method !== "function") return method;
      return (...args: unknown[]) => {
        const timeoutMs = property === "translate" || property === "planRecap" ? 180_000 : 60_000;
        const invoke = () => withPipelineTimeout(Promise.resolve(method.apply(target, args)), timeoutMs, `AI ${String(property)} request`);
        return autoRetry.enabled
          ? withAutoRetry(invoke, {
              maxRetries: autoRetry.maxRetries,
              signal: opts?.signal,
              onRetry: async (attempt) => {
                await db.jobEvent.create({ data: { jobId, stage, status: "RUNNING", level: "info", message: `Do Not Disturb — retrying a temporary service issue (attempt ${attempt}/${autoRetry.maxRetries}).` } }).catch(() => {});
              },
            })
          : invoke();
      };
    },
  }) as typeof aiBase;
  const mediaBase = opts?.deps?.media ?? defaultMediaTools;
  const media = new Proxy(mediaBase, {
    get(target, property, receiver) {
      const method = Reflect.get(target, property, receiver);
      if (typeof method !== "function") return method;
      const name = String(property);
      const timeout =
        name === "probe"
          ? 25_000
          : name === "downloadLink" || name.toLowerCase().includes("render") || name === "extractAudio"
            ? 120_000
            : 30_000;
      return (...args: unknown[]) =>
        withPipelineTimeout(Promise.resolve(method.apply(target, args)), timeout, `Media ${name}`);
    },
  }) as typeof mediaBase;
  const storeBase = opts?.deps?.store ?? defaultStorage;
  const store = new Proxy(storeBase, {
    get(target, property, receiver) {
      const method = Reflect.get(target, property, receiver);
      if (typeof method !== "function") return method;
      const name = String(property);
      return (...args: unknown[]) =>
        withPipelineTimeout(Promise.resolve(method.apply(target, args)), 30_000, `Storage ${name}`);
    },
  }) as typeof storeBase;
  const aiMock = opts?.deps?.aiMock ?? process.env.AI_MOCK !== "false";
  const signal = opts?.signal;
  const throwIfAborted = () => {
    if (signal?.aborted) {
      throw signal.reason ?? new DOMException("Cancelled", "AbortError");
    }
  };

  throwIfAborted();
  const job = await db.job.findUnique({ where: { id: jobId } });
  if (!job) throw new ApiError("JOB_NOT_FOUND", "Job not found.");
  const resilienceLook = lookSchema.parse(job.look ?? DEFAULT_LOOK);
  autoRetry = { enabled: resilienceLook.doNotDisturbAutoRetry, maxRetries: resilienceLook.maxAutoRetries };
  if (job.status === "CANCELLED") {
    return { nextStage: null, status: "CANCELLED" };
  }
  if (job.status === "DONE" || job.status === "EXPIRED") {
    return { nextStage: null, status: job.status as JobStatus };
  }

  const prevScript = (job.script as JobScriptData | null) ?? {};
  const heartbeatScript: JobScriptData = {
    ...prevScript,
    heartbeatAt: new Date().toISOString(),
  };
  const stageEntryProgress =
    stage === "probe"
      ? 5
      : stage === "extract"
        ? Math.max(job.progress ?? 0, 15, cumulativeProgress(stage, 0.1))
        : cumulativeProgress(stage, 0.1);

  const statusStr = String(job.status);
  if (
    statusStr === "QUEUED" ||
    statusStr === "PROBING" ||
    statusStr === "TRANSCRIBING" ||
    statusStr === "TRANSLATING" ||
    statusStr === "SYNTHESIZING"
  ) {
    if (statusStr === "QUEUED") {
      assertValidTransition(job.status, "RUNNING");
    }
    await db.job.update({
      where: { id: job.id },
      data: {
        status: "RUNNING",
        stage,
        progress: stageEntryProgress,
        startedAt: job.startedAt ?? new Date(),
        script: heartbeatScript as object,
      },
    });
  } else if (stage === "tts" && job.status === "AWAITING_REVIEW") {
    assertValidTransition(job.status, "RUNNING");
    await db.job.update({
      where: { id: job.id },
      data: {
        status: "RUNNING",
        stage: "tts",
        progress: cumulativeProgress("tts", 0.1),
        script: heartbeatScript as object,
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
        script: heartbeatScript as object,
      },
    });
  } else {
    await db.job.update({
      where: { id: job.id },
      data: {
        stage,
        progress: stageEntryProgress,
        script: heartbeatScript as object,
      },
    });
  }
  job.script = heartbeatScript as unknown as typeof job.script;

  await db.jobEvent.create({
    data: {
      jobId: job.id,
      stage,
      status: "RUNNING",
      level: "info",
      message: ({
        probe: "[probe] Claimed job & inspecting prepared source...",
        extract: "[stt] Extracting audio & running Whisper STT...",
        transcribe: "[stt] Extracting audio & running Whisper STT...",
        translate: "[translate] Generating Burmese subtitles...",
        "recap-script": "[translate] Preparing recap narration and subtitles...",
        tts: "[render] Preparing narration audio...",
        captions: "[render] Preparing captions...",
        render: "[render] Rendering final MP4...",
      } satisfies Record<PipelineStage, string>)[stage],
    },
  });

  if (signal?.aborted) {
    throw new DOMException("Cancelled", "AbortError");
  }

  switch (stage) {
    case "probe": {
      let probeResult;
      const probeScript = (job.script as JobScriptData | null) ?? {};
      const hasProvidedSubtitleSegments = Boolean(probeScript.sttSegments?.length);
      let resolvedSourcePath = job.sourcePath ?? `jobs/${job.id}/source.bin`;
      const writeProbeCheckpoint = async (progress: number, message: string) => {
        throwIfAborted();
        const script = (job.script as JobScriptData | null) ?? {};
        const heartbeatScript = { ...script, heartbeatAt: new Date().toISOString() };
        await withPipelineTimeout(db.job.update({
          where: { id: job.id },
          data: { status: "RUNNING", stage: "probe", progress, script: heartbeatScript as object },
        }), 30_000, "Probe telemetry update");
        throwIfAborted();
        job.script = heartbeatScript as unknown as typeof job.script;
        throwIfAborted();
        await withPipelineTimeout(db.jobEvent.create({
          data: { jobId: job.id, stage: "probe", status: "RUNNING", level: "info", message: redactSecrets(message) },
        }), 30_000, "Probe activity log write");
        throwIfAborted();
      };

      await writeProbeCheckpoint(5, "[probe] Resolving prepared source and storage path...");
      const user = await withPipelineTimeout(db.user.findUnique({ where: { id: job.userId } }), 30_000, "User lookup");
      await writeProbeCheckpoint(6, "[probe] Owner lookup complete; resolving media-length plan...");
      const plan = user ? await withPipelineTimeout(db.plan.findUnique({ where: { id: user.planId } }), 30_000, "Plan lookup") : null;
      const baseMaxLenMin = plan?.maxLenMin ?? Number(process.env.MAX_VIDEO_MINUTES ?? 15);
      const maxLenMin = isUnlimitedAdmin(user)
        ? Math.max(baseMaxLenMin, ADMIN_UNLIMITED_MAX_LEN_MIN)
        : baseMaxLenMin;
      if (probeScript.subtitleOnly && hasProvidedSubtitleSegments) {
        if (!job.sourceSeconds || job.sourceSeconds > maxLenMin * 60) {
          throw new ApiError("PLAN_LIMIT_VIDEO_LENGTH", `SRT duration exceeds your plan limit of ${maxLenMin} minutes.`);
        }
        await db.job.update({
          where: { id: job.id },
          data: { progress: cumulativeProgress("probe", 1) },
        });
        await db.jobEvent.create({
          data: {
            jobId: job.id,
            stage: "probe",
            status: "RUNNING",
            level: "info",
            message: `Using ${probeScript.sttSegments?.length ?? 0} provided SRT cues — skipped media probe, audio extraction, and STT (0 Credits).`,
          },
        });
        return { nextStage: "transcribe", status: "RUNNING" };
      }

      const preparedSourceId = probeScript.preparedSourceId;
      if (!preparedSourceId) {
        await writeProbeCheckpoint(7, "[probe] Plan resolved; reading preparation metadata...");
      }
      let sourceStat: Awaited<ReturnType<typeof store.stat>> = null;
      try {
        sourceStat = await withPipelineTimeout(store.stat(resolvedSourcePath), 30_000, "Source storage stat");
        throwIfAborted();
      } catch (err) {
        if (signal?.aborted) throw signal.reason ?? err;
        await writeProbeCheckpoint(9, `[probe] Source stat failed: ${err instanceof Error ? err.message : String(err)}`);
        throw err;
      }
      if (!preparedSourceId) {
        await writeProbeCheckpoint(10, sourceStat
          ? `[probe] Source exists (${sourceStat.size} bytes); checking prepared-source fast path...`
          : "[probe] Source not on local storage; attempting restore from remote storage...");
      }

      // Prepared-source jobs already carry verified byte-count and duration metadata.
      // A successful object stat is sufficient: do not read the prep manifest or
      // materialize/re-probe the media payload on this fast path.
      if (
        job.sourceKind !== "LINK" &&
        preparedSourceId &&
        sourceStat &&
        sourceStat.size > 0 &&
        (job.sourceSize == null || Number(job.sourceSize) > 0) &&
        typeof job.sourceSeconds === "number" && job.sourceSeconds > 0
      ) {
        const cachedDur = job.sourceSeconds;
        if (cachedDur > maxLenMin * 60) {
          throw new ApiError(
            "PLAN_LIMIT_VIDEO_LENGTH",
            `Video exceeds your plan limit of ${maxLenMin} minutes.`,
          );
        }
        throwIfAborted();
        await db.job.update({
          where: { id: job.id },
          data: {
            sourcePath: resolvedSourcePath,
            sourceSeconds: cachedDur,
            progress: 15,
          },
        });
        throwIfAborted();
        await db.jobEvent.create({
          data: {
            jobId: job.id,
            stage: "probe",
            status: "RUNNING",
            level: "info",
            message: `[probe] Prepared source verified (${sourceStat.size} bytes, ${Math.round(cachedDur)}s) — advancing to STT`,
          },
        });
        throwIfAborted();
        return { nextStage: hasProvidedSubtitleSegments ? "transcribe" : "extract", status: "RUNNING" };
      }

      await writeProbeCheckpoint(7, preparedSourceId
        ? "[probe] Prepared source metadata incomplete; reading cached preparation metadata..."
        : "[probe] Reading cached preparation metadata...");
      const prep = await withPipelineTimeout(
        readJobPrepCache(store, job.id),
        30_000,
        "Prepared source metadata read",
      );
      throwIfAborted();
      await writeProbeCheckpoint(7, "[probe] Prepared source metadata resolved.");
      if (preparedSourceId) {
        await writeProbeCheckpoint(10, sourceStat
          ? `[probe] Source exists (${sourceStat.size} bytes); checking prepared-source fast path...`
          : "[probe] Source not on local storage; attempting restore from remote storage...");
      }
      if (
        job.sourceKind !== "LINK" &&
        sourceStat && sourceStat.size > 0 &&
        typeof job.sourceSeconds === "number" && job.sourceSeconds > 0 &&
        (job.sourceKind === "AUDIO" || prep?.completedStages?.includes("probe"))
      ) {
        const cachedDur = prep?.durationSeconds ?? job.sourceSeconds;
        if (cachedDur > maxLenMin * 60) {
          throw new ApiError(
            "PLAN_LIMIT_VIDEO_LENGTH",
            `Video exceeds your plan limit of ${maxLenMin} minutes.`,
          );
        }
        throwIfAborted();
        await db.job.update({
          where: { id: job.id },
          data: {
            sourcePath: resolvedSourcePath,
            sourceSeconds: cachedDur,
            progress: 15,
          },
        });
        throwIfAborted();
        await db.jobEvent.create({
          data: {
            jobId: job.id,
            stage: "probe",
            status: "RUNNING",
            level: "info",
            message: `[probe] Prepared source verified (${sourceStat.size} bytes, ${Math.round(cachedDur)}s) — advancing to STT`,
          },
        });
        throwIfAborted();
        return { nextStage: hasProvidedSubtitleSegments ? "transcribe" : "extract", status: "RUNNING" };
      }

      if (job.sourceKind === "LINK") {
        await writeProbeCheckpoint(8, "[probe] Resolving source URL and saved link media...");
        if (!job.sourceUrl) {
          throw new ApiError("LINK_UNREACHABLE", "Missing video URL.");
        }
        resolvedSourcePath = job.sourcePath ?? `jobs/${job.id}/source.bin`;
        const existingStat = await withPipelineTimeout(store.stat(resolvedSourcePath), 30_000, "Downloaded link media stat").catch(() => null);
        await writeProbeCheckpoint(9, existingStat ? `[probe] Reusing downloaded link media (${existingStat.size} bytes).` : "[probe] Link media not cached; starting source download...");
        if (existingStat && existingStat.size > 0 && (job.sourceSeconds ?? 0) > 0) {
          await db.job.update({
            where: { id: job.id },
            data: {
              sourcePath: resolvedSourcePath,
              progress: cumulativeProgress("probe", 1),
            },
          });
          await db.jobEvent.create({
            data: {
              jobId: job.id,
              stage: "probe",
              status: "RUNNING",
              level: "info",
              message: `Reused previously downloaded link media (${Math.round(job.sourceSeconds ?? 0)}s)`,
            },
          });
          return { nextStage: hasProvidedSubtitleSegments ? "transcribe" : "extract", status: "RUNNING" };
        }
        const cookiePlatform = detectCookiePlatformForUrl(job.sourceUrl);
        const ephemeralCandidates = [
          `sources/${job.userId}/cookies-${cookiePlatform}.txt`,
          `sources/${job.userId}/cookies.txt`,
        ];
        let requestCookieOverride: string | null = null;
        for (const rel of ephemeralCandidates) {
          if (await store.stat(rel)) {
            requestCookieOverride = await store
              .readFile(rel)
              .then((b) => b.toString("utf8"))
              .catch(() => null);
            if (requestCookieOverride?.trim()) break;
          }
        }

        let dbCookiesText: string | null = null;
        const sessionSecret = (await getRuntimeEnvValue("SESSION_SECRET")) ?? "";
        if (typeof db.userMediaCookie?.findMany === "function" && sessionSecret) {
          const rows = await db.userMediaCookie
            .findMany({ where: { userId: job.userId } })
            .catch(() => []);
          const exact = rows.find((r) => r.platform === cookiePlatform);
          const fallbackGeneral = rows.find((r) => r.platform === "general");
          const picked = exact ?? fallbackGeneral;
          if (picked) {
            try {
              dbCookiesText = decryptCookieSecret(picked.encryptedValue, sessionSecret);
            } catch {
              dbCookiesText = null;
            }
          }
        }

        const work = store.driver === "r2" ? await createScopedTempDir("alice-link-") : null;
        try {
          const absOut = work
            ? path.join(work.dir, "source.bin")
            : resolveSafeStoragePath(resolvedSourcePath);
          await writeProbeCheckpoint(10, "[probe] Downloading linked source and verifying media streams...");
          probeResult = await media.downloadLink({
            url: job.sourceUrl,
            outAbsPath: absOut,
            maxLenMin,
            includeVideo: job.mode !== "MANUAL" || Boolean(job.voiceId),
            cookiesText: requestCookieOverride,
            dbCookiesText,
            aiMock,
            signal,
          });
          await writeProbeCheckpoint(14, `[probe] Linked media downloaded (${Math.round(probeResult.durationSeconds)}s); persisting source...`);
          if (work) {
            await store.writeFileFromPath(resolvedSourcePath, absOut, {
              contentType: "video/mp4",
            });
          }
        } finally {
          await work?.cleanup();
        }
      } else {
        let absIn: string;
        try {
          await writeProbeCheckpoint(10, `[probe] Resolving source file ${resolvedSourcePath} from local storage/R2...`);
          absIn = await withPipelineTimeout(
            materializeInputAbs(store, resolvedSourcePath),
            30_000,
            "Source restore from storage",
          );
          const localStat = await withPipelineTimeout(fs.stat(absIn), 30_000, "Restored source file stat");
          if (!localStat.isFile() || localStat.size <= 0) throw Object.assign(new Error("Source file is empty or missing"), { code: "ENOENT" });
          await writeProbeCheckpoint(12, `[probe] Source ready (${localStat.size} bytes); probing duration and audio/video streams with ffprobe...`);
        } catch (err) {
          const code = (err as { code?: string; statusCode?: number } | null)?.code;
          if (code === "ENOENT" || !sourceStat) {
            throw new ApiError(
              "SOURCE_FILE_MISSING",
              "Uploaded source file expired after server restart — please re-upload the file in Step 1.",
            );
          }
          throw err;
        }
        try {
          probeResult = await withPipelineTimeout(media.probe({
            absPath: absIn,
            sourceKind: job.sourceKind === "AUDIO" ? "AUDIO" : "VIDEO",
            durationHintSec: job.sourceSeconds,
            maxLenMin,
            aiMock,
            signal,
          }), 25_000, "ffprobe media inspection");
        } catch (err) {
          const code = (err as { code?: string } | null)?.code;
          if (code === "ETIMEDOUT") {
            throw new ApiError("INTERNAL", "ffprobe timed out after 20 seconds while inspecting the source.");
          }
          throw err;
        }
        await writeProbeCheckpoint(15, `[probe] ffprobe complete (${Math.round(probeResult.durationSeconds)}s, ${probeResult.format}) — advancing to STT.`);
      }

      throwIfAborted();
      await db.job.update({
        where: { id: job.id },
        data: {
          sourcePath: resolvedSourcePath,
          sourceSeconds: probeResult.durationSeconds,
          progress: cumulativeProgress("probe", 1),
        },
      });
      throwIfAborted();
      await db.jobEvent.create({
        data: {
          jobId: job.id,
          stage: "probe",
          status: "RUNNING",
          level: "info",
          message: `Media verified (${Math.round(probeResult.durationSeconds)}s, ${probeResult.format})`,
        },
      });
      throwIfAborted();
      return { nextStage: hasProvidedSubtitleSegments ? "transcribe" : "extract", status: "RUNNING" };
    }

    case "extract": {
      const srcRel = job.sourcePath ?? `jobs/${job.id}/source.bin`;
      const audioRel = `jobs/${job.id}/audio.wav`;
      const prep = await readJobPrepCache(store, job.id);
      const existingWavStat = await store.stat(audioRel).catch(() => null);
      if (existingWavStat && existingWavStat.size > 0) {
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
            message: prep?.completedStages?.includes("extract")
              ? "16 kHz mono audio reused from Step 2 preparation"
              : "16 kHz mono audio reused from saved checkpoint",
          },
        });
        return { nextStage: "transcribe", status: "RUNNING" };
      }

      const sourceAbsPath = await materializeInputAbs(store, srcRel);
      const work = store.driver === "r2" ? await createScopedTempDir("alice-extract-") : null;
      try {
        const outAudioAbsPath = work
          ? path.join(work.dir, "audio.wav")
          : resolveSafeStoragePath(audioRel);
        await media.extractAudio({
          sourceAbsPath,
          outAudioAbsPath,
          sourceKind: job.sourceKind === "AUDIO" ? "AUDIO" : job.sourceKind === "LINK" ? "LINK" : "VIDEO",
          aiMock,
          signal,
        });
        if (work) {
          await store.writeFileFromPath(audioRel, outAudioAbsPath, { contentType: "audio/wav" });
        }
      } finally {
        await work?.cleanup();
      }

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
      const providedScript = (job.script as JobScriptData | null) ?? {};
      if (providedScript.sttSegments?.length) {
        const sourceLanguage = job.sourceLang ?? providedScript.sourceLanguage ?? "en";
        const segments = providedScript.sttSegments;
        const nextScript: JobScriptData = {
          ...providedScript,
          sourceLanguage,
          sourceSegments: providedScript.sourceSegments ?? segments,
          segments,
        };
        if (job.mode === "MANUAL") {
          const srtRel = `jobs/${job.id}/subtitles.srt`;
          await store.writeFile(srtRel, segmentsToSrt(segments, sourceLanguage));
          await db.job.update({
            where: { id: job.id },
            data: {
              status: "AWAITING_TRANSLATION",
              stage: "translate",
              progress: cumulativeProgress("transcribe", 1),
              sourceLang: sourceLanguage,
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
              message: `Accepted ${segments.length} provided SRT cues — skipped audio extraction and STT (0 Credits).`,
            },
          });
          return { nextStage: null, status: "AWAITING_TRANSLATION" };
        }
        await db.job.update({
          where: { id: job.id },
          data: {
            progress: cumulativeProgress("transcribe", 1),
            sourceLang: sourceLanguage,
            script: nextScript as object,
          },
        });
        await db.jobEvent.create({
          data: {
            jobId: job.id,
            stage: "transcribe",
            status: "RUNNING",
            level: "info",
            message: `Accepted ${segments.length} provided SRT cues — skipped audio extraction and STT (0 Credits).`,
          },
        });
        const proCanDirect =
          job.mode === "PRO" &&
          (aiMock || hasProDirectLlmKey() || Boolean(opts?.deps?.ai));
        return {
          nextStage: proCanDirect || job.mode === "DUBBING" ? "recap-script" : "translate",
          status: "RUNNING",
        };
      }
      const prep = await readJobPrepCache(store, job.id);
      if (
        prep?.completedStages?.includes("transcribe") &&
        prep.script?.segments &&
        prep.script.segments.length > 0
      ) {
        const sttLang = prep.sourceLanguage ?? job.sourceLang ?? "en";
        const preScript: JobScriptData = {
          ...((job.script as JobScriptData | null) ?? {}),
          sourceLanguage: sttLang,
          segments: prep.script.segments,
          ...(prep.script.sourceSegments ? { sourceSegments: prep.script.sourceSegments } : {}),
          ...(prep.script.recap ? { recap: prep.script.recap } : {}),
        };

        if (job.mode === "MANUAL" && !prep.completedStages.includes("translate")) {
          const draftSrt = segmentsToSrt(prep.script.segments, sttLang);
          const srtRel = `jobs/${job.id}/subtitles.srt`;
          await store.writeFile(srtRel, draftSrt);

          assertValidTransition("RUNNING", "AWAITING_TRANSLATION");
          await db.job.update({
            where: { id: job.id },
            data: {
              status: "AWAITING_TRANSLATION",
              stage: "translate",
              progress: cumulativeProgress("transcribe", 1),
              sourceLang: job.sourceLang ?? sttLang,
              srtPath: srtRel,
              script: preScript as object,
            },
          });
          await db.jobEvent.create({
            data: {
              jobId: job.id,
              stage: "transcribe",
              status: "AWAITING_TRANSLATION",
              level: "info",
              message: `Reused Step 2 transcript (${prep.script.segments.length} segments) — awaiting manual translation`,
            },
          });
          return { nextStage: null, status: "AWAITING_TRANSLATION" };
        }

        await db.job.update({
          where: { id: job.id },
          data: {
            progress: cumulativeProgress("transcribe", 1),
            sourceLang: job.sourceLang ?? sttLang,
            script: preScript as object,
          },
        });
        await db.jobEvent.create({
          data: {
            jobId: job.id,
            stage: "transcribe",
            status: "RUNNING",
            level: "info",
            message: `Reused Step 2 transcript (${prep.script.segments.length} segments)`,
          },
        });
        const proCanDirect =
          job.mode === "PRO" &&
          !prep.completedStages.includes("translate") &&
          (aiMock || hasProDirectLlmKey() || Boolean(opts?.deps?.ai));
        return {
          nextStage: proCanDirect ? "recap-script" : "translate",
          status: "RUNNING",
        };
      }

      const audioBuf = await store.readFile(`jobs/${job.id}/audio.wav`);
      const ephemeralKeys = getEphemeralJobKeys(job.id);
      const dbOrMockKeys =
        job.mode === "MANUAL"
          ? opts?.deps?.userKeysResolver
            ? await opts.deps.userKeysResolver(job.userId)
            : await resolveUserKeysFromDb(db, job.userId)
          : undefined;
      const userKeys =
        job.mode === "MANUAL" || ephemeralKeys
          ? { ...(dbOrMockKeys ?? {}), ...(ephemeralKeys ?? {}) }
          : undefined;

      const sttScript = (job.script as JobScriptData | null) ?? {};
      const sttRes = await ai.transcribe(
        {
          audio: audioBuf,
          languageCode: job.sourceLang ?? undefined,
          durationHintSec: job.sourceSeconds ?? 30,
        },
        {
          mode: job.mode,
          userKeys,
          providerPreference: sttScript.aiProvider,
          signal,
        },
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
        if (nextScript.telegram?.chatId) {
          void notifyTelegramJobStage({
            jobId: job.id,
            mode: job.mode,
            sourceName: job.sourceName,
            creditsHeld: job.creditsHeld,
            status: "AWAITING_TRANSLATION",
            telegram: nextScript.telegram,
          }).catch(() => {});
        }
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

      const proCanDirectStoryRecap =
        job.mode === "PRO" &&
        (aiMock || hasProDirectLlmKey() || Boolean(opts?.deps?.ai));
      const directToScriptStage = proCanDirectStoryRecap || job.mode === "DUBBING";
      return {
        nextStage: directToScriptStage ? "recap-script" : "translate",
        status: "RUNNING",
      };
    }

    case "translate": {
      const prep = await readJobPrepCache(store, job.id);
      if (
        prep?.mode === job.mode &&
        prep?.lang === job.lang &&
        prep.completedStages?.includes("translate") &&
        prep.script?.segments &&
        prep.script.segments.length > 0
      ) {
        const nextScript: JobScriptData = {
          ...((job.script as JobScriptData | null) ?? {}),
          ...prep.script,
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
            message: `Reused Step 2/3 translation (${prep.script.segments.length} segments)`,
          },
        });
        const nextStage: PipelineStage =
          job.mode === "AI" || job.mode === "PRO" ? "recap-script" : "captions";
        return { nextStage, status: "RUNNING" };
      }

      const currentScript = (job.script as JobScriptData | null) ?? {};
      const segments: Segment[] = currentScript.segments ?? [];
      if (segments.length === 0) {
        throw new ApiError("SOURCE_NO_AUDIO", "No speech segments to translate.");
      }

      const cleanTitle = sanitizeMovieTitle(currentScript.movieTitle || job.sourceName || "") || undefined;
      let resolvedMovieContext = currentScript.movieContext ?? null;
      if (!resolvedMovieContext && cleanTitle) {
        resolvedMovieContext =
          typeof ai.lookupMovieContext === "function"
            ? await ai
                .lookupMovieContext(
                  { title: cleanTitle },
                  { providerPreference: currentScript.aiProvider, signal },
                )
                .catch(() => inferHeuristicMovieContext(cleanTitle, "heuristic"))
            : inferHeuristicMovieContext(cleanTitle, "heuristic");
      }

      const ephemeralKeys = getEphemeralJobKeys(job.id);
      const dbOrMockKeys =
        job.mode === "MANUAL"
          ? opts?.deps?.userKeysResolver
            ? await opts.deps.userKeysResolver(job.userId)
            : await resolveUserKeysFromDb(db, job.userId)
          : undefined;
      const userKeys =
        job.mode === "MANUAL" || ephemeralKeys
          ? { ...(dbOrMockKeys ?? {}), ...(ephemeralKeys ?? {}) }
          : undefined;

      const trRes = await ai.translate(
        {
          segments,
          from: job.sourceLang ?? currentScript.sourceLanguage ?? "en",
          to: job.lang,
          style: job.mode === "SUBTITLE" ? "literal" : "recap",
          movieContext: resolvedMovieContext ?? undefined,
          keepNames: currentScript.keepNames,
          narrativePov: lookSchema.parse(job.look ?? DEFAULT_LOOK).narrativePov,
        },
        { mode: job.mode, userKeys, providerPreference: currentScript.aiProvider, signal },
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

      const translatedSegments = applyLexiconToSegments(
        trRes.segments,
        currentScript.burmeseLexicon,
      );

      const nextScript: JobScriptData = {
        ...currentScript,
        ...(cleanTitle ? { movieTitle: cleanTitle } : {}),
        ...(resolvedMovieContext ? { movieContext: resolvedMovieContext } : {}),
        segments: translatedSegments,
        heartbeatAt: new Date().toISOString(),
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
            ...(trRes.glossaryValidation
              ? { glossaryViolations: trRes.glossaryValidation.totalViolations }
              : {}),
          },
        },
      });

      const translateLook = lookSchema.parse(job.look ?? DEFAULT_LOOK);
      if (translateLook.exportMode === "script_srt") {
        const srtRel = `jobs/${job.id}/subtitles.srt`;
        const srtText = segmentsToSrt(
          translatedSegments.map((s) => ({
            ...s,
            text: s.translated || s.text,
          })),
          job.lang || "my",
        );
        const scriptRel = `jobs/${job.id}/script.txt`;
        const scriptTxt = translatedSegments
          .map((s) => (s.translated || s.text).trim())
          .filter(Boolean)
          .join("\n");
        await store.writeFile(srtRel, srtText);
        await store.writeFile(scriptRel, scriptTxt);
        await db.jobEvent.create({
          data: {
            jobId: job.id,
            stage: "translate",
            status: "DONE",
            level: "info",
            message: "[export] Fast Export completed (Script + SRT only — skipped TTS & MP4 render)",
          },
        });
        await settleJobSuccess(
          job.id,
          {
            srtPath: srtRel,
            script: nextScript,
            progress: 100,
            stage: "translate",
          },
          opts?.deps,
          opts?.runToken,
        );
        return { nextStage: null, status: "DONE" };
      }

      const nextStage: PipelineStage =
        job.mode === "AI" || job.mode === "PRO" || job.mode === "DUBBING"
          ? "recap-script"
          : "captions";
      return { nextStage, status: "RUNNING" };
    }

    case "recap-script": {
      const currentScript = (job.script as JobScriptData | null) ?? {};
      const prep = await readJobPrepCache(store, job.id);

      if (job.mode === "DUBBING") {
        const existingCues =
          currentScript.dubbingCues && currentScript.dubbingCues.length > 0
            ? currentScript.dubbingCues
            : prep?.mode === "DUBBING" &&
                prep?.lang === job.lang &&
                prep.script?.dubbingCues &&
                prep.script.dubbingCues.length > 0
              ? prep.script.dubbingCues
              : null;

        if (existingCues) {
          const rawLook = (job.look && typeof job.look === "object" ? job.look : {}) as Record<string, unknown>;
          const hasCastConfig = Object.prototype.hasOwnProperty.call(rawLook, "castVoices");
          const parsedLook = lookSchema.parse(job.look ?? DEFAULT_LOOK);
          const castAssignment = hasCastConfig
            ? autoAssignDubbingCuesToCast(existingCues, parsedLook.castVoices)
            : { cues: existingCues, slots: parsedLook.castVoices };
          const preparedCues = castAssignment.cues;
          const syncedSegments = dubbingCuesToSegments(preparedCues);
          const nextScript: JobScriptData = {
            ...currentScript,
            ...(prep?.script ?? {}),
            dubbingCues: preparedCues,
            segments: syncedSegments,
          };
          await db.job.update({
            where: { id: job.id },
            data: {
              progress: cumulativeProgress("recap-script", 1),
              script: nextScript as object,
              ...(hasCastConfig ? { look: { ...parsedLook, castVoices: castAssignment.slots } as object } : {}),
            },
          });
          await db.jobEvent.create({
            data: {
              jobId: job.id,
              stage: "recap-script",
              status: "RUNNING",
              level: "info",
              message: `Prepared multi-speaker dubbing dialogue (${preparedCues.length} cues)`,
            },
          });
          return { nextStage: "tts", status: "RUNNING" };
        }

        const sourceSegments = currentScript.sourceSegments ?? currentScript.segments ?? [];
        const cleanTitle =
          sanitizeMovieTitle(currentScript.movieTitle || job.sourceName || "") || undefined;
        let resolvedMovieContext = currentScript.movieContext ?? null;
        if (!resolvedMovieContext && cleanTitle) {
          resolvedMovieContext =
            typeof ai.lookupMovieContext === "function"
              ? await ai
                  .lookupMovieContext(
                    { title: cleanTitle },
                    { providerPreference: currentScript.aiProvider, signal },
                  )
                  .catch(() => inferHeuristicMovieContext(cleanTitle, "heuristic"))
              : inferHeuristicMovieContext(cleanTitle, "heuristic");
        }

        const rawDubbingCues = await ai.generateDubbingScript(
          {
            segments: sourceSegments,
            targetLang: job.lang,
            movieContext: resolvedMovieContext ?? undefined,
            narrativePov: lookSchema.parse(job.look ?? DEFAULT_LOOK).narrativePov,
          },
          { providerPreference: currentScript.aiProvider, signal },
        );
        const lexiconCues = applyLexiconToDubbingCues(
          rawDubbingCues,
          currentScript.burmeseLexicon,
        );
        const castLook = lookSchema.parse(job.look ?? DEFAULT_LOOK);
        const castAssignment = autoAssignDubbingCuesToCast(lexiconCues, castLook.castVoices);
        const dubbingCues = castAssignment.cues;
        const syncedSegments = dubbingCuesToSegments(dubbingCues);
        const nextScript: JobScriptData = {
          ...currentScript,
          ...(cleanTitle ? { movieTitle: cleanTitle } : {}),
          ...(resolvedMovieContext ? { movieContext: resolvedMovieContext } : {}),
          sourceSegments,
          dubbingCues,
          segments: syncedSegments,
          heartbeatAt: new Date().toISOString(),
        };
        await db.job.update({
          where: { id: job.id },
          data: {
            progress: cumulativeProgress("recap-script", 1),
            script: nextScript as object,
            look: { ...castLook, castVoices: castAssignment.slots } as object,
          },
        });
        await db.jobEvent.create({
          data: {
            jobId: job.id,
            stage: "recap-script",
            status: "RUNNING",
            level: "info",
            message: `Diarized & translated multi-speaker dubbing script (${dubbingCues.length} cues)`,
          },
        });
        return { nextStage: "tts", status: "RUNNING" };
      }

      if (
        prep?.mode === job.mode &&
        prep?.lang === job.lang &&
        prep.completedStages?.includes("recap-script") &&
        prep.script?.recap
      ) {
        const plan = prep.script.recap;
        const nextScript: JobScriptData = {
          ...currentScript,
          ...prep.script,
          recap: plan,
        };
        const shouldPauseForReview =
          (job.mode === "AI" || job.mode === "PRO") && !currentScript.reviewed;

        if (shouldPauseForReview) {
          nextScript.reviewed = false;
          assertValidTransition("RUNNING", "AWAITING_REVIEW");
          await db.job.update({
            where: { id: job.id },
            data: {
              status: "AWAITING_REVIEW",
              stage: "tts",
              progress: cumulativeProgress("recap-script", 1),
              script: nextScript as object,
            },
          });
          await db.jobEvent.create({
            data: {
              jobId: job.id,
              stage: "recap-script",
              status: "AWAITING_REVIEW",
              level: "info",
              message: `Reused Step 2/3 script (${plan.keep.length} scenes) — awaiting script & credit review`,
            },
          });
          return { nextStage: null, status: "AWAITING_REVIEW" };
        }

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
            message: `Reused Step 2/3 script (${plan.keep.length} scenes)`,
          },
        });
        return { nextStage: "tts", status: "RUNNING" };
      }

      const sourceSegments = currentScript.sourceSegments ?? currentScript.segments ?? [];
      const durationSec = job.sourceSeconds ?? 60;
      const isPro = job.mode === "PRO";
      const cleanTitle = sanitizeMovieTitle(currentScript.movieTitle || job.sourceName || "") || undefined;
      let resolvedMovieContext = currentScript.movieContext ?? null;
      if (!resolvedMovieContext && cleanTitle) {
        resolvedMovieContext =
          typeof ai.lookupMovieContext === "function"
            ? await ai
                .lookupMovieContext(
                  { title: cleanTitle },
                  { providerPreference: currentScript.aiProvider, signal },
                )
                .catch(() => inferHeuristicMovieContext(cleanTitle, "heuristic"))
            : inferHeuristicMovieContext(cleanTitle, "heuristic");
      }

      const srcRel = job.sourcePath ?? `jobs/${job.id}/source.bin`;
      const keyframes =
        isPro && job.sourceKind !== "AUDIO" && media.extractKeyframes
          ? await (async () => {
              const sourceAbsPath = await materializeInputAbs(store, srcRel);
              return media.extractKeyframes!({
                sourceAbsPath,
                durationSeconds: durationSec,
                maxFrames: 14,
                aiMock,
                signal,
              });
            })().catch(() => [])
          : [];

      const look = lookSchema.parse(job.look ?? DEFAULT_LOOK);
      const recapEphemeralKeys = getEphemeralJobKeys(job.id);
      const recapDbKeys = job.mode === "MANUAL"
        ? opts?.deps?.userKeysResolver
          ? await opts.deps.userKeysResolver(job.userId)
          : await resolveUserKeysFromDb(db, job.userId)
        : undefined;
      const recapUserKeys = recapEphemeralKeys || recapDbKeys
        ? { ...(recapDbKeys ?? {}), ...(recapEphemeralKeys ?? {}) }
        : undefined;
      const rawPlan = await ai.planRecap(
        {
          segments: sourceSegments,
          durationSeconds: durationSec,
          mode: isPro ? "PRO" : "AI",
          lang: job.lang,
          keyframes,
          titleHint: cleanTitle,
          movieContext: resolvedMovieContext ?? undefined,
          targetLength: look.targetLength,
          narrativePov: look.narrativePov,
          endingStyle: look.endingStyle,
          keepNames: currentScript.keepNames,
        },
        { mode: job.mode, userKeys: recapUserKeys, providerPreference: currentScript.aiProvider, signal },
      );

      const localizedPlan = isPro
        ? await ensureProRecapLocalized({
            plan: rawPlan,
            sourceSegments,
            sourceLanguage: job.sourceLang ?? currentScript.sourceLanguage ?? "en",
            targetLang: job.lang,
            titleHint: cleanTitle,
            movieContext: resolvedMovieContext ?? undefined,
            translateFn: (trInput) =>
              ai.translate({ ...trInput, narrativePov: look.narrativePov }, {
                mode: job.mode,
                userKeys: recapUserKeys,
                providerPreference: currentScript.aiProvider,
                signal,
              }),
          }).catch(() => rawPlan)
        : rawPlan;
      const plan = applyLexiconToPlan(localizedPlan, currentScript.burmeseLexicon);

      let nextScript: JobScriptData = {
        ...currentScript,
        ...(cleanTitle ? { movieTitle: cleanTitle } : {}),
        ...(resolvedMovieContext ? { movieContext: resolvedMovieContext } : {}),
        recap: plan,
        heartbeatAt: new Date().toISOString(),
      };

      if (isPro) {
        const hasStoryBeats = plan.keep.some((k) => Boolean(k.narration?.trim()));
        let baseForRemap = sourceSegments;

        // If Gemini fallback kicked in without story beats and source wasn't translated yet, translate kept dialogue
        const alreadyTranslated = sourceSegments.some((s) => Boolean(s.translated?.trim()));
        const sourceLang = job.sourceLang ?? currentScript.sourceLanguage ?? "en";
        if (!hasStoryBeats && !alreadyTranslated && sourceSegments.length > 0 && sourceLang !== job.lang) {
          const trRes = await ai
            .translate(
              {
                segments: sourceSegments,
                from: sourceLang,
                to: job.lang,
                style: "recap",
                movieContext: resolvedMovieContext ?? undefined,
                keepNames: currentScript.keepNames,
              },
              { mode: job.mode, userKeys: recapUserKeys, providerPreference: currentScript.aiProvider, signal },
            )
            .catch(() => null);
          if (trRes) baseForRemap = trRes.segments;
        }

        const recapSegments = remapSegmentsToRecapTimeline(plan, baseForRemap, job.lang);
        plan.narrationSegments = recapSegments;

        nextScript = {
          ...currentScript,
          ...(cleanTitle ? { movieTitle: cleanTitle } : {}),
          ...(resolvedMovieContext ? { movieContext: resolvedMovieContext } : {}),
          sourceSegments,
          segments: recapSegments,
          recap: plan,
        };
      }

      const shouldPauseForReview =
        (job.mode === "AI" || job.mode === "PRO") && !currentScript.reviewed;

      if (shouldPauseForReview) {
        nextScript.reviewed = false;
        assertValidTransition("RUNNING", "AWAITING_REVIEW");
        await db.job.update({
          where: { id: job.id },
          data: {
            status: "AWAITING_REVIEW",
            stage: "tts",
            progress: cumulativeProgress("recap-script", 1),
            script: nextScript as object,
          },
        });
        await db.jobEvent.create({
          data: {
            jobId: job.id,
            stage: "recap-script",
            status: "AWAITING_REVIEW",
            level: "info",
            message: isPro
              ? `Visual recap script ready (${plan.keep.length} scenes, ${keyframes.length} keyframes) — awaiting script & credit review`
              : `Recap script ready (${plan.keep.length} clip ranges) — awaiting script & credit review`,
            meta: {
              clips: plan.keep.length,
              keyframes: keyframes.length,
              visualAnalyzed: Boolean(plan.visualAnalyzed),
            },
          },
        });
        if (nextScript.telegram?.chatId) {
          void notifyTelegramJobStage({
            jobId: job.id,
            mode: job.mode,
            sourceName: job.sourceName,
            creditsHeld: job.creditsHeld,
            status: "AWAITING_REVIEW",
            telegram: nextScript.telegram,
            title: plan.title,
            sceneCount: plan.keep.length,
          }).catch(() => {});
        }
        return { nextStage: null, status: "AWAITING_REVIEW" };
      }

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
          message: isPro
            ? `Planned visual storytelling recap (${plan.keep.length} clips, ${keyframes.length} keyframes)`
            : `Planned recap (${plan.keep.length} clip ranges)`,
          meta: {
            clips: plan.keep.length,
            keyframes: keyframes.length,
            visualAnalyzed: Boolean(plan.visualAnalyzed),
          },
        },
      });
      return { nextStage: "tts", status: "RUNNING" };
    }

    case "tts": {
      const currentScript = (job.script as JobScriptData | null) ?? {};
      const look = lookSchema.parse(job.look ?? DEFAULT_LOOK);
      const userVoiceProfiles = opts?.deps?.userVoiceProfilesResolver
        ? await opts.deps.userVoiceProfilesResolver(job.userId)
        : await resolveUserVoiceProfilesFromDb(db, job.userId);

      const ttsOut = await synthesizeJobNarration({
        jobId: job.id,
        mode: job.mode,
        lang: job.lang,
        voiceId: job.voiceId,
        look,
        script: currentScript,
        userVoiceProfiles,
        ai,
        media,
        store,
        aiMock,
        signal,
      });

      if (ttsOut.fallback) {
        await db.jobEvent.create({
          data: {
            jobId: job.id,
            stage: "tts",
            status: "RUNNING",
            level: "warn",
            message: `Switched TTS provider ${ttsOut.fallback.from} -> ${ttsOut.fallback.to}`,
            meta: ttsOut.fallback,
          },
        });
      }

      await db.job.update({
        where: { id: job.id },
        data: {
          progress: cumulativeProgress("tts", 1),
          script: ttsOut.script as object,
        },
      });
      await db.jobEvent.create({
        data: {
          jobId: job.id,
          stage: "tts",
          status: "RUNNING",
          level: "info",
          message: `Voiceover ready (${Math.round(ttsOut.seconds)}s via ${ttsOut.provider})`,
        },
      });
      return { nextStage: "captions", status: "RUNNING" };
    }

    case "captions": {
      const currentScript = (job.script as JobScriptData | null) ?? {};
      const segments = currentScript.segments ?? [];
      const look = lookSchema.parse(job.look ?? DEFAULT_LOOK);
      const dims = resolveEffectiveRenderDimensions(look);
      const totalAssDuration =
        currentScript.narrationSeconds ??
        (job.mode === "PRO" && currentScript.recap?.keep?.length
          ? currentScript.recap.keep.reduce(
              (s, c) => s + (c.targetSeconds ?? Math.max(0.5, c.end - c.start)),
              0,
            )
          : job.sourceSeconds ?? 30);

      const enrichedSegments = await ensureSecondarySubtitles({
        segments,
        voiceLang: job.lang,
        subtitleLang: look.subtitleLang,
        mode: job.mode,
        providerPreference: currentScript.aiProvider,
        movieContext: currentScript.movieContext,
        ai,
        signal,
      });
      const subSegments = buildSubtitleSegmentsForLook(enrichedSegments, {
        voiceLang: job.lang,
        subtitleLang: look.subtitleLang,
      });
      const srtSegments = subSegments.length > 0 ? subSegments : enrichedSegments;
      const srtText = segmentsToSrt(srtSegments, job.lang);
      const srtRel = `jobs/${job.id}/subtitles.srt`;
      await store.writeFile(srtRel, srtText);

      const assText = segmentsToAss(subSegments, look, job.lang, dims, totalAssDuration);
      await store.writeFile(`jobs/${job.id}/captions.ass`, assText);

      const recapTitle = currentScript.recap?.title ?? job.sourceName ?? "Video Recap";
      const postKit = currentScript.recap?.postKit ?? buildFallbackCreatorPostKit({
        title: recapTitle,
        hook: currentScript.recap?.hook,
        keep: currentScript.recap?.keep,
        lang: job.lang,
      });
      const postKitText = creatorPostKitToText(postKit);
      const postKitRel = `jobs/${job.id}/postkit.txt`;
      await store.writeFile(postKitRel, postKitText);

      const hasClientLocalVideo = Boolean(currentScript.clientLocalVideo);
      const forceServer = Boolean(currentScript.preferServerRender);
      const isLinkJob =
        job.sourceKind === "LINK" || /^https?:\/\//i.test(job.sourceUrl ?? "");

      if (look.exportMode === "audio_srt") {
        const scriptRel = `jobs/${job.id}/script.txt`;
        const scriptTxt = segments
          .map((s) => (s.translated || s.text).trim())
          .filter(Boolean)
          .join("\n");
        await store.writeFile(scriptRel, scriptTxt);
        await db.jobEvent.create({
          data: {
            jobId: job.id,
            stage: "captions",
            status: "DONE",
            level: "info",
            message: "[export] Fast Export completed (Audio + SRT + Script — skipped MP4 render)",
          },
        });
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
          opts?.runToken,
        );
        return { nextStage: null, status: "DONE" };
      }

      if (job.mode === "SUBTITLE" || job.mode === "DUBBING") {
        if (hasClientLocalVideo && !isLinkJob && !currentScript.telegram?.autoServerRender && !forceServer) {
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
              message:
                job.mode === "DUBBING"
                  ? "Multi-speaker dubbing & subtitles ready — awaiting browser or server render"
                  : "Subtitles ready — awaiting browser or server render",
            },
          });
          return { nextStage: null, status: "AWAITING_BROWSER_RENDER" };
        }

        const hasSourceVideo =
          job.sourceKind !== "AUDIO" &&
          Boolean(job.sourcePath) &&
          Boolean(await store.stat(job.sourcePath!));

        if (hasSourceVideo) {
          await db.job.update({
            where: { id: job.id },
            data: {
              stage: "render",
              renderPath: "server",
              progress: cumulativeProgress("captions", 1),
              srtPath: srtRel,
              postKitPath: postKitRel,
            },
          });
          await db.jobEvent.create({
            data: {
              jobId: job.id,
              stage: "captions",
              status: "RUNNING",
              level: "info",
              message:
                job.mode === "DUBBING"
                  ? "Multi-speaker dubbing & subtitles ready — rendering dubbed output video"
                  : "Subtitles ready — burning captions & Look onto output video",
            },
          });
          return { nextStage: "render", status: "RUNNING" };
        }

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
          opts?.runToken,
        );
        return { nextStage: null, status: "DONE" };
      }

      if (job.mode === "MANUAL") {
        const hasServerMedia =
          Boolean(job.sourcePath) && Boolean(await store.stat(job.sourcePath!));
        const wantsVideoRender =
          Boolean(currentScript.manualAutoRender) &&
          (hasClientLocalVideo || (job.sourceKind !== "AUDIO" && hasServerMedia));

        if (wantsVideoRender) {
          let nextScript = currentScript;
          const narrationRel = `jobs/${job.id}/narration.wav`;
          if (job.voiceId && job.voiceId !== "none" && !(await store.stat(narrationRel))) {
            const ttsOut = await synthesizeJobNarration({
              jobId: job.id,
              mode: job.mode,
              lang: job.lang,
              voiceId: job.voiceId,
              look,
              script: currentScript,
              ai,
              media,
              store,
              aiMock,
              signal,
            });
            nextScript = ttsOut.script;
          }

          if (hasClientLocalVideo && !isLinkJob && !currentScript.telegram?.autoServerRender && !forceServer) {
            assertValidTransition("RUNNING", "AWAITING_BROWSER_RENDER");
            await db.job.update({
              where: { id: job.id },
              data: {
                status: "AWAITING_BROWSER_RENDER",
                stage: "render",
                progress: cumulativeProgress("captions", 1),
                srtPath: srtRel,
                postKitPath: postKitRel,
                script: nextScript as object,
              },
            });
            await db.jobEvent.create({
              data: {
                jobId: job.id,
                stage: "captions",
                status: "AWAITING_BROWSER_RENDER",
                level: "info",
                message:
                  job.voiceId && job.voiceId !== "none"
                    ? "Manual translation & voice ready — awaiting browser or server render"
                    : "Manual subtitles ready — awaiting browser or server render",
              },
            });
            return { nextStage: null, status: "AWAITING_BROWSER_RENDER" };
          }

          await db.job.update({
            where: { id: job.id },
            data: {
              stage: "render",
              renderPath: "server",
              progress: cumulativeProgress("captions", 1),
              srtPath: srtRel,
              postKitPath: postKitRel,
              script: nextScript as object,
            },
          });
          await db.jobEvent.create({
            data: {
              jobId: job.id,
              stage: "captions",
              status: "RUNNING",
              level: "info",
              message:
                job.voiceId && job.voiceId !== "none"
                  ? "Manual translation & voice ready — rendering dubbed output video"
                  : "Manual subtitles ready — burning captions onto output video",
            },
          });
          return { nextStage: "render", status: "RUNNING" };
        }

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
          opts?.runToken,
        );
        return { nextStage: null, status: "DONE" };
      }

      const hasServerVideoForForce =
        forceServer &&
        job.sourceKind !== "AUDIO" &&
        Boolean(job.sourcePath) &&
        Boolean(await store.stat(job.sourcePath!));

      if (currentScript.telegram?.autoServerRender || hasServerVideoForForce) {
        await db.job.update({
          where: { id: job.id },
          data: {
            stage: "render",
            renderPath: "server",
            progress: cumulativeProgress("captions", 1),
            srtPath: srtRel,
            postKitPath: postKitRel,
          },
        });
        await db.jobEvent.create({
          data: {
            jobId: job.id,
            stage: "captions",
            status: "RUNNING",
            level: "info",
            message: hasServerVideoForForce
              ? "Captions & narration ready — starting user-selected server FFmpeg render"
              : "Captions & narration ready — continuing server render for Telegram-synced job",
          },
        });
        return { nextStage: "render", status: "RUNNING" };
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
      const rawLook = lookSchema.parse(job.look ?? DEFAULT_LOOK);
      const hasNarrationAudio = Boolean(await store.stat(`jobs/${job.id}/narration.wav`).catch(() => null));
      const look: Look =
        job.lang === "my" && hasNarrationAudio
          ? {
              ...rawLook,
              originalAudio: "mute",
              dubbingVoices: { ...rawLook.dubbingVoices, duckOriginalAudio: false },
            }
          : job.mode === "DUBBING"
            ? {
                ...rawLook,
                originalAudio:
                  rawLook.dubbingVoices?.duckOriginalAudio === false ? "mute" : "duck",
              }
            : rawLook;
      const sourceDuckVolume =
        look.originalAudio === "duck"
          ? job.mode === "DUBBING"
            ? "0.063"
            : DEFAULT_SOURCE_DUCK_VOLUME
          : undefined;
      const dims = resolveEffectiveRenderDimensions(look);
      const posterRel = look.fbPoster?.bgImagePath?.trim() ?? "";
      const posterBgAbsPath = await resolveOptionalPosterAbs(store, job.userId, posterRel);
      const collageTopAbsPath = await resolveOptionalPosterAbs(store, job.userId, look.fbPoster?.topImagePath?.trim() ?? "");
      const collageBottomAbsPath = await resolveOptionalPosterAbs(store, job.userId, look.fbPoster?.bottomImagePath?.trim() ?? "");
      const recapClips =
        job.mode === "PRO" && currentScript.recap?.keep?.length
          ? getOrderedRecapClips(currentScript.recap, job.sourceSeconds ?? undefined)
          : null;
      const estimatedOutputDuration =
        recapClips && recapClips.length > 0
          ? recapClips.reduce(
              (s, c) => s + (c.targetSeconds ?? Math.max(0.5, c.end - c.start)),
              0,
            )
          : currentScript.narrationSeconds ?? job.sourceSeconds ?? 30;

      const subSegments = buildSubtitleSegmentsForLook(segments, {
        voiceLang: job.lang,
        subtitleLang: look.subtitleLang,
      });
      const srtSegments = subSegments.length > 0 ? subSegments : segments;

      const assRel = `jobs/${job.id}/captions.ass`;
      if (!(await store.stat(assRel))) {
        await store.writeFile(
          assRel,
          segmentsToAss(subSegments, look, job.lang, dims, estimatedOutputDuration),
        );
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
        await store.writeFile(srtRel, segmentsToSrt(srtSegments, job.lang));
      }

      const narrationRel = `jobs/${job.id}/narration.wav`;
      const hasNarration = Boolean(await store.stat(narrationRel));
      const srcRel = job.sourcePath ?? `jobs/${job.id}/source.bin`;
      const outRel = `jobs/${job.id}/output.mp4`;
      const thumbRel = `jobs/${job.id}/thumb.jpg`;

      const sourceAbsPath = await materializeInputAbs(store, srcRel);
      const narrationAbsPath = hasNarration ? await materializeInputAbs(store, narrationRel) : null;
      const assAbsPath = await materializeInputAbs(store, assRel);
      const partsRelDir = `jobs/${job.id}/parts`;

      const work = store.driver === "r2" ? await createScopedTempDir("alice-render-") : null;
      let rendered: Awaited<ReturnType<typeof renderServerVideo>>;
      let splitParts: RecapSplitPart[];
      try {
        const outVideoAbsPath = work
          ? path.join(work.dir, "output.mp4")
          : resolveSafeStoragePath(outRel);
        const partsDirAbsPath = work
          ? path.join(work.dir, "parts")
          : resolveSafeStoragePath(partsRelDir);
        const outThumbAbsPath = work
          ? path.join(work.dir, "thumb.jpg")
          : resolveSafeStoragePath(thumbRel);

        rendered = await renderServerVideo({
          userId: job.userId,
          sourceAbsPath,
          narrationAbsPath,
          assAbsPath,
          assSegments: subSegments,
          lang: job.lang,
          outVideoAbsPath,
          look,
          dims,
          durationSeconds: estimatedOutputDuration,
          sourceVideoSeconds: job.sourceSeconds ?? undefined,
          narrationSeconds: currentScript.narrationSeconds ?? undefined,
          recapClips,
          posterBgAbsPath,
          collageTopAbsPath,
          collageBottomAbsPath,
          sourceDuckVolume,
          aiMock,
          signal,
        });

        if (rendered.clipCutFallback) {
          await db.jobEvent.create({
            data: {
              jobId: job.id,
              stage: "render",
              status: "RUNNING",
              level: "warn",
              message: "PRO clip extraction failed — fell back to full timeline render",
            },
          });
        }

        splitParts = await splitVideoIntoParts({
          inputAbsPath: outVideoAbsPath,
          outDirAbsPath: partsDirAbsPath,
          relDir: partsRelDir,
          durationSeconds: rendered.seconds,
          segmentSeconds: resolveLookSplitSeconds(look),
          aiMock,
          signal,
        });

        const thumbSeekSec = recapClips?.[0]
          ? Number(((recapClips[0].start + recapClips[0].end) / 2).toFixed(2))
          : 0.5;

        await renderThumbnailJpeg({
          sourceAbsPath,
          outThumbAbsPath,
          seekSeconds: thumbSeekSec,
          coverBgAbsPath:
            look.layout === "fb_poster_bg" && look.fbPoster.bgMode === "ai_cover"
              ? posterBgAbsPath
              : null,
          aiMock,
          signal,
        });

        if (work) {
          await store.writeFileFromPath(outRel, outVideoAbsPath, { contentType: "video/mp4" });
          await uploadSplitPartsIfRemote(store, partsRelDir, partsDirAbsPath, splitParts);
          await store.writeFileFromPath(thumbRel, outThumbAbsPath, { contentType: "image/jpeg" });
        }
      } finally {
        await work?.cleanup();
      }

      const finalScript: JobScriptData = {
        ...currentScript,
        splitParts: splitParts.length > 0 ? splitParts : undefined,
      };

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
          script: finalScript,
          progress: 100,
          stage: "render",
        },
        opts?.deps,
        opts?.runToken,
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
    runToken?: string;
  },
): Promise<{ status: JobStatus }> {
  const runToken = opts?.runToken ?? randomUUID();
  const db = opts?.deps?.db ?? defaultPrisma;
  const activeJob = await db.job.findUnique({ where: { id: jobId } });
  const activeScript = (activeJob?.script as JobScriptData | null) ?? {};
  if (opts?.runToken && activeScript.activeRunToken !== runToken) {
    return { status: (activeJob?.status as JobStatus) ?? "RUNNING" };
  }
  const controller = registerJobAbort(jobId, runToken);
  if (controller.signal.aborted || activeControllers.get(jobId) !== controller) {
    return { status: (activeJob?.status as JobStatus) ?? "RUNNING" };
  }
  const executionEphemeralKeys = getEphemeralJobKeys(jobId);
  if (activeJob && !opts?.runToken && activeControllers.get(jobId) === controller) {
    await db.job.updateMany({
      where: { id: jobId, status: activeJob.status },
      data: { script: { ...activeScript, activeRunToken: runToken } as object },
    });
  }
  const pauseMonitor = setInterval(() => {
    if (controller.signal.aborted) return;
    void db.job.findUnique({ where: { id: jobId } }).then((latest: { status?: string } | null) => {
      if (latest?.status === "PAUSED") {
        controller.abort(new DOMException("Paused by user", "AbortError"));
      }
    }).catch(() => {});
  }, 1_000);
  pauseMonitor.unref?.();
  const retryDelay = opts?.retryDelayMs ?? 1500;
  let currentStage: PipelineStage | null = opts?.startStage ?? "probe";
  let lastStatus: JobStatus = "QUEUED";
  const isCurrentRun = async () => {
    if (activeControllers.get(jobId) !== controller) return false;
    const latest = await db.job.findUnique({ where: { id: jobId } });
    const latestScript = (latest?.script as JobScriptData | null) ?? {};
    return latestScript.activeRunToken === runToken;
  };

  try {
    while (currentStage) {
      if (!(await isCurrentRun())) return { status: "RUNNING" };
      if (controller.signal.aborted) {
        if (activeControllers.get(jobId) !== controller) return { status: "RUNNING" };
        await settleJobFailure(
          jobId,
          currentStage,
          new DOMException("Cancelled", "AbortError"),
          opts?.deps,
          runToken,
        );
        return { status: "CANCELLED" };
      }

      if (currentStage === "render") {
        const latest = await db.job.findUnique({ where: { id: jobId } });
        if (!latest) return { status: "FAILED" };
        const latestScript = (latest.script as JobScriptData | null) ?? {};
        const renderResumeAttempts = Math.max(0, latestScript.renderResumeAttempts ?? 0) +
          (latestScript.renderAttemptStarted ? 1 : 0);
        if (renderResumeAttempts > 2) {
          const message = "Server FFmpeg exceeded memory limit — switch to Browser WebCodecs or Fast Export";
          await settleJobFailure(
            jobId,
            "render",
            new ApiError("RENDER_OOM", message),
            opts?.deps,
            runToken,
          );
          return { status: "FAILED" };
        }
        await db.job.update({
          where: { id: jobId },
          data: {
            script: { ...latestScript, renderResumeAttempts, renderAttemptStarted: true } as object,
          },
        });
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
            runToken,
          });
          break;
        } catch (err) {
          if (attempt >= maxAttempts || isNonRetryableError(err)) {
            if (!(await isCurrentRun())) return { status: "RUNNING" };
            await settleJobFailure(jobId, currentStage, err, opts?.deps, runToken);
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
  } catch (err) {
    if (!(await isCurrentRun().catch(() => false))) return { status: "RUNNING" };
    try {
      await settleJobFailure(jobId, currentStage ?? "probe", err, opts?.deps, runToken);
    } catch (settleErr) {
      console.error(
        "[pipeline:unhandled-failure-settlement]",
        jobId,
        settleErr instanceof Error ? settleErr.message : settleErr,
      );
    }
    return { status: "FAILED" };
  } finally {
    clearInterval(pauseMonitor);
    clearJobAbort(jobId, controller);
    if (executionEphemeralKeys) clearEphemeralJobKeys(jobId, executionEphemeralKeys);
  }
}

export type RecoverStalledInlineJobOptions = {
  db?: typeof defaultPrisma;
  deps?: PipelineDeps;
  thresholdMs?: number;
  nowMs?: number;
  rawEnv?: Record<string, string | undefined>;
  triggerPipeline?: (
    jobId: string,
    opts: { startStage: PipelineStage; deps?: PipelineDeps },
  ) => Promise<unknown> | unknown;
  waitForTrigger?: boolean;
};

export type RecoverStalledInlineJobResult = {
  recovered: boolean;
  reason:
    | "recovered"
    | "not_inline_mode"
    | "already_running"
    | "not_found"
    | "not_recoverable"
    | "not_stalled"
    | "claim_conflict";
  stage?: PipelineStage;
};

/**
 * Self-healing inline-queue recovery:
 * When running without Redis (or with INLINE_QUEUE=true), detects jobs stuck in
 * QUEUED / RUNNING / active stage states with no heartbeat for >45s and atomically
 * claims + re-triggers `runJobPipeline(jobId)` exactly once across concurrent polls.
 */
export async function recoverStalledInlineJob(
  jobId: string,
  opts?: RecoverStalledInlineJobOptions,
): Promise<RecoverStalledInlineJobResult> {
  if (!isInlineQueueMode(opts?.rawEnv ?? process.env)) {
    return { recovered: false, reason: "not_inline_mode" };
  }

  if (isJobActiveInMemory(jobId)) {
    return { recovered: false, reason: "already_running" };
  }

  recoveryLocks.add(jobId);
  let handoffToBackground = false;

  try {
    const db = opts?.db ?? opts?.deps?.db ?? defaultPrisma;
    const nowMs = opts?.nowMs ?? Date.now();
    const thresholdMs = opts?.thresholdMs ?? STALLED_JOB_THRESHOLD_MS;

    const claim = await db.$transaction(async (tx) => {
      const fresh = await tx.job.findUnique({ where: { id: jobId } });
      if (!fresh) {
        return { ok: false as const, reason: "not_found" as const };
      }
      if (!RECOVERABLE_STALLED_STATUSES.has(fresh.status)) {
        return { ok: false as const, reason: "not_recoverable" as const };
      }

      const recentEvents =
        typeof tx.jobEvent?.findMany === "function"
          ? await tx.jobEvent.findMany({
              where: { jobId: fresh.id },
              orderBy: { at: "desc" },
              take: 1,
            })
          : [];
      const latestEventAt = recentEvents[0]?.at ?? null;
      const lastHeartbeatMs = resolveJobLastHeartbeatMs(
        fresh as {
          createdAt?: Date | string | null;
          startedAt?: Date | string | null;
          updatedAt?: Date | string | null;
          script?: unknown;
        },
        latestEventAt,
      );
      const ageMs = nowMs - lastHeartbeatMs;

      if (ageMs < thresholdMs) {
        return { ok: false as const, reason: "not_stalled" as const };
      }

      const resumeStage = resolveResumeStageFromJob(fresh.status, fresh.stage);
      const prevScript = (fresh.script as JobScriptData | null) ?? {};
      const nextCount = (prevScript.recoveryCount ?? 0) + 1;
      const heartbeatIso = new Date(nowMs).toISOString();
      const nextScript: JobScriptData = {
        ...prevScript,
        heartbeatAt: heartbeatIso,
        lastRecoveredAt: heartbeatIso,
        recoveryCount: nextCount,
      };

      const claimedStatus = fresh.status === "QUEUED" ? "RUNNING" : fresh.status;
      const claimed = await tx.job.updateMany({
        where: { id: fresh.id, status: fresh.status },
        data: {
          status: claimedStatus,
          stage: resumeStage,
          ...(fresh.startedAt ? {} : { startedAt: new Date(nowMs) }),
          script: nextScript as object,
        },
      });
      if (claimed.count === 0) {
        return { ok: false as const, reason: "claim_conflict" as const };
      }

      if (typeof tx.jobEvent?.create === "function") {
        await tx.jobEvent.create({
          data: {
            jobId: fresh.id,
            stage: resumeStage,
            status: claimedStatus,
            level: "warn",
            message: `Stalled inline job detected (>${Math.round(thresholdMs / 1000)}s inactive) — auto-resuming from stage ${resumeStage}`,
            meta: {
              stalledRecovery: true,
              staleMs: Math.max(0, Math.round(ageMs)),
              resumeStage,
              recoveryCount: nextCount,
            },
          },
        });
      }

      return { ok: true as const, stage: resumeStage };
    });

    if (!claim.ok) {
      return { recovered: false, reason: claim.reason };
    }

    const launch = async () => {
      try {
        if (opts?.triggerPipeline) {
          await opts.triggerPipeline(jobId, {
            startStage: claim.stage,
            deps: opts?.deps,
          });
        } else {
          await runJobPipeline(jobId, {
            startStage: claim.stage,
            deps: opts?.deps,
          });
        }
      } catch (err) {
        console.error(
          "[pipeline:recover]",
          jobId,
          err instanceof Error ? err.message : err,
        );
      } finally {
        recoveryLocks.delete(jobId);
      }
    };

    if (opts?.waitForTrigger) {
      await launch();
    } else {
      handoffToBackground = true;
      void launch();
    }

    return { recovered: true, reason: "recovered", stage: claim.stage };
  } finally {
    if (!handoffToBackground) {
      recoveryLocks.delete(jobId);
    }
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
    browserRerender?: boolean;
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

  const rawNextLook = lookSchema.parse(opts.look);
  const nextLook: Look =
    job.mode === "DUBBING"
      ? {
          ...rawNextLook,
          originalAudio: rawNextLook.dubbingVoices?.duckOriginalAudio === false ? "mute" : "duck",
        }
      : rawNextLook;
  const sourceDuckVolume =
    nextLook.originalAudio === "duck"
      ? job.mode === "DUBBING"
        ? "0.063"
        : DEFAULT_SOURCE_DUCK_VOLUME
      : undefined;
  const nextLang = opts.lang ?? job.lang;
  const nextVoiceId = opts.voiceId ?? job.voiceId;
  const currentScript = (job.script as JobScriptData | null) ?? {};
  const segments = currentScript.segments ?? [];
  const dims = resolveEffectiveRenderDimensions(nextLook);
  const nextPosterRel = nextLook.fbPoster?.bgImagePath?.trim() ?? "";
  const nextPosterBgAbsPath = await resolveOptionalPosterAbs(store, job.userId, nextPosterRel);
  const nextCollageTopAbsPath = await resolveOptionalPosterAbs(store, job.userId, nextLook.fbPoster.topImagePath?.trim() ?? "");
  const nextCollageBottomAbsPath = await resolveOptionalPosterAbs(store, job.userId, nextLook.fbPoster.bottomImagePath?.trim() ?? "");

  const srtRel = `jobs/${job.id}/subtitles.srt`;
  const assRel = `jobs/${job.id}/captions.ass`;
  const postKitRel = `jobs/${job.id}/postkit.txt`;

  let outputPath = job.outputPath;
  let outputBytes = job.outputBytes;
  let outputSeconds = job.outputSeconds;
  let outputSha256 = job.outputSha256;
  let thumbPath = job.thumbPath;
  let renderPath = job.renderPath;
  let engine = job.engine;
  let updatedScript: JobScriptData = currentScript;

  const hasSavedSource = Boolean(job.sourcePath && (await store.stat(job.sourcePath)));
  const hasSavedVideo = Boolean(hasSavedSource && job.sourceKind !== "AUDIO");
  const canBrowserRerender = Boolean(opts.browserRerender && currentScript.clientLocalVideo);

  if (job.mode === "AI" || job.mode === "PRO" || job.mode === "DUBBING") {
    const srcRel = job.sourcePath;
    if ((!srcRel || !hasSavedVideo) && !canBrowserRerender) {
      throw new ApiError(
        "RERENDER_UNAVAILABLE",
        "There is no saved source media to re-render this video.",
      );
    }

    const narrationRel = `jobs/${job.id}/narration.wav`;
    const prevLook = lookSchema.parse(job.look ?? DEFAULT_LOOK);
    const prevProsody = resolveVoiceProsody({
      voiceGenre: prevLook.voiceGenre,
      speechRate: prevLook.speechRate,
      movieTone: currentScript.movieContext?.suggestedTone,
      preserveExactRate: prevLook.durationFitMode === "speed_up",
      lang: job.lang,
      voiceId: job.voiceId,
    });
    const nextProsody = resolveVoiceProsody({
      voiceGenre: nextLook.voiceGenre,
      speechRate: nextLook.speechRate,
      movieTone: currentScript.movieContext?.suggestedTone,
      preserveExactRate: nextLook.durationFitMode === "speed_up",
      lang: nextLang,
      voiceId: nextVoiceId,
    });
    const dubbingVoicesChanged =
      job.mode === "DUBBING" &&
      JSON.stringify(prevLook.dubbingVoices) !== JSON.stringify(nextLook.dubbingVoices);
    const needTts =
      nextVoiceId !== job.voiceId ||
      nextLang !== job.lang ||
      dubbingVoicesChanged ||
      Math.abs(nextProsody.effectiveRate - prevProsody.effectiveRate) > 0.01 ||
      nextProsody.pitchHz !== prevProsody.pitchHz ||
      !(await store.stat(narrationRel));

    if (needTts) {
      const userVoiceProfiles = opts.deps?.userVoiceProfilesResolver
        ? await opts.deps.userVoiceProfilesResolver(job.userId)
        : await resolveUserVoiceProfilesFromDb(db, job.userId);
      const ttsOut = await synthesizeJobNarration({
        jobId: job.id,
        mode: job.mode,
        lang: nextLang,
        voiceId: nextVoiceId ?? null,
        look: nextLook,
        script: currentScript,
        userVoiceProfiles,
        ai,
        media: opts.deps?.media ?? defaultMediaTools,
        store,
        aiMock,
      });
      updatedScript = ttsOut.script;
    }
  } else if (job.mode === "MANUAL" && hasSavedSource && nextVoiceId && nextVoiceId !== "none") {
    const narrationRel = `jobs/${job.id}/narration.wav`;
    const prevLook = lookSchema.parse(job.look ?? DEFAULT_LOOK);
    const prevProsody = resolveVoiceProsody({
      voiceGenre: prevLook.voiceGenre,
      speechRate: prevLook.speechRate,
      movieTone: currentScript.movieContext?.suggestedTone,
      preserveExactRate: prevLook.durationFitMode === "speed_up",
      lang: job.lang,
      voiceId: job.voiceId,
    });
    const nextProsody = resolveVoiceProsody({
      voiceGenre: nextLook.voiceGenre,
      speechRate: nextLook.speechRate,
      movieTone: currentScript.movieContext?.suggestedTone,
      preserveExactRate: nextLook.durationFitMode === "speed_up",
      lang: nextLang,
      voiceId: nextVoiceId,
    });
    const needTts =
      nextVoiceId !== job.voiceId ||
      nextLang !== job.lang ||
      Math.abs(nextProsody.effectiveRate - prevProsody.effectiveRate) > 0.01 ||
      nextProsody.pitchHz !== prevProsody.pitchHz ||
      !(await store.stat(narrationRel));

    if (needTts) {
      const ttsOut = await synthesizeJobNarration({
        jobId: job.id,
        mode: job.mode,
        lang: nextLang,
        voiceId: nextVoiceId,
        look: nextLook,
        script: currentScript,
        ai,
        media: opts.deps?.media ?? defaultMediaTools,
        store,
        aiMock,
      });
      updatedScript = ttsOut.script;
    }
  }

  const finalSegments = await ensureSecondarySubtitles({
    segments: updatedScript.segments ?? segments,
    voiceLang: nextLang,
    subtitleLang: nextLook.subtitleLang,
    mode: job.mode,
    providerPreference: updatedScript.aiProvider,
    movieContext: updatedScript.movieContext,
    ai,
  });
  const subSegments = buildSubtitleSegmentsForLook(finalSegments, {
    voiceLang: nextLang,
    subtitleLang: nextLook.subtitleLang,
  });
  const srtSegments = subSegments.length > 0 ? subSegments : finalSegments;
  const recapClipsForAss =
    job.mode === "PRO" && updatedScript.recap?.keep?.length
      ? getOrderedRecapClips(updatedScript.recap, job.sourceSeconds ?? undefined)
      : null;
  const totalAssDuration =
    recapClipsForAss && recapClipsForAss.length > 0
      ? recapClipsForAss.reduce(
          (s, c) => s + (c.targetSeconds ?? Math.max(0.5, c.end - c.start)),
          0,
        )
      : updatedScript.narrationSeconds ?? job.sourceSeconds ?? 30;

  await store.writeFile(srtRel, segmentsToSrt(srtSegments, nextLang));
  await store.writeFile(assRel, segmentsToAss(subSegments, nextLook, nextLang, dims, totalAssDuration));
  await store.writeFile(
    postKitRel,
    generatePostKit({
      title: updatedScript.recap?.title ?? job.sourceName ?? "Video Recap",
      hook: updatedScript.recap?.hook,
      segments: finalSegments,
      lang: nextLang,
    }),
  );

  let nextStatus: "DONE" | "AWAITING_BROWSER_RENDER" = "DONE";

  if (hasSavedVideo) {
    const srcRel = job.sourcePath!;
    const narrationRel = `jobs/${job.id}/narration.wav`;
    const hasNarration = Boolean(await store.stat(narrationRel));
    const outRel = `jobs/${job.id}/output.mp4`;
    const thumbRel = `jobs/${job.id}/thumb.jpg`;
    const recapClips = recapClipsForAss;

    const sourceAbsPath = await materializeInputAbs(store, srcRel);
    const narrationAbsPath = hasNarration ? await materializeInputAbs(store, narrationRel) : null;
    const assAbsPath = await materializeInputAbs(store, assRel);
    const partsRelDir = `jobs/${job.id}/parts`;

    const work = store.driver === "r2" ? await createScopedTempDir("alice-rerender-") : null;
    let rendered: Awaited<ReturnType<typeof renderServerVideo>>;
    try {
      const outVideoAbsPath = work
        ? path.join(work.dir, "output.mp4")
        : resolveSafeStoragePath(outRel);
      const partsDirAbsPath = work
        ? path.join(work.dir, "parts")
        : resolveSafeStoragePath(partsRelDir);
      const outThumbAbsPath = work
        ? path.join(work.dir, "thumb.jpg")
        : resolveSafeStoragePath(thumbRel);

      rendered = await renderServerVideo({
        userId: job.userId,
        sourceAbsPath,
        narrationAbsPath,
        assAbsPath,
        assSegments: subSegments,
        lang: nextLang,
        outVideoAbsPath,
        look: nextLook,
        dims,
        durationSeconds: totalAssDuration,
        sourceVideoSeconds: job.sourceSeconds ?? undefined,
        narrationSeconds: updatedScript.narrationSeconds ?? undefined,
        recapClips,
        posterBgAbsPath: nextPosterBgAbsPath,
        collageTopAbsPath: nextCollageTopAbsPath,
        collageBottomAbsPath: nextCollageBottomAbsPath,
        sourceDuckVolume,
        aiMock,
      });

      const splitParts = await splitVideoIntoParts({
        inputAbsPath: outVideoAbsPath,
        outDirAbsPath: partsDirAbsPath,
        relDir: partsRelDir,
        durationSeconds: rendered.seconds,
        segmentSeconds: resolveLookSplitSeconds(nextLook),
        aiMock,
      });
      updatedScript = {
        ...updatedScript,
        splitParts: splitParts.length > 0 ? splitParts : undefined,
      };

      const thumbSeekSec = recapClips?.[0]
        ? Number(((recapClips[0].start + recapClips[0].end) / 2).toFixed(2))
        : 0.5;

      await renderThumbnailJpeg({
        sourceAbsPath,
        outThumbAbsPath,
        seekSeconds: thumbSeekSec,
        coverBgAbsPath:
          nextLook.layout === "fb_poster_bg" && nextLook.fbPoster.bgMode === "ai_cover"
            ? nextPosterBgAbsPath
            : null,
        aiMock,
      });

      if (work) {
        await store.writeFileFromPath(outRel, outVideoAbsPath, { contentType: "video/mp4" });
        await uploadSplitPartsIfRemote(store, partsRelDir, partsDirAbsPath, splitParts);
        await store.writeFileFromPath(thumbRel, outThumbAbsPath, { contentType: "image/jpeg" });
      }
    } finally {
      await work?.cleanup();
    }

    outputPath = outRel;
    outputBytes = BigInt(rendered.bytes);
    outputSeconds = rendered.seconds;
    outputSha256 = rendered.sha256;
    thumbPath = thumbRel;
    renderPath = "server";
    engine = "ffmpeg-server";
  } else if (canBrowserRerender) {
    nextStatus = "AWAITING_BROWSER_RENDER";
    renderPath = null;
    engine = null;
  }

  const updated = await db.$transaction(async (tx) => {
    const row = await tx.job.update({
      where: { id: job.id },
      data: {
        status: nextStatus,
        stage: "render",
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
        status: nextStatus,
        level: "info",
        message:
          nextStatus === "AWAITING_BROWSER_RENDER"
            ? `Updated Look (${nextLook.ratio}, ${nextLook.quality}, ${nextLook.fontId}) — awaiting browser re-render`
            : `Re-rendered Look (${nextLook.ratio}, ${nextLook.quality}, ${nextLook.fontId})`,
        meta: { rerender: true, ratio: nextLook.ratio, quality: nextLook.quality },
      },
    });

    return row;
  });

  return updated;
}
