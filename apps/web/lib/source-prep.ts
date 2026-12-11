import path from "node:path";
import {
  createAiRegistry,
  ensureProRecapLocalized,
  inferHeuristicMovieContext,
  type Segment,
} from "@alice/ai";
import {
  normalizeAiEnginePreference,
  type AiEnginePreference,
} from "@alice/core/ai-gateway";
import { isUnlimitedAdmin } from "@alice/core/credit";
import { ApiError } from "@alice/core/errors";
import {
  dubbingCuesToSegments,
  estimateSpeechDurationSeconds,
  remapSegmentsToRecapTimeline,
  sanitizeMovieTitle,
  segmentsToSrt,
  type DubbingCue,
  type MovieContext,
} from "@alice/core/pipeline";
import { prisma } from "@alice/db";
import { defaultMediaTools, type JobScriptData } from "@alice/pipeline";
import { isPrismaConnectivityError } from "@/lib/auth";
import { env, isLocalSoloModeEnabled } from "@/lib/env";
import { getDecryptedUserKeys, type UserApiKeys } from "@/lib/keys";
import { getLinkSourceMediaAbsPath, readLinkSource, sourceAudioRelPath } from "@/lib/link-sources";
import { computePipelineEta } from "@/lib/pipeline-progress";
import {
  createScopedTempDir,
  ensureLocalInputFile,
  resolveSafeStoragePath,
  storage,
} from "@/lib/storage";

function isCloudflareWorkerRuntime(): boolean {
  return (
    typeof (globalThis as typeof globalThis & { WebSocketPair?: unknown }).WebSocketPair !== "undefined" ||
    (typeof navigator !== "undefined" && navigator.userAgent === "Cloudflare-Workers") ||
    process.env.CF_PAGES === "1" ||
    process.env.CLOUDFLARE === "1"
  );
}

export type SourcePrepMode = "MANUAL" | "SUBTITLE" | "AI" | "PRO" | "DUBBING";
export type SourcePrepStatus = "IDLE" | "RUNNING" | "READY" | "FAILED";
export type SourcePrepStage = "probe" | "extract" | "transcribe" | "translate" | "recap-script";

export type SourcePrepManifest = {
  sourceId: string;
  userId: string;
  mode: SourcePrepMode;
  lang: "my" | "en";
  aiProvider?: AiEnginePreference;
  status: SourcePrepStatus;
  stage: SourcePrepStage;
  completedStages: SourcePrepStage[];
  durationSeconds: number | null;
  estimatedNarrationSeconds?: number | null;
  sourceLanguage: string | null;
  movieTitle?: string | null;
  movieContext?: MovieContext | null;
  lineCount: number;
  clipCount?: number;
  dubbingCues?: DubbingCue[] | null;
  sampleCaption: string | null;
  hasSrt: boolean;
  progressPct?: number;
  elapsedSeconds?: number;
  etaSeconds?: number | null;
  startedAt?: string;
  providerNote?: string | null;
  script?: JobScriptData;
  errorCode: string | null;
  errorMessage: string | null;
  updatedAt: string;
};

function computePrepProgressPct(
  status: SourcePrepStatus,
  stage: SourcePrepStage,
  completedStages: string[] = [],
): number {
  if (status === "READY") return 100;
  if (status === "IDLE") return 0;
  const byStage: Record<SourcePrepStage, number> = {
    probe: 15,
    extract: 30,
    transcribe: 58,
    translate: 78,
    "recap-script": 90,
  };
  let pct = byStage[stage] ?? 15;
  if (completedStages.length > 0) {
    pct = Math.max(pct, Math.min(92, completedStages.length * 22));
  }
  return status === "FAILED" ? Math.min(95, pct) : Math.max(5, Math.min(96, pct));
}

type CachedSttData = {
  language: string;
  segments: Segment[];
  provider: string;
};

const activePrepControllers = new Map<string, AbortController>();
const activePrepKeys = new Map<string, string>();
const inflightStartByTarget = new Map<string, Promise<SourcePrepManifest>>();
const lastPrepSwitchBySource = new Map<string, { at: number; targetKey: string }>();
const userQuotaLockTail = new Map<string, Promise<unknown>>();

function withUserQuotaLock<T>(userId: string, fn: () => Promise<T>): Promise<T> {
  const prev = userQuotaLockTail.get(userId) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  const tracked = next.catch(() => {});
  userQuotaLockTail.set(userId, tracked);
  void tracked.finally(() => {
    if (userQuotaLockTail.get(userId) === tracked) {
      userQuotaLockTail.delete(userId);
    }
  });
  return next;
}

function utcDayKey(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/** Test helper to clear in-process source-prep coalescing & cooldown state. */
export function __resetSourcePrepGuardsForTests(): void {
  for (const controller of activePrepControllers.values()) {
    controller.abort();
  }
  activePrepControllers.clear();
  activePrepKeys.clear();
  inflightStartByTarget.clear();
  lastPrepSwitchBySource.clear();
  userQuotaLockTail.clear();
}

function prepPaths(
  userId: string,
  sourceId: string,
  mode?: SourcePrepMode,
  lang?: "my" | "en",
  aiProvider?: AiEnginePreference,
) {
  const baseDir = path.posix.join("sources", userId);
  const manifestRel = path.posix.join(baseDir, `${sourceId}.prep.json`);
  const wavRel = path.posix.join(baseDir, `${sourceId}.wav`);
  const sttRel = path.posix.join(baseDir, `${sourceId}.stt.json`);
  const providerSuffix =
    aiProvider && aiProvider !== "auto" ? `.${aiProvider}` : "";
  const modeLangRel =
    mode && lang
      ? path.posix.join(baseDir, `${sourceId}.prep.${mode}.${lang}${providerSuffix}.json`)
      : null;
  const srtRel =
    mode && lang ? path.posix.join(baseDir, `${sourceId}.${mode}.${lang}.srt`) : null;

  return {
    manifestRel,
    wavRel,
    sttRel,
    modeLangRel,
    srtRel,
  };
}

async function writeJsonAtomic(relPath: string, data: unknown): Promise<void> {
  await storage.writeFile(relPath, JSON.stringify(data), {
    contentType: "application/json; charset=utf-8",
  });
}

async function readJsonSafe<T>(relPath: string | null): Promise<T | null> {
  if (!relPath) return null;
  const raw = await storage
    .readFile(relPath)
    .then((b) => b.toString("utf8"))
    .catch(() => null);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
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

function pickSampleCaption(script: JobScriptData | undefined, lang = "my"): {
  lineCount: number;
  sampleCaption: string | null;
  estimatedNarrationSeconds: number | null;
} {
  const segs = script?.segments ?? [];
  const lines = segs
    .map((s) => (s.translated ?? s.text ?? "").trim())
    .filter(Boolean);
  const beats = (script?.recap?.keep ?? [])
    .map((k) => (k.narration ?? "").trim())
    .filter(Boolean);
  const combinedText = (beats.length > 0 ? beats : lines).join(" ");
  const estimatedNarrationSeconds = combinedText
    ? estimateSpeechDurationSeconds(combinedText, lang, 1)
    : null;

  if (lines.length > 0) {
    return { lineCount: lines.length, sampleCaption: lines[0] ?? null, estimatedNarrationSeconds };
  }
  if (beats.length > 0) {
    return { lineCount: beats.length, sampleCaption: beats[0] ?? null, estimatedNarrationSeconds };
  }
  return { lineCount: 0, sampleCaption: null, estimatedNarrationSeconds: null };
}

export async function readSourcePrep(
  userId: string,
  sourceId: string,
): Promise<SourcePrepManifest | null> {
  await readLinkSource(userId, sourceId);
  const { manifestRel } = prepPaths(userId, sourceId);
  const manifest = await readJsonSafe<SourcePrepManifest>(manifestRel);
  if (
    manifest?.status === "RUNNING" &&
    !activePrepControllers.has(sourceId) &&
    Date.now() - Date.parse(manifest.updatedAt) > 90_000
  ) {
    const failed: SourcePrepManifest = {
      ...manifest,
      status: "FAILED",
      errorCode: "WORKER_INTERRUPTED",
      errorMessage: "Preparation interrupted by server restart. Retry preparation.",
      updatedAt: new Date().toISOString(),
    };
    await writeJsonAtomic(manifestRel, failed);
    return failed;
  }
  return manifest;
}

export async function readSourcePrepSrt(
  userId: string,
  sourceId: string,
): Promise<{ srtText: string; fileName: string } | null> {
  const src = await readLinkSource(userId, sourceId);
  const manifest = await readSourcePrep(userId, sourceId);
  if (!manifest?.hasSrt) return null;
  const { srtRel } = prepPaths(userId, sourceId, manifest.mode, manifest.lang);
  if (!srtRel) return null;
  const srtText = await storage
    .readFile(srtRel)
    .then((b) => b.toString("utf8"))
    .catch(() => null);
  if (!srtText) return null;
  const baseName = (src.title ?? "subtitles").replace(/\.[^./\\]+$/, "");
  return {
    srtText,
    fileName: `${baseName}.${manifest.lang}.srt`,
  };
}

export function toPublicPrep(m: SourcePrepManifest | null) {
  if (!m) return null;
  const clipCount =
    typeof m.clipCount === "number"
      ? m.clipCount
      : Array.isArray(m.script?.recap?.keep)
        ? m.script.recap.keep.length
        : 0;
  const dubbingCues = m.dubbingCues ?? m.script?.dubbingCues ?? null;
  const progressPct =
    typeof m.progressPct === "number" && Number.isFinite(m.progressPct)
      ? Math.max(0, Math.min(100, Math.round(m.progressPct)))
      : computePrepProgressPct(m.status, m.stage, m.completedStages);
  const startIso = m.startedAt ?? m.updatedAt;
  const startMs = Date.parse(startIso);
  const elapsedSeconds =
    m.status === "RUNNING" && !Number.isNaN(startMs)
      ? Math.max(0, Math.round((Date.now() - startMs) / 1000))
      : typeof m.elapsedSeconds === "number" && Number.isFinite(m.elapsedSeconds)
        ? Math.max(0, Math.round(m.elapsedSeconds))
        : 0;
  const etaInfo = computePipelineEta({
    progressPct,
    elapsedSec: elapsedSeconds,
    sourceSeconds: m.durationSeconds,
    status: m.status === "READY" ? "DONE" : m.status === "FAILED" ? "FAILED" : "RUNNING",
  });
  return {
    sourceId: m.sourceId,
    mode: m.mode,
    lang: m.lang,
    aiProvider: m.aiProvider ?? "auto",
    status: m.status,
    stage: m.stage,
    completedStages: m.completedStages,
    durationSeconds: m.durationSeconds,
    estimatedNarrationSeconds: m.estimatedNarrationSeconds ?? null,
    sourceLanguage: m.sourceLanguage,
    movieTitle: m.movieTitle ?? m.script?.movieTitle ?? null,
    movieContext: m.movieContext ?? m.script?.movieContext ?? null,
    lineCount: m.lineCount,
    clipCount,
    dubbingCues,
    sampleCaption: m.sampleCaption,
    hasSrt: m.hasSrt,
    progressPct,
    elapsedSeconds,
    etaSeconds: etaInfo.remainingSeconds,
    startedAt: startIso,
    providerNote: m.providerNote ?? null,
    errorCode: m.errorCode,
    errorMessage: m.errorMessage,
    updatedAt: m.updatedAt,
  };
}

export async function startSourcePrep(opts: {
  userId: string;
  sourceId: string;
  mode: SourcePrepMode;
  lang: "my" | "en";
  aiProvider?: AiEnginePreference;
  narrativePov?: import("@alice/core/studio").NarrativePov;
  movieTitle?: string;
  forceRetry?: boolean;
  ephemeralKeys?: UserApiKeys;
}): Promise<SourcePrepManifest> {
  const aiProvider = normalizeAiEnginePreference(opts.aiProvider);
  const dedupeKey = `${opts.userId}:${opts.sourceId}:${opts.mode}:${opts.lang}:${aiProvider}`;
  if (!opts.forceRetry) {
    const existingStart = inflightStartByTarget.get(dedupeKey);
    if (existingStart) {
      return existingStart;
    }
  }

  const startPromise = startSourcePrepInner({ ...opts, aiProvider });
  if (!opts.forceRetry) {
    inflightStartByTarget.set(dedupeKey, startPromise);
  }
  try {
    return await startPromise;
  } finally {
    if (inflightStartByTarget.get(dedupeKey) === startPromise) {
      inflightStartByTarget.delete(dedupeKey);
    }
  }
}

async function startSourcePrepInner(opts: {
  userId: string;
  sourceId: string;
  mode: SourcePrepMode;
  lang: "my" | "en";
  aiProvider: AiEnginePreference;
  narrativePov?: import("@alice/core/studio").NarrativePov;
  movieTitle?: string;
  forceRetry?: boolean;
  ephemeralKeys?: UserApiKeys;
}): Promise<SourcePrepManifest> {
  const source = await readLinkSource(opts.userId, opts.sourceId);
  if (source.status !== "READY") {
    throw new ApiError("JOB_NOT_READY", "Source media is still preparing.");
  }

  const paths = prepPaths(opts.userId, opts.sourceId, opts.mode, opts.lang, opts.aiProvider);
  const targetKey = `${opts.sourceId}:${opts.mode}:${opts.lang}:${opts.aiProvider}`;
  const cleanTitle = sanitizeMovieTitle(opts.movieTitle || source.title || "") || undefined;

  // If this exact mode+lang+engine prep is already running, return current manifest without charging quota
  const currentRunning = activePrepKeys.get(opts.sourceId);
  if (currentRunning === targetKey && !opts.forceRetry) {
    const cur = await readJsonSafe<SourcePrepManifest>(paths.manifestRel);
    if (cur && cur.status === "RUNNING") return cur;
  }

  // Return immediately if exact mode+lang+engine checkpoint already succeeded (0 AI cost)
  if (!opts.forceRetry && paths.modeLangRel) {
    const cached = await readJsonSafe<SourcePrepManifest>(paths.modeLangRel);
    if (cached && cached.status === "READY") {
      await writeJsonAtomic(paths.manifestRel, cached);
      return cached;
    }
  }

  const cfg = env();
  const dbKeys = opts.mode === "MANUAL" ? await getDecryptedUserKeys(opts.userId) : undefined;
  const userKeys =
    opts.mode === "MANUAL"
      ? { ...(dbKeys ?? {}), ...(opts.ephemeralKeys ?? {}) }
      : undefined;
  const hasByokKeys = Boolean(
    userKeys?.groq ||
      userKeys?.assemblyai ||
      userKeys?.gemini ||
      userKeys?.openrouter ||
      userKeys?.openai ||
      userKeys?.openaiBaseUrl,
  );
  const isByokManual = opts.mode === "MANUAL" && hasByokKeys;
  const sourceCooldownKey = `${opts.userId}:${opts.sourceId}`;

  // Enforce per-source rapid toggle cooldown & per-user daily platform AI quota
  await withUserQuotaLock(opts.userId, async () => {
    const nowMs = Date.now();
    const cooldownMs = cfg.SOURCE_PREP_COOLDOWN_MS;
    const prevSwitch = lastPrepSwitchBySource.get(sourceCooldownKey);

    if (
      !isByokManual &&
      cooldownMs > 0 &&
      prevSwitch &&
      nowMs - prevSwitch.at < cooldownMs &&
      (prevSwitch.targetKey !== targetKey || opts.forceRetry)
    ) {
      const retryAfterSeconds = Math.max(1, Math.ceil((cooldownMs - (nowMs - prevSwitch.at)) / 1000));
      throw new ApiError(
        "RATE_LIMITED",
        "Please wait a moment before switching preparation mode or language again.",
        { retryAfterSeconds, cooldownMs },
      );
    }

    const day = utcDayKey(new Date(nowMs));
    const quotaKey = `prep_quota:${opts.userId}:${day}`;
    try {
      const existingQuota = await prisma.setting.findUnique({ where: { key: quotaKey } });
      const rawVal = (existingQuota?.value ?? {}) as {
        count?: number;
        byokCount?: number;
      };
      const currentCount = Number(rawVal.count ?? 0) || 0;
      const currentByokCount = Number(rawVal.byokCount ?? 0) || 0;

      if (isByokManual) {
        // BYOK MANUAL uses user-supplied API keys — exempt from platform cap and tracked separately
        await prisma.setting.upsert({
          where: { key: quotaKey },
          create: {
            key: quotaKey,
            value: {
              count: currentCount,
              byokCount: currentByokCount + 1,
              updatedAt: new Date(nowMs).toISOString(),
            },
          },
          update: {
            value: {
              count: currentCount,
              byokCount: currentByokCount + 1,
              updatedAt: new Date(nowMs).toISOString(),
            },
          },
        });
        return;
      }

      const dailyLimit = cfg.SOURCE_PREP_DAILY_LIMIT;
      if (currentCount >= dailyLimit) {
        throw new ApiError(
          "PREP_QUOTA_EXCEEDED",
          `Daily preparation limit (${dailyLimit}/day) reached. Submit a job or try again tomorrow.`,
          { limit: dailyLimit, used: currentCount },
        );
      }

      await prisma.setting.upsert({
        where: { key: quotaKey },
        create: {
          key: quotaKey,
          value: {
            count: currentCount + 1,
            byokCount: currentByokCount,
            updatedAt: new Date(nowMs).toISOString(),
          },
        },
        update: {
          value: {
            count: currentCount + 1,
            byokCount: currentByokCount,
            updatedAt: new Date(nowMs).toISOString(),
          },
        },
      });
    } catch (err) {
      if (
        !(
          (isLocalSoloModeEnabled() || process.env.NODE_ENV !== "production") &&
          isPrismaConnectivityError(err)
        )
      ) {
        throw err;
      }
    }
    lastPrepSwitchBySource.set(sourceCooldownKey, { at: nowMs, targetKey });
  });

  // Abort any superseded prep on the same sourceId
  activePrepControllers.get(opts.sourceId)?.abort();
  const controller = new AbortController();
  activePrepControllers.set(opts.sourceId, controller);
  activePrepKeys.set(opts.sourceId, targetKey);

  const startedIso = new Date().toISOString();
  const initial: SourcePrepManifest = {
    sourceId: opts.sourceId,
    userId: opts.userId,
    mode: opts.mode,
    lang: opts.lang,
    aiProvider: opts.aiProvider,
    status: "RUNNING",
    stage: "extract",
    completedStages: [],
    durationSeconds: source.durationSeconds,
    sourceLanguage: null,
    lineCount: 0,
    sampleCaption: null,
    hasSrt: false,
    progressPct: 18,
    elapsedSeconds: 0,
    etaSeconds: null,
    startedAt: startedIso,
    providerNote: null,
    errorCode: null,
    errorMessage: null,
    updatedAt: startedIso,
  };
  await writeJsonAtomic(paths.manifestRel, initial);

  const runAsync = async () => {
    const aiMock = cfg.AI_MOCK;
    const signal = controller.signal;
    const { mediaRel } = getLinkSourceMediaAbsPath(opts.userId, opts.sourceId);

    const state: SourcePrepManifest = { ...initial };
    const saveProgress = async (patch: Partial<SourcePrepManifest>) => {
      Object.assign(state, patch, { updatedAt: new Date().toISOString() });
      state.progressPct = computePrepProgressPct(state.status, state.stage, state.completedStages);
      const startMs = Date.parse(state.startedAt ?? startedIso);
      state.elapsedSeconds = Number.isNaN(startMs)
        ? 0
        : Math.max(0, Math.round((Date.now() - startMs) / 1000));
      state.etaSeconds = computePipelineEta({
        progressPct: state.progressPct,
        elapsedSec: state.elapsedSeconds,
        sourceSeconds: state.durationSeconds,
        status: state.status === "READY" ? "DONE" : state.status === "FAILED" ? "FAILED" : "RUNNING",
      }).remainingSeconds;
      await writeJsonAtomic(paths.manifestRel, state);
    };

    const ai = createAiRegistry({
      aiMock,
      onProviderEvent: (ev) => {
        if (ev.status === "failover" || ev.status === "failed") {
          void saveProgress({ providerNote: ev.message }).catch(() => {});
        } else if (ev.status === "success" && state.providerNote) {
          void saveProgress({ providerNote: ev.message }).catch(() => {});
        }
      },
    });

    let materializedMediaAbs: string | null = null;
    try {
      if (signal.aborted) return;

      // 1. Probe + Extract 16 kHz audio (reused across all modes/langs)
      const wavStat = await storage.stat(paths.wavRel).catch(() => null);
      if (!wavStat || wavStat.size <= 0) {
        const sidecarRel = source.sourceKind === "VIDEO"
          ? sourceAudioRelPath(opts.userId, opts.sourceId)
          : null;
        const sidecarStat = sidecarRel ? await storage.stat(sidecarRel).catch(() => null) : null;

        if (sidecarStat && sidecarStat.size > 0) {
          // Browser-extracted mono WAV avoids server-side FFmpeg on Cloudflare Workers.
          await storage.copy(sidecarRel!, paths.wavRel);
          state.durationSeconds = source.durationSeconds ?? state.durationSeconds ?? 60;
          state.completedStages = ["probe", "extract"];
          await saveProgress({ stage: "extract" });
        } else if (source.sourceKind === "AUDIO") {
          // Native audio containers can be sent to supported STT providers without transcoding.
          await storage.copy(mediaRel, paths.wavRel);
          state.durationSeconds = source.durationSeconds ?? state.durationSeconds ?? 60;
          state.completedStages = ["probe", "extract"];
          await saveProgress({ stage: "extract" });
        } else {
          materializedMediaAbs = await ensureLocalInputFile(mediaRel);
          if (typeof source.durationSeconds === "number" && Number.isFinite(source.durationSeconds) && source.durationSeconds > 0) {
            // A completed upload/download already has a trusted duration; reuse it rather
            // than synchronously probing a potentially very large source again.
            state.durationSeconds = source.durationSeconds;
            state.completedStages = ["probe"];
            await saveProgress({ stage: "extract" });
          } else {
            const probeRes = await defaultMediaTools.probe({
              absPath: materializedMediaAbs,
              sourceKind: "VIDEO",
              durationHintSec: source.durationSeconds,
              maxLenMin: 240,
              aiMock,
              signal,
            });
            state.durationSeconds = probeRes.durationSeconds;
            state.completedStages = ["probe"];
            await saveProgress({ stage: "extract" });
          }

          const work = storage.driver === "r2" ? await createScopedTempDir("alice-prep-wav-") : null;
          try {
            const outAudioAbs = work
              ? path.join(work.dir, `${opts.sourceId}.wav`)
              : resolveSafeStoragePath(paths.wavRel);
            await defaultMediaTools.extractAudio({
              sourceAbsPath: materializedMediaAbs,
              outAudioAbsPath: outAudioAbs,
              sourceKind: "VIDEO",
              aiMock,
              signal,
            });
            if (work) {
              await storage.writeFileFromPath(paths.wavRel, outAudioAbs, {
                contentType: "audio/wav",
              });
            }
          } finally {
            await work?.cleanup();
          }
        }
      }
      state.completedStages = ["probe", "extract"];
      await saveProgress({ stage: "transcribe" });
      if (signal.aborted) return;

      // 2. Check user eligibility / keys before running STT + LLM
      let offlineSoloEligible = false;
      let user: { banned: boolean; planId: string; credits: number; role: string } | null = null;
      let plan: { id: string } | null = null;
      try {
        user = await prisma.user.findUnique({ where: { id: opts.userId } });
        plan = user ? await prisma.plan.findUnique({ where: { id: user.planId } }) : null;
      } catch (err) {
        if (
          (isLocalSoloModeEnabled() || process.env.NODE_ENV !== "production") &&
          isPrismaConnectivityError(err)
        ) {
          offlineSoloEligible = true;
        } else {
          throw err;
        }
      }

      if (!offlineSoloEligible && isLocalSoloModeEnabled() && (!user || opts.userId === "local_solo_user")) {
        offlineSoloEligible = true;
      }

      if (!offlineSoloEligible) {
        if (!user || user.banned) {
          await saveProgress({ status: "READY", stage: "extract" });
          return;
        }

        const admin = isUnlimitedAdmin(user as never);

        if (opts.mode === "MANUAL") {
          const hasSttKey = Boolean(userKeys?.groq || userKeys?.assemblyai || userKeys?.gemini);
          if (!aiMock && !hasSttKey) {
            await saveProgress({ status: "READY", stage: "extract" });
            return;
          }
        } else {
          const manualOnly = plan ? plan.id === "free" : false;
          const canPaid = admin || (!manualOnly && user.credits > 0);
          if (!canPaid) {
            await saveProgress({ status: "READY", stage: "extract" });
            return;
          }
        }
      }

      // 3. Transcribe (reused from .stt.json across mode/lang changes!)
      let stt = await readJsonSafe<CachedSttData>(paths.sttRel);
      if (!stt || !Array.isArray(stt.segments) || stt.segments.length === 0) {
        const audioBuf = await storage.readFile(paths.wavRel);
        const sttRes = await ai.transcribe(
          {
            audio: audioBuf,
            durationHintSec: state.durationSeconds ?? 60,
          },
          { mode: opts.mode, userKeys, providerPreference: opts.aiProvider, signal },
        );
        stt = {
          language: sttRes.language,
          segments: sttRes.segments,
          provider: sttRes.provider,
        };
        await writeJsonAtomic(paths.sttRel, stt);
      }

      if (signal.aborted) return;
      state.sourceLanguage = stt.language;
      state.completedStages = ["probe", "extract", "transcribe"];

      let script: JobScriptData = {
        sourceLanguage: stt.language,
        aiProvider: opts.aiProvider,
        ...(cleanTitle ? { movieTitle: cleanTitle } : {}),
        segments: stt.segments,
      };

      // Write source-language SRT checkpoint immediately
      if (paths.srtRel) {
        const rawSrt = segmentsToSrt(stt.segments, stt.language);
        await storage.writeFile(paths.srtRel, rawSrt, {
          contentType: "application/x-subrip; charset=utf-8",
        });
        state.hasSrt = true;
      }

      // For MANUAL mode without user LLM key, stop cleanly after transcribe with downloadable .srt
      if (opts.mode === "MANUAL") {
        const hasLlmKey = Boolean(
          userKeys?.gemini ||
            userKeys?.groq ||
            userKeys?.openrouter ||
            userKeys?.openai ||
            userKeys?.openaiBaseUrl,
        );
        if (!aiMock && !hasLlmKey) {
          const preview = pickSampleCaption(script, opts.lang);
          state.script = script;
          await saveProgress({
            status: "READY",
            stage: "transcribe",
            movieTitle: cleanTitle ?? null,
            lineCount: preview.lineCount,
            sampleCaption: preview.sampleCaption,
            estimatedNarrationSeconds: preview.estimatedNarrationSeconds,
          });
          if (paths.modeLangRel) await writeJsonAtomic(paths.modeLangRel, state);
          return;
        }
      }

      // Lookup/infer movie context once when a meaningful title is available
      let resolvedMovieContext: MovieContext | null = null;
      if (cleanTitle) {
        resolvedMovieContext =
          opts.mode === "MANUAL"
            ? inferHeuristicMovieContext(cleanTitle, "heuristic")
            : await ai
                .lookupMovieContext(
                  { title: cleanTitle },
                  { providerPreference: opts.aiProvider, signal },
                )
                .catch(() => inferHeuristicMovieContext(cleanTitle, "heuristic"));
      }
      if (resolvedMovieContext) {
        script = { ...script, movieContext: resolvedMovieContext };
        state.movieContext = resolvedMovieContext;
      }
      if (cleanTitle) {
        state.movieTitle = cleanTitle;
      }

      // 4. Translate (PRO direct story recap and DUBBING single-pass diarization+translation skip separate translate)
      const proCanDirect = opts.mode === "PRO" && (aiMock || hasProDirectLlmKey());
      const skipGenericTranslate = proCanDirect || opts.mode === "DUBBING";

      if (!skipGenericTranslate) {
        await saveProgress({ stage: "translate" });
        const trRes = await ai.translate(
          {
            segments: stt.segments,
            from: stt.language || "en",
            to: opts.lang,
            style: opts.mode === "SUBTITLE" ? "literal" : "recap",
            movieContext: resolvedMovieContext ?? undefined,
            narrativePov: opts.narrativePov,
          },
          { mode: opts.mode, userKeys, providerPreference: opts.aiProvider, signal },
        );
        if (signal.aborted) return;
        script = {
          ...script,
          sourceLanguage: stt.language,
          segments: trRes.segments,
        };
        state.completedStages = ["probe", "extract", "transcribe", "translate"];

        if (paths.srtRel) {
          const trSrt = segmentsToSrt(trRes.segments, opts.lang);
          await storage.writeFile(paths.srtRel, trSrt, {
            contentType: "application/x-subrip; charset=utf-8",
          });
          state.hasSrt = true;
        }
      }

      // 5. Dubbing diarization & dialogue translation (DUBBING mode)
      if (opts.mode === "DUBBING") {
        await saveProgress({ stage: "recap-script" });
        const dubbingCues = await ai.generateDubbingScript(
          {
            segments: stt.segments,
            targetLang: opts.lang,
            movieContext: resolvedMovieContext ?? undefined,
            narrativePov: opts.narrativePov,
          },
          { providerPreference: opts.aiProvider, signal },
        );
        if (signal.aborted) return;

        const dubbedSegs = dubbingCuesToSegments(dubbingCues);
        script = {
          sourceLanguage: stt.language,
          aiProvider: opts.aiProvider,
          ...(cleanTitle ? { movieTitle: cleanTitle } : {}),
          ...(resolvedMovieContext ? { movieContext: resolvedMovieContext } : {}),
          sourceSegments: stt.segments,
          dubbingCues,
          segments: dubbedSegs,
        };
        state.dubbingCues = dubbingCues;

        if (paths.srtRel) {
          const dubSrt = segmentsToSrt(dubbedSegs, opts.lang);
          await storage.writeFile(paths.srtRel, dubSrt, {
            contentType: "application/x-subrip; charset=utf-8",
          });
          state.hasSrt = true;
        }
        state.completedStages = ["probe", "extract", "transcribe", "recap-script"];
      }

      // 6. Recap script planning for AI / PRO
      if (opts.mode === "AI" || opts.mode === "PRO") {
        await saveProgress({ stage: "recap-script" });
        const isPro = opts.mode === "PRO";
        const sourceSegments = script.segments ?? stt.segments;
        const durationSec = state.durationSeconds ?? 60;

        let keyframes: Awaited<ReturnType<NonNullable<typeof defaultMediaTools.extractKeyframes>>> =
          [];
        if (
          isPro &&
          source.sourceKind !== "AUDIO" &&
          defaultMediaTools.extractKeyframes &&
          !isCloudflareWorkerRuntime()
        ) {
          const kfMediaAbs = materializedMediaAbs ?? (await ensureLocalInputFile(mediaRel));
          keyframes = await defaultMediaTools
            .extractKeyframes({
              sourceAbsPath: kfMediaAbs,
              durationSeconds: durationSec,
              maxFrames: 14,
              aiMock,
              signal,
            })
            .catch(() => []);
        }

        const rawPlan = await ai.planRecap(
          {
            segments: sourceSegments,
            durationSeconds: durationSec,
            mode: isPro ? "PRO" : "AI",
            lang: opts.lang,
            keyframes,
            titleHint: cleanTitle ?? source.title ?? undefined,
            movieContext: resolvedMovieContext ?? undefined,
            narrativePov: opts.narrativePov,
          },
          { providerPreference: opts.aiProvider, signal },
        );
        if (signal.aborted) return;

        const planRes = isPro
          ? await ensureProRecapLocalized({
              plan: rawPlan,
              sourceSegments,
              sourceLanguage: stt.language || "en",
              targetLang: opts.lang,
              titleHint: cleanTitle,
              movieContext: resolvedMovieContext ?? undefined,
              translateFn: (trInput) =>
                ai.translate({ ...trInput, narrativePov: opts.narrativePov }, {
                  mode: opts.mode,
                  providerPreference: opts.aiProvider,
                  signal,
                }),
            }).catch(() => rawPlan)
          : rawPlan;
        if (signal.aborted) return;

        script = { ...script, recap: planRes };
        state.clipCount = planRes.keep.length;
        if (isPro) {
          const recapSegs = remapSegmentsToRecapTimeline(planRes, sourceSegments, opts.lang);
          planRes.narrationSegments = recapSegs;
          script = {
            sourceLanguage: stt.language,
            aiProvider: opts.aiProvider,
            ...(cleanTitle ? { movieTitle: cleanTitle } : {}),
            ...(resolvedMovieContext ? { movieContext: resolvedMovieContext } : {}),
            sourceSegments,
            segments: recapSegs,
            recap: planRes,
          };
        }

        if (paths.srtRel) {
          const finalSrt = segmentsToSrt(script.segments ?? [], opts.lang);
          await storage.writeFile(paths.srtRel, finalSrt, {
            contentType: "application/x-subrip; charset=utf-8",
          });
          state.hasSrt = true;
        }
        state.completedStages = [
          "probe",
          "extract",
          "transcribe",
          ...(proCanDirect ? ([] as SourcePrepStage[]) : (["translate"] as SourcePrepStage[])),
          "recap-script",
        ];
      }

      const preview = pickSampleCaption(script, opts.lang);
      state.script = script;
      await saveProgress({
        status: "READY",
        lineCount: preview.lineCount,
        sampleCaption: preview.sampleCaption,
        estimatedNarrationSeconds: preview.estimatedNarrationSeconds,
        errorCode: null,
        errorMessage: null,
      });
      if (paths.modeLangRel) {
        await writeJsonAtomic(paths.modeLangRel, state);
      }
    } catch (err) {
      if (signal.aborted || (err instanceof DOMException && err.name === "AbortError")) {
        return;
      }
      const apiErr = err instanceof ApiError ? err : null;
      await saveProgress({
        status: "FAILED",
        errorCode: apiErr?.code ?? "INTERNAL",
        errorMessage: apiErr?.message ?? (err instanceof Error ? err.message : "Preparation failed."),
      }).catch(() => {});
    } finally {
      if (activePrepControllers.get(opts.sourceId) === controller) {
        activePrepControllers.delete(opts.sourceId);
        activePrepKeys.delete(opts.sourceId);
      }
    }
  };

  setImmediate(() => {
    void runAsync();
  });

  return initial;
}

export async function copySourcePrepToJob(opts: {
  userId: string;
  sourceId: string;
  jobId: string;
  mode: string;
  lang: string;
  aiProvider?: AiEnginePreference;
}): Promise<{
  hasAudio: boolean;
  prepCopied: boolean;
  srtPath: string | null;
  script: JobScriptData | null;
}> {
  const mode = (["MANUAL", "SUBTITLE", "AI", "PRO", "DUBBING"].includes(opts.mode)
    ? opts.mode
    : "MANUAL") as SourcePrepMode;
  const lang = opts.lang === "en" ? "en" : "my";

  // Abort any in-flight prep for this source before moving source files
  activePrepControllers.get(opts.sourceId)?.abort();
  activePrepControllers.delete(opts.sourceId);
  activePrepKeys.delete(opts.sourceId);
  lastPrepSwitchBySource.delete(`${opts.userId}:${opts.sourceId}`);

  const basePaths = prepPaths(opts.userId, opts.sourceId, mode, lang);
  const manifest = await readJsonSafe<SourcePrepManifest>(basePaths.manifestRel);
  const resolvedAiProvider = normalizeAiEnginePreference(
    opts.aiProvider ?? manifest?.aiProvider,
  );
  const paths = prepPaths(opts.userId, opts.sourceId, mode, lang, resolvedAiProvider);
  const jobRelDir = path.posix.join("jobs", opts.jobId);

  let hasAudio = false;
  const wavStat = await storage.stat(paths.wavRel).catch(() => null);
  if (wavStat && wavStat.size > 0) {
    await storage.copy(paths.wavRel, path.posix.join(jobRelDir, "audio.wav"));
    await storage.remove(paths.wavRel).catch(() => {});
    hasAudio = true;
  }

  let srtPath: string | null = null;
  if (paths.srtRel) {
    const srtStat = await storage.stat(paths.srtRel).catch(() => null);
    if (srtStat && srtStat.size > 0) {
      const jobSrtRel = path.posix.join(jobRelDir, "subtitles.srt");
      await storage.copy(paths.srtRel, jobSrtRel);
      srtPath = jobSrtRel;
    }
  }

  const cachedModeLang =
    (await readJsonSafe<SourcePrepManifest>(paths.modeLangRel)) ??
    (paths.modeLangRel !== basePaths.modeLangRel
      ? await readJsonSafe<SourcePrepManifest>(basePaths.modeLangRel)
      : null);
  const cachedStt = await readJsonSafe<CachedSttData>(paths.sttRel);

  let prepCopied = false;
  let script: JobScriptData | null = null;

  if (cachedModeLang?.status === "READY" && cachedModeLang.script) {
    script = {
      ...cachedModeLang.script,
      ...(resolvedAiProvider !== "auto" ? { aiProvider: resolvedAiProvider } : {}),
    };
    await writeJsonAtomic(path.posix.join(jobRelDir, "prep.json"), {
      mode,
      lang,
      completedStages: cachedModeLang.completedStages,
      durationSeconds: cachedModeLang.durationSeconds,
      sourceLanguage: cachedModeLang.sourceLanguage,
      script,
    });
    prepCopied = true;
  } else if (cachedStt && Array.isArray(cachedStt.segments) && cachedStt.segments.length > 0) {
    script = {
      sourceLanguage: cachedStt.language,
      ...(resolvedAiProvider !== "auto" ? { aiProvider: resolvedAiProvider } : {}),
      segments: cachedStt.segments,
    };
    await writeJsonAtomic(path.posix.join(jobRelDir, "prep.json"), {
      mode,
      lang,
      completedStages: hasAudio ? ["probe", "extract", "transcribe"] : ["probe", "transcribe"],
      durationSeconds: cachedModeLang?.durationSeconds ?? null,
      sourceLanguage: cachedStt.language,
      script,
    });
    prepCopied = true;
  } else if (hasAudio) {
    await writeJsonAtomic(path.posix.join(jobRelDir, "prep.json"), {
      mode,
      lang,
      completedStages: ["probe", "extract"],
      durationSeconds: null,
      sourceLanguage: null,
      script: null,
    });
    prepCopied = true;
  }

  return { hasAudio, prepCopied, srtPath, script };
}
