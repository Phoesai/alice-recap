import fs from "node:fs/promises";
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
import { ApiError } from "@alice/core/errors";
import { sanitizeDiagnosticText } from "@alice/core/upload";
import {
  applyModeLookDefaults,
  DEFAULT_LOOK,
  lookSchema,
  resolveLookSplitSeconds,
} from "@alice/core/look";
import {
  applyCharacterReplacements,
  buildSubtitleSegmentsForLook,
  dubbingCuesToSegments,
  getOrderedRecapClips,
  remapSegmentsToRecapTimeline,
  sanitizeMovieTitle,
  segmentsToSrt,
  type DubbingCue,
  type MovieContext,
  type RecapSplitPart,
  type TranscriptSegment,
} from "@alice/core/pipeline";
import {
  DEFAULT_SOURCE_DUCK_VOLUME,
  generatePostKit,
  resolveEffectiveRenderDimensions,
  segmentsToAss,
} from "@alice/core/render";
import {
  createScopedTempDir,
  defaultMediaTools,
  getEphemeralJobKeys,
  renderServerVideo,
  renderThumbnailJpeg,
  splitVideoIntoParts,
  synthesizeJobNarration,
  type JobScriptData,
} from "@alice/pipeline";
import { env } from "@/lib/env";
import { type PublicJob, type PublicSplitPart } from "@/lib/jobs";
import { getDecryptedUserKeys } from "@/lib/keys";
import { computePipelineEta } from "@/lib/pipeline-progress";
import { randomToken } from "@/lib/session";
import { copySourcePrepToJob } from "@/lib/source-prep";
import { ensureLocalInputFile, resolveSafeStoragePath, storage } from "@/lib/storage";

export const LOCAL_SOLO_JOB_ID_RE = /^local_[A-Za-z0-9_-]{6,64}$/;
const SAFE_USER_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export function isLocalSoloJobId(id: string): boolean {
  return LOCAL_SOLO_JOB_ID_RE.test(id);
}

export type LocalSoloJobLogEntry = {
  id: string;
  stage: string | null;
  status: string | null;
  level: "info" | "warn" | "error" | "ok";
  message: string | null;
  meta?: Record<string, unknown> | null;
  at: string;
};

export type LocalSoloJobRecord = {
  /** Monotonic persisted revision used to detect cross-instance update conflicts. */
  _rev?: number;
  id: string;
  userId: string;
  mode: "AI" | "PRO" | "SUBTITLE" | "MANUAL" | "DUBBING";
  status: string;
  stage: string | null;
  progress: number;
  errorCode: string | null;
  errorMessage: string | null;
  sourceKind: "VIDEO" | "AUDIO" | "LINK";
  sourceName: string | null;
  sourceSize: number | null;
  sourceReceived: number;
  sourceSeconds: number | null;
  sourcePath: string | null;
  sourceUrl: string | null;
  sourceLang: string | null;
  lang: "my" | "en";
  voiceId: string | null;
  fontId: string | null;
  look: unknown;
  script: JobScriptData | null;
  srtPath: string | null;
  videoPath: string | null;
  thumbPath: string | null;
  postKitPath: string | null;
  creditsHeld: number;
  creditsCharged: number;
  engine: string | null;
  renderPath: string | null;
  outputSeconds: number | null;
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  logs: LocalSoloJobLogEntry[];
};

export type PublicLocalSoloJob = PublicJob & {
  progressPct: number;
  elapsedSeconds: number;
  etaSeconds: number | null;
  logs: LocalSoloJobLogEntry[];
  localSolo: true;
};

const activeControllers = new Map<string, AbortController>();
const activeTimers = new Map<string, ReturnType<typeof setTimeout>>();
const writeLockTail = new Map<string, Promise<unknown>>();

function withJobWriteLock<T>(jobId: string, fn: () => Promise<T>): Promise<T> {
  const prev = writeLockTail.get(jobId) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  const tracked = next.catch(() => {});
  writeLockTail.set(jobId, tracked);
  void tracked.finally(() => {
    if (writeLockTail.get(jobId) === tracked) {
      writeLockTail.delete(jobId);
    }
  });
  return next;
}

function localJobRelPath(userId: string, jobId: string): string {
  if (!SAFE_USER_ID_RE.test(userId)) {
    throw new ApiError("AUTH_REQUIRED", "Invalid user context.");
  }
  if (!LOCAL_SOLO_JOB_ID_RE.test(jobId) && !/^job_[A-Za-z0-9_-]{6,64}$/.test(jobId)) {
    throw new ApiError("JOB_NOT_FOUND", "Job not found.");
  }
  return path.posix.join("local-jobs", userId, `${jobId}.json`);
}

function computeElapsedForRecord(rec: LocalSoloJobRecord): number {
  const startMs = Date.parse(rec.startedAt ?? rec.createdAt);
  if (Number.isNaN(startMs)) return 0;
  const endMs =
    rec.finishedAt && !Number.isNaN(Date.parse(rec.finishedAt))
      ? Date.parse(rec.finishedAt)
      : Date.now();
  return Math.max(0, Math.round((endMs - startMs) / 1000));
}

export function toPublicLocalSoloJob(rec: LocalSoloJobRecord): PublicLocalSoloJob {
  const progressPct = Math.max(0, Math.min(100, Math.round(rec.progress ?? 0)));
  const elapsedSeconds = computeElapsedForRecord(rec);
  const etaInfo = computePipelineEta({
    progressPct,
    elapsedSec: elapsedSeconds,
    sourceSeconds: rec.sourceSeconds,
    status: rec.status,
  });

  const keep = rec.script?.recap?.keep;
  const clipCount = Array.isArray(keep) ? keep.length : 0;
  const rawParts = (rec.script as { splitParts?: unknown } | null)?.splitParts;
  const splitParts: PublicSplitPart[] = Array.isArray(rawParts)
    ? rawParts.filter(
        (p): p is PublicSplitPart =>
          Boolean(p) &&
          typeof p === "object" &&
          typeof (p as { index?: unknown }).index === "number" &&
          typeof (p as { seconds?: unknown }).seconds === "number" &&
          typeof (p as { bytes?: unknown }).bytes === "number",
      )
    : [];

  return {
    id: rec.id,
    mode: rec.mode,
    status: rec.status,
    stage: rec.stage,
    progress: progressPct,
    progressPct,
    elapsedSeconds,
    etaSeconds: etaInfo.remainingSeconds,
    errorCode: rec.errorCode,
    errorMessage: rec.errorMessage ? sanitizeDiagnosticText(rec.errorMessage, 500) : null,
    sourceKind: rec.sourceKind,
    sourceName: rec.sourceName ? sanitizeDiagnosticText(rec.sourceName, 500) : null,
    sourceSize: rec.sourceSize,
    sourceReceived: rec.sourceReceived,
    sourceSeconds: rec.sourceSeconds,
    sourceUrl: rec.sourceUrl ? sanitizeDiagnosticText(rec.sourceUrl, 2_000) : null,
    sourceLang: rec.sourceLang,
    lang: rec.lang,
    voiceId: rec.voiceId,
    fontId: rec.fontId,
    look: rec.look,
    creditsHeld: rec.creditsHeld,
    creditsCharged: rec.creditsCharged,
    engine: rec.engine,
    renderPath: rec.renderPath,
    outputSeconds: rec.outputSeconds,
    clipCount,
    splitParts,
    hasSrt: Boolean(rec.srtPath),
    hasVideo: Boolean(rec.videoPath),
    hasThumb: Boolean(rec.thumbPath),
    hasPostKit: Boolean(rec.postKitPath),
    isStalled: false,
    expiresAt: rec.expiresAt ? new Date(rec.expiresAt) : null,
    createdAt: new Date(rec.createdAt),
    updatedAt: new Date(rec.updatedAt),
    startedAt: rec.startedAt ? new Date(rec.startedAt) : null,
    finishedAt: rec.finishedAt ? new Date(rec.finishedAt) : null,
    logs: rec.logs ?? [],
    hasAudio: Boolean((rec as { hasAudio?: boolean }).hasAudio ?? true),
    localSolo: true,
  };
}

/**
 * Job metadata is rewritten as pipeline stages progress. Even with atomic
 * publication, a reader can race a write/rename under heavy CI load or an
 * in-place fallback write on Windows, so retry transient missing/unparseable
 * documents with progressive backoff before reporting no job.
 * Callers still validate ownership on the returned record.
 */
async function readJsonWithRetry<T>(rel: string): Promise<T | null> {
  const maxAttempts = 8;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const buf = await storage.readFile(rel).catch(() => null);
    if (buf && buf.byteLength > 0) {
      try {
        return JSON.parse(buf.toString("utf8")) as T;
      } catch {
        // Transient partial write; retry below.
      }
    }
    if (attempt < maxAttempts - 1) {
      await new Promise((resolve) => setTimeout(resolve, 10 * (attempt + 1)));
    }
  }
  return null;
}

async function writeJobRecord(rec: LocalSoloJobRecord): Promise<void> {
  const rel = localJobRelPath(rec.userId, rec.id);
  const persisted = { ...rec, _rev: normalizeRecordRevision(rec._rev) || 1 };
  const payload = JSON.stringify(persisted, null, 2);

  if (storage.driver === "r2") {
    await storage.writeFile(rel, payload, {
      contentType: "application/json; charset=utf-8",
    });
    return;
  }

  // Atomic temp-file write + rename on local disk so concurrent readers
  // never observe an empty or partially written JSON file.
  const absTarget = resolveSafeStoragePath(rel);
  const dir = path.dirname(absTarget);
  await fs.mkdir(dir, { recursive: true });
  const absTmp = `${absTarget}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  try {
    await fs.writeFile(absTmp, payload, "utf8");
    await fs.rename(absTmp, absTarget);
  } catch {
    await fs.rm(absTmp, { force: true }).catch(() => {});
    await storage.writeFile(rel, payload, {
      contentType: "application/json; charset=utf-8",
    });
  }
}

function normalizeRecordRevision(revision: unknown): number {
  return typeof revision === "number" && Number.isSafeInteger(revision) && revision >= 0
    ? revision
    : 0;
}

/** Optimistic cross-runtime compare/re-read/update loop for a JSON record. */
export async function updateRecordWithRevision<T extends { _rev?: number }>(opts: {
  read: () => Promise<T | null>;
  write: (record: T) => Promise<void>;
  update: (record: T) => T;
  maxAttempts?: number;
}): Promise<T | null> {
  const maxAttempts = Math.max(1, Math.min(10, opts.maxAttempts ?? 5));
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const current = await opts.read();
    if (!current) return null;
    const revision = normalizeRecordRevision(current._rev);
    const next = { ...opts.update(current), _rev: revision + 1 } as T;

    // A second read makes cross-runtime changes visible before publishing our update.
    const latest = await opts.read();
    if (!latest || normalizeRecordRevision(latest._rev) !== revision) {
      if (attempt + 1 < maxAttempts) {
        await new Promise((resolve) => setTimeout(resolve, 3 * (attempt + 1)));
      }
      continue;
    }

    await opts.write(next);
    return next;
  }
  throw new ApiError(
    "INTERNAL",
    "Local Solo record changed concurrently; please retry the update.",
  );
}

async function writeNonEmptySrt(relPath: string, content: string): Promise<void> {
  await storage.writeFile(relPath, content, {
    contentType: "application/x-subrip; charset=utf-8",
  });
  const stat = await storage.stat(relPath);
  if (!stat || stat.size <= 0) {
    throw new ApiError("RENDER_FAILED", "Subtitle export did not produce a non-empty SRT file.");
  }
}

export async function readLocalSoloJob(
  userId: string,
  jobId: string,
): Promise<LocalSoloJobRecord | null> {
  if (!SAFE_USER_ID_RE.test(userId)) return null;
  if (!LOCAL_SOLO_JOB_ID_RE.test(jobId) && !/^job_[A-Za-z0-9_-]{6,64}$/.test(jobId)) {
    return null;
  }
  const rel = localJobRelPath(userId, jobId);
  const parsed = await readJsonWithRetry<LocalSoloJobRecord>(rel);
  if (!parsed || parsed.id !== jobId || parsed.userId !== userId) return null;
  return parsed;
}

export async function listLocalSoloJobs(
  userId: string,
  opts?: { status?: string; mode?: string; page?: number; limit?: number },
): Promise<{ items: PublicLocalSoloJob[]; total: number }> {
  if (!SAFE_USER_ID_RE.test(userId)) return { items: [], total: 0 };
  const prefix = path.posix.join("local-jobs", userId) + "/";
  const entries = await storage.list(prefix).catch(() => []);
  const records: LocalSoloJobRecord[] = [];
  for (const item of entries) {
    if (!item.key.endsWith(".json")) continue;
    const parsed = await readJsonWithRetry<LocalSoloJobRecord>(item.key);
    if (parsed && parsed.userId === userId) {
      if (opts?.status && parsed.status !== opts.status) continue;
      if (opts?.mode && parsed.mode !== opts.mode) continue;
      records.push(parsed);
    }
  }
  records.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  const total = records.length;
  const page = Math.max(1, opts?.page ?? 1);
  const limit = Math.max(1, Math.min(200, opts?.limit ?? 50));
  const slice = records.slice((page - 1) * limit, page * limit);
  return {
    items: slice.map(toPublicLocalSoloJob),
    total,
  };
}

export async function createLocalSoloJob(opts: {
  userId: string;
  mode: "AI" | "PRO" | "SUBTITLE" | "MANUAL" | "DUBBING";
  sourceKind: "VIDEO" | "AUDIO" | "LINK";
  sourceName?: string | null;
  sourceSize?: number | null;
  sourceSeconds?: number | null;
  sourceUrl?: string | null;
  sourceLang?: string | null;
  lang?: "my" | "en";
  voiceId?: string | null;
  fontId?: string | null;
  look?: unknown;
  dubbingVoices?: unknown;
  dubbingCues?: DubbingCue[];
  movieTitle?: string | null;
  movieContext?: JobScriptData["movieContext"] | null;
  aiProvider?: AiEnginePreference;
  burmeseLexicon?: Array<{ from: string; to: string }>;
  keepNames?: string[];
  hasLocalBrowserFile?: boolean;
  preferServer?: boolean;
  preparedSourceId?: string | null;
  preparedMediaRel?: string | null;
  preparedBytes?: number | null;
  sttSegments?: TranscriptSegment[];
  subtitleOnly?: boolean;
}): Promise<LocalSoloJobRecord> {
  const jobId = `local_${randomToken(10)}`;
  const nowIso = new Date().toISOString();
  const isPrepared = Boolean(opts.preparedMediaRel && opts.preparedBytes != null);
  const hasDirectSource = isPrepared || opts.sourceKind === "LINK" || Boolean(opts.subtitleOnly && opts.sttSegments?.length);
  const initialStatus = hasDirectSource ? "QUEUED" : "AWAITING_VIDEO";
  const initialStage = initialStatus === "QUEUED" ? "probe" : "upload";
  const sourcePath = opts.subtitleOnly
    ? null
    : isPrepared || opts.sourceKind !== "LINK" ? `jobs/${jobId}/source.bin` : null;

  const explicitBlurSourceSubs = Boolean(
    opts.look &&
      typeof opts.look === "object" &&
      "blurSourceSubs" in opts.look &&
      typeof (opts.look as Record<string, unknown>).blurSourceSubs === "boolean",
  );
  const rawLook = lookSchema.parse({
    ...(opts.look && typeof opts.look === "object" ? (opts.look as Record<string, unknown>) : DEFAULT_LOOK),
    ...(opts.dubbingVoices ? { dubbingVoices: opts.dubbingVoices } : {}),
  });
  const parsedLook = explicitBlurSourceSubs
    ? rawLook
    : applyModeLookDefaults(opts.mode, rawLook);

  const normalizedAiProvider =
    opts.aiProvider !== undefined ? normalizeAiEnginePreference(opts.aiProvider) : undefined;
  const initialScript: JobScriptData = {
    ...(opts.sttSegments?.length
      ? {
          sttSegments: opts.sttSegments,
          sourceLanguage: opts.sourceLang ?? "en",
          ...(opts.subtitleOnly ? { subtitleOnly: true } : {}),
        }
      : {}),
    ...(normalizedAiProvider ? { aiProvider: normalizedAiProvider } : {}),
    ...(opts.movieTitle ? { movieTitle: opts.movieTitle } : {}),
    ...(opts.movieContext ? { movieContext: opts.movieContext } : {}),
    ...(opts.hasLocalBrowserFile ? { clientLocalVideo: true } : {}),
    ...(opts.preferServer ? { preferServerRender: true } : {}),
    ...(opts.keepNames && opts.keepNames.length > 0 ? { keepNames: opts.keepNames } : {}),
    ...(opts.burmeseLexicon && opts.burmeseLexicon.length > 0
      ? { burmeseLexicon: opts.burmeseLexicon }
      : {}),
    ...(opts.mode === "DUBBING" && opts.dubbingCues && opts.dubbingCues.length > 0
      ? {
          dubbingCues: opts.dubbingCues,
          segments: dubbingCuesToSegments(opts.dubbingCues),
        }
      : {}),
  };

  let copiedSrtPath: string | null = null;
  let mergedScript: JobScriptData = initialScript;

  if (opts.preparedMediaRel && sourcePath) {
    await storage.copy(opts.preparedMediaRel, sourcePath).catch(() => {});
  }
  if (opts.preparedSourceId) {
    const copied = await copySourcePrepToJob({
      userId: opts.userId,
      sourceId: opts.preparedSourceId,
      jobId,
      mode: opts.mode,
      lang: opts.lang ?? "my",
      aiProvider: normalizedAiProvider,
    }).catch(() => null);
    if (copied?.srtPath) copiedSrtPath = copied.srtPath;
    if (copied?.script) {
      mergedScript = {
        ...copied.script,
        ...initialScript,
      };
    }
  }

  const record: LocalSoloJobRecord = {
    _rev: 1,
    id: jobId,
    userId: opts.userId,
    mode: opts.mode,
    status: initialStatus,
    stage: initialStage,
    progress: initialStatus === "QUEUED" ? 5 : 2,
    errorCode: null,
    errorMessage: null,
    sourceKind: opts.sourceKind,
    sourceName: opts.sourceName ?? (opts.sourceUrl || "local-solo-video.mp4"),
    sourceSize: opts.preparedBytes ?? opts.sourceSize ?? null,
    sourceReceived: opts.preparedBytes ?? 0,
    sourceSeconds: opts.sourceSeconds ?? 60,
    sourcePath,
    sourceUrl: opts.sourceUrl ?? null,
    sourceLang: opts.sourceLang ?? null,
    lang: opts.lang ?? "my",
    voiceId: opts.voiceId ?? null,
    fontId: opts.fontId ?? parsedLook.fontId,
    look: parsedLook,
    script: Object.keys(mergedScript).length > 0 ? mergedScript : null,
    srtPath: copiedSrtPath,
    videoPath: null,
    thumbPath: null,
    postKitPath: null,
    creditsHeld: 0,
    creditsCharged: 0,
    engine: "local-solo",
    renderPath: opts.preferServer ? "server" : "local-solo",
    outputSeconds: null,
    expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
    createdAt: nowIso,
    updatedAt: nowIso,
    startedAt: initialStatus === "QUEUED" ? nowIso : null,
    finishedAt: null,
    logs: [
      {
        id: `ev-${Date.now()}-init`,
        stage: initialStage,
        status: initialStatus,
        level: "info",
        message: "Local Solo job queued — starting pipeline…",
        at: nowIso,
      },
    ],
  };

  await writeJobRecord(record);
  return record;
}

async function patchLocalJob(
  userId: string,
  jobId: string,
  updater: (cur: LocalSoloJobRecord) => LocalSoloJobRecord,
): Promise<LocalSoloJobRecord | null> {
  return withJobWriteLock(jobId, async () =>
    updateRecordWithRevision({
      read: () => readLocalSoloJob(userId, jobId),
      write: writeJobRecord,
      update: (cur) => {
        const next = updater(cur);
        next.updatedAt = new Date().toISOString();
        return next;
      },
    }),
  );
}

function appendLogToRecord(
  cur: LocalSoloJobRecord,
  entry: Omit<LocalSoloJobLogEntry, "id" | "at">,
): LocalSoloJobRecord {
  const log: LocalSoloJobLogEntry = {
    id: `ev-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    at: new Date().toISOString(),
    ...entry,
  };
  return {
    ...cur,
    logs: [...(cur.logs ?? []).slice(-119), log],
  };
}

export async function cancelLocalSoloJob(
  userId: string,
  jobId: string,
): Promise<LocalSoloJobRecord> {
  const existingTimer = activeTimers.get(jobId);
  if (existingTimer) {
    clearTimeout(existingTimer);
    activeTimers.delete(jobId);
  }
  activeControllers.get(jobId)?.abort();
  activeControllers.delete(jobId);

  const cur = await readLocalSoloJob(userId, jobId);
  if (!cur) {
    throw new ApiError("JOB_NOT_FOUND", "Job not found.");
  }
  if (["DONE", "FAILED", "CANCELLED", "EXPIRED"].includes(cur.status)) {
    throw new ApiError("JOB_NOT_READY", "This job is already finished.");
  }

  const updated = await patchLocalJob(userId, jobId, (rec) => {
    const withLog = appendLogToRecord(rec, {
      stage: rec.stage,
      status: "CANCELLED",
      level: "warn",
      message: "Cancelled by user.",
    });
    return {
      ...withLog,
      status: "CANCELLED",
      finishedAt: new Date().toISOString(),
    };
  });

  await storage.removeJobDir(jobId).catch(() => {});
  return updated ?? cur;
}

export async function deleteLocalSoloJob(userId: string, jobId: string): Promise<boolean> {
  const existingTimer = activeTimers.get(jobId);
  if (existingTimer) {
    clearTimeout(existingTimer);
    activeTimers.delete(jobId);
  }
  activeControllers.get(jobId)?.abort();
  activeControllers.delete(jobId);

  const cur = await readLocalSoloJob(userId, jobId);
  if (!cur) return false;
  await storage.remove(localJobRelPath(userId, jobId)).catch(() => {});
  await storage.removeJobDir(jobId).catch(() => {});
  return true;
}

export async function readLocalSoloJobLogs(
  userId: string,
  jobId: string,
  afterIso?: string,
): Promise<LocalSoloJobLogEntry[]> {
  const rec = await readLocalSoloJob(userId, jobId);
  if (!rec) {
    throw new ApiError("JOB_NOT_FOUND", "Job not found.");
  }
  const all = rec.logs ?? [];
  if (!afterIso) return all;
  const cutoff = Date.parse(afterIso);
  if (Number.isNaN(cutoff)) return all;
  return all.filter((ev) => Date.parse(ev.at) > cutoff);
}

export function startLocalSoloPipeline(userId: string, jobId: string): void {
  if (activeControllers.has(jobId) || activeTimers.has(jobId)) return;
  const controller = new AbortController();
  activeControllers.set(jobId, controller);

  const stepDelay = (ms: number) =>
    new Promise<void>((resolve) => {
      if (controller.signal.aborted) {
        resolve();
        return;
      }
      const timer = setTimeout(() => {
        activeTimers.delete(jobId);
        resolve();
      }, ms);
      timer.unref?.();
      activeTimers.set(jobId, timer);
    });

  const run = async () => {
    const cfg = env();
    const isTestEnv = process.env.NODE_ENV === "test";
    const stageWaitMs = isTestEnv ? 60 : 280;

    try {
      const checkActive = async (): Promise<LocalSoloJobRecord | null> => {
        if (controller.signal.aborted) return null;
        const latest = await readLocalSoloJob(userId, jobId);
        if (!latest || ["CANCELLED", "EXPIRED", "DONE", "FAILED"].includes(latest.status)) {
          return null;
        }
        return latest;
      };

      const initial = await checkActive();
      if (!initial) return;

      // Stage 1: Probe
      await patchLocalJob(userId, jobId, (rec) =>
        appendLogToRecord(
          {
            ...rec,
            status: "RUNNING",
            stage: "probe",
            progress: Math.max(rec.progress, 12),
            startedAt: rec.startedAt ?? new Date().toISOString(),
          },
          {
            stage: "probe",
            status: "RUNNING",
            level: "info",
            message: "Probing media source & streams…",
          },
        ),
      );
      await stepDelay(stageWaitMs);

      let job = await checkActive();
      if (!job) return;

      let sourceDurationSec = job.sourceSeconds ?? 60;
      if (job.sourcePath) {
        const st = await storage.stat(job.sourcePath).catch(() => null);
        if (st && st.size > 0) {
          const abs = await ensureLocalInputFile(job.sourcePath).catch(() => null);
          if (abs) {
            const probed = await defaultMediaTools
              .probe({
                absPath: abs,
                sourceKind: job.sourceKind === "AUDIO" ? "AUDIO" : "VIDEO",
                durationHintSec: job.sourceSeconds,
                maxLenMin: 240,
                aiMock: cfg.AI_MOCK,
                signal: controller.signal,
              })
              .catch(() => null);
            if (probed?.durationSeconds) {
              sourceDurationSec = probed.durationSeconds;
            }
          }
        }
      } else if (job.sourceKind === "LINK" && job.sourceUrl) {
        const linkSourcePath = `jobs/${jobId}/source.bin`;
        const work = storage.driver === "r2" ? await createScopedTempDir("alice-local-dl-") : null;
        const dlAbs = work ? path.join(work.dir, `${jobId}.mp4`) : resolveSafeStoragePath(linkSourcePath);
        await fs.mkdir(path.dirname(dlAbs), { recursive: true }).catch(() => {});
        try {
          const dlRes = await defaultMediaTools.downloadLink({
            url: job.sourceUrl,
            outAbsPath: dlAbs,
            maxLenMin: 240,
            includeVideo: true,
            aiMock: cfg.AI_MOCK,
            signal: controller.signal,
            onProgress: (prog) => {
              const mappedPct = Math.max(12, Math.min(27, Math.round(12 + prog.percent * 0.15)));
              void patchLocalJob(userId, jobId, (rec) => ({
                ...rec,
                progress: Math.max(rec.progress, mappedPct),
              })).catch(() => {});
            },
            onLog: (entry) => {
              void patchLocalJob(userId, jobId, (rec) =>
                appendLogToRecord(rec, {
                  stage: "probe",
                  status: "RUNNING",
                  level: entry.level,
                  message: entry.detail,
                }),
              ).catch(() => {});
            },
          });
          if (work) {
            await storage.writeFileFromPath(linkSourcePath, dlAbs, { contentType: "video/mp4" });
          }
          const downloadedStat = await storage.stat(linkSourcePath).catch(() => null);
          if (!downloadedStat || downloadedStat.size <= 0) {
            throw new ApiError(
              "SOURCE_FILE_MISSING",
              "Video link download did not produce a non-empty media file.",
            );
          }
          sourceDurationSec = dlRes.durationSeconds;
          await patchLocalJob(userId, jobId, (rec) => ({
            ...rec,
            sourcePath: linkSourcePath,
            sourceSeconds: sourceDurationSec,
          }));
        } finally {
          await work?.cleanup().catch(() => {});
        }
      }

      const useFastMock = cfg.AI_MOCK || isTestEnv;

      if (useFastMock) {
        // Fast deterministic path for AI_MOCK / unit tests
        job = await checkActive();
        if (!job) return;
        await patchLocalJob(userId, jobId, (rec) =>
          appendLogToRecord(
            {
              ...rec,
              status: "RUNNING",
              stage: job?.script?.sttSegments?.length ? "transcribe" : "extract",
              progress: Math.max(rec.progress, 28),
              sourceSeconds: sourceDurationSec,
            },
            {
              stage: job?.script?.sttSegments?.length ? "transcribe" : "extract",
              status: "RUNNING",
              level: "info",
              message: job?.script?.sttSegments?.length
                ? "Provided SRT detected — skipping audio extraction and STT (0 Credits)."
                : "Extracting 16 kHz audio track…",
            },
          ),
        );
        await stepDelay(stageWaitMs);

        job = await checkActive();
        if (!job) return;
        await patchLocalJob(userId, jobId, (rec) =>
          appendLogToRecord(
            {
              ...rec,
              status: "RUNNING",
              stage: "transcribe",
              progress: Math.max(rec.progress, 48),
            },
            {
              stage: "transcribe",
              status: "RUNNING",
              level: "info",
              message: (job?.script?.sttSegments?.length ?? 0) > 0
                ? `Using ${job?.script?.sttSegments?.length ?? 0} provided SRT cues — skipped audio extraction and STT (0 Credits).`
                : "Transcribing dialogue & timing cues…",
            },
          ),
        );
        await stepDelay(stageWaitMs);

        job = await checkActive();
        if (!job) return;
        const stageScript = job.mode === "PRO" || job.mode === "AI" ? "recap-script" : "translate";
        let segments: TranscriptSegment[] = Array.isArray(job.script?.segments)
          ? job.script.segments
          : [];
        if (segments.length === 0) {
          const ai = createAiRegistry({ aiMock: true });
          const sttRes = await ai.transcribe({
            audio: Buffer.alloc(16),
            durationHintSec: sourceDurationSec,
            languageCode: job.sourceLang ?? undefined,
          });
          segments = sttRes.segments;
        }

        const srtRel = `jobs/${jobId}/out.srt`;
        const srtText = segmentsToSrt(segments, job.lang === "my" ? "translated" : "text");
        await writeNonEmptySrt(srtRel, srtText);

        await patchLocalJob(userId, jobId, (rec) =>
          appendLogToRecord(
            {
              ...rec,
              status: "RUNNING",
              stage: stageScript,
              progress: Math.max(rec.progress, 68),
              srtPath: srtRel,
              script: {
                ...(rec.script ?? {}),
                segments,
              },
            },
            {
              stage: stageScript,
              status: "RUNNING",
              level: "info",
              message: `Generated ${segments.length} localized caption segments.`,
            },
          ),
        );
        await stepDelay(stageWaitMs);

        job = await checkActive();
        if (!job) return;
        await patchLocalJob(userId, jobId, (rec) =>
          appendLogToRecord(
            {
              ...rec,
              status: "RUNNING",
              stage: "tts",
              progress: Math.max(rec.progress, 84),
            },
            {
              stage: "tts",
              status: "RUNNING",
              level: "info",
              message:
                job!.mode === "SUBTITLE"
                  ? "Preparing subtitle styling track…"
                  : "Synthesizing narrator voiceover cues…",
            },
          ),
        );
        await stepDelay(stageWaitMs);

        job = await checkActive();
        if (!job) return;
        await patchLocalJob(userId, jobId, (rec) =>
          appendLogToRecord(
            {
              ...rec,
              status: "RUNNING",
              stage: "captions",
              progress: Math.max(rec.progress, 94),
            },
            {
              stage: "captions",
              status: "RUNNING",
              level: "info",
              message: "Muxing subtitles & finalizing MP4 deliverable…",
            },
          ),
        );
        await stepDelay(stageWaitMs);

        job = await checkActive();
        if (!job) return;
        let outVideoRel: string | null = null;
        if (job.sourcePath) {
          const st = await storage.stat(job.sourcePath).catch(() => null);
          if (st && st.size > 0) {
            outVideoRel = `jobs/${jobId}/out.mp4`;
            await storage.copy(job.sourcePath, outVideoRel).catch(() => {
              outVideoRel = null;
            });
          }
        }
        if (job.sourceKind !== "AUDIO") {
          const outputStat = outVideoRel ? await storage.stat(outVideoRel).catch(() => null) : null;
          if (!outputStat || outputStat.size <= 0) {
            throw new ApiError("RENDER_FAILED", "Video job did not produce a non-empty MP4 output.");
          }
        }

        await patchLocalJob(userId, jobId, (rec) =>
          appendLogToRecord(
            {
              ...rec,
              status: "DONE",
              stage: "render",
              progress: 100,
              srtPath: rec.srtPath ?? srtRel,
              videoPath: outVideoRel,
              outputSeconds: Math.round(sourceDurationSec),
              finishedAt: new Date().toISOString(),
            },
            {
              stage: "render",
              status: "DONE",
              level: "ok",
              message: "Local Solo pipeline complete — ready to preview & download.",
            },
          ),
        );
        return;
      }

      // Real Local Solo Pipeline: Extract -> Transcribe -> Translate/Recap -> TTS -> FFmpeg Render -> Split Parts
      const look = lookSchema.parse(job.look ?? DEFAULT_LOOK);
      const dbUserKeys = await getDecryptedUserKeys(userId).catch(() => undefined);
      const ephKeys = getEphemeralJobKeys(jobId);
      const userKeys =
        dbUserKeys || ephKeys ? { ...(dbUserKeys ?? {}), ...(ephKeys ?? {}) } : undefined;
      const ai = createAiRegistry({
        aiMock: false,
        onProviderEvent: (ev) => {
          const stageName =
            ev.operation === "stt"
              ? "transcribe"
              : ev.operation === "translate"
                ? "translate"
                : "recap-script";
          void patchLocalJob(userId, jobId, (rec) =>
            appendLogToRecord(rec, {
              stage: stageName,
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
            }),
          ).catch(() => {});
        },
      });

      // Stage 2: Real audio extraction
      job = await checkActive();
      if (!job) return;
      await patchLocalJob(userId, jobId, (rec) =>
        appendLogToRecord(
          {
            ...rec,
            status: "RUNNING",
            stage: job?.script?.sttSegments?.length ? "transcribe" : "extract",
            progress: Math.max(rec.progress, 22),
            sourceSeconds: sourceDurationSec,
          },
          {
            stage: job?.script?.sttSegments?.length ? "transcribe" : "extract",
            status: "RUNNING",
            level: "info",
            message: job?.script?.sttSegments?.length
              ? "Provided SRT detected — skipping audio extraction and STT (0 Credits)."
              : "Extracting 16 kHz mono audio track via FFmpeg…",
          },
        ),
      );

      let wavBuffer: Buffer | null = null;
      const wavRel = `jobs/${jobId}/audio.wav`;
      const sourceRel = job.sourcePath ?? `jobs/${jobId}/source.bin`;
      const sourceAbsPath = job.sourcePath
        ? await ensureLocalInputFile(sourceRel).catch(() => null)
        : null;

      if (sourceAbsPath && !job.script?.sttSegments?.length) {
        const extractWork =
          storage.driver === "r2" ? await createScopedTempDir("alice-local-ext-") : null;
        try {
          const outAudioAbsPath = extractWork
            ? path.join(extractWork.dir, "audio.wav")
            : resolveSafeStoragePath(wavRel);
          const extractedOk = await defaultMediaTools
            .extractAudio({
              sourceAbsPath,
              outAudioAbsPath,
              sourceKind: job.sourceKind,
              aiMock: false,
              signal: controller.signal,
            })
            .then(() => true)
            .catch(() => false);
          if (extractedOk) {
            if (extractWork) {
              await storage.writeFileFromPath(wavRel, outAudioAbsPath, { contentType: "audio/wav" });
            }
            wavBuffer = await fs.readFile(outAudioAbsPath).catch(() => null);
          }
        } finally {
          await extractWork?.cleanup().catch(() => {});
        }
      }

      // Stage 3: Real Transcription
      job = await checkActive();
      if (!job) return;
      await patchLocalJob(userId, jobId, (rec) =>
        appendLogToRecord(
          {
            ...rec,
            status: "RUNNING",
            stage: "transcribe",
            progress: Math.max(rec.progress, 40),
          },
          {
            stage: "transcribe",
            status: "RUNNING",
            level: "info",
            message: (job?.script?.sttSegments?.length ?? 0) > 0
              ? `Using ${job?.script?.sttSegments?.length ?? 0} provided SRT cues — skipped STT (0 Credits).`
              : "Transcribing speech & timestamps…",
          },
        ),
      );

      let currentScript: JobScriptData = { ...(job.script ?? {}) };
      let segments: TranscriptSegment[] = Array.isArray(currentScript.segments)
        ? currentScript.segments
        : Array.isArray(currentScript.sttSegments)
          ? currentScript.sttSegments
          : [];
      let sourceLanguage = job.sourceLang ?? currentScript.sourceLanguage ?? "en";

      if (segments.length === 0 && wavBuffer && wavBuffer.byteLength > 0) {
        const sttRes = await ai.transcribe(
          {
            audio: wavBuffer,
            durationHintSec: sourceDurationSec,
            languageCode: job.sourceLang ?? undefined,
          },
          { userKeys, providerPreference: currentScript.aiProvider, signal: controller.signal },
        );
        segments = sttRes.segments;
        if (sttRes.language) sourceLanguage = sttRes.language;
        currentScript = {
          ...currentScript,
          sourceLanguage,
          sourceSegments: segments,
          segments,
        };
      }

      // Stage 4: Translate / Recap Script
      job = await checkActive();
      if (!job) return;
      const stageScript = job.mode === "PRO" || job.mode === "AI" ? "recap-script" : "translate";
      await patchLocalJob(userId, jobId, (rec) =>
        appendLogToRecord(
          {
            ...rec,
            status: "RUNNING",
            stage: stageScript,
            progress: Math.max(rec.progress, 60),
            script: currentScript,
          },
          {
            stage: stageScript,
            status: "RUNNING",
            level: "info",
            message:
              job!.mode === "PRO" || job!.mode === "AI"
                ? "Writing localized recap script & timing…"
                : "Translating dialogue & applying Burmese lexicon…",
          },
        ),
      );

      const cleanTitle =
        sanitizeMovieTitle(currentScript.movieTitle || job.sourceName || "") || undefined;
      let resolvedMovieContext: MovieContext | null = currentScript.movieContext ?? null;
      if (!resolvedMovieContext && cleanTitle) {
        resolvedMovieContext =
          typeof ai.lookupMovieContext === "function"
            ? await ai
                .lookupMovieContext(
                  { title: cleanTitle },
                  { providerPreference: currentScript.aiProvider, signal: controller.signal },
                )
                .catch(() => inferHeuristicMovieContext(cleanTitle, "heuristic"))
            : inferHeuristicMovieContext(cleanTitle, "heuristic");
      }

      const lexiconRules = currentScript.burmeseLexicon ?? [];
      const keepNames = currentScript.keepNames ?? [];
      const applyLexicon = (text: string) => {
        const replaced = applyCharacterReplacements(text, lexiconRules);
        if (keepNames.length === 0) return replaced;
        return applyCharacterReplacements(
          replaced,
          keepNames.map((n) => ({ from: n, to: n })),
        );
      };

      if (job.mode === "DUBBING" && (!currentScript.dubbingCues || currentScript.dubbingCues.length === 0)) {
        const sourceSegs = currentScript.sourceSegments ?? segments;
        const rawCues = await ai.generateDubbingScript(
          {
            segments: sourceSegs as Segment[],
            targetLang: job.lang,
            movieContext: resolvedMovieContext ?? undefined,
          },
          { providerPreference: currentScript.aiProvider, signal: controller.signal },
        );
        const dubbingCues = rawCues.map((c) => ({
          ...c,
          translatedText: applyLexicon(c.translatedText),
        }));
        segments = dubbingCuesToSegments(dubbingCues);
        currentScript = {
          ...currentScript,
          sourceSegments: sourceSegs,
          dubbingCues,
          segments,
        };
      } else if (segments.length > 0) {
        const alreadyTranslated = segments.some((s) => Boolean(s.translated?.trim()));
        if (!alreadyTranslated && job.mode !== "MANUAL") {
          const trRes = await ai.translate(
            {
              segments: segments as Segment[],
              from: sourceLanguage,
              to: job.lang,
              style: job.mode === "SUBTITLE" ? "literal" : "recap",
              movieContext: resolvedMovieContext ?? undefined,
              keepNames,
            },
            {
              mode: job.mode,
              userKeys,
              providerPreference: currentScript.aiProvider,
              signal: controller.signal,
            },
          );
          segments = trRes.segments.map((s) => ({
            ...s,
            translated: s.translated ? applyLexicon(s.translated) : s.translated,
          }));
        }

        if ((job.mode === "AI" || job.mode === "PRO") && !currentScript.recap) {
          const keyframes =
            job.mode === "PRO" &&
            job.sourceKind !== "AUDIO" &&
            sourceAbsPath &&
            defaultMediaTools.extractKeyframes
              ? await defaultMediaTools
                  .extractKeyframes({
                    sourceAbsPath,
                    durationSeconds: sourceDurationSec,
                    maxFrames: 14,
                    aiMock: false,
                    signal: controller.signal,
                  })
                  .catch(() => [])
              : [];

          const rawPlan = await ai.planRecap(
            {
              segments: segments as Segment[],
              durationSeconds: sourceDurationSec,
              mode: job.mode === "PRO" ? "PRO" : "AI",
              lang: job.lang,
              keyframes,
              titleHint: cleanTitle,
              movieContext: resolvedMovieContext ?? undefined,
              targetLength: look.targetLength,
              keepNames,
            },
            { providerPreference: currentScript.aiProvider, signal: controller.signal },
          );
          const localizedPlan =
            job.mode === "PRO"
              ? await ensureProRecapLocalized({
                  plan: rawPlan,
                  sourceSegments: segments as Segment[],
                  sourceLanguage,
                  targetLang: job.lang,
                  titleHint: cleanTitle,
                  movieContext: resolvedMovieContext ?? undefined,
                  translateFn: (trInput) =>
                    ai.translate(trInput, {
                      mode: job!.mode,
                      userKeys,
                      providerPreference: currentScript.aiProvider,
                      signal: controller.signal,
                    }),
                }).catch(() => rawPlan)
              : rawPlan;
          const cleanPlan = {
            ...localizedPlan,
            title: applyLexicon(localizedPlan.title),
            hook: applyLexicon(localizedPlan.hook),
            keep: localizedPlan.keep.map((k) => ({
              ...k,
              ...(k.narration ? { narration: applyLexicon(k.narration) } : {}),
            })),
          };
          if (job.mode === "PRO") {
            const remapped = remapSegmentsToRecapTimeline(cleanPlan, segments, job.lang);
            cleanPlan.narrationSegments = remapped;
            segments = remapped;
          }
          currentScript = {
            ...currentScript,
            sourceSegments: currentScript.sourceSegments ?? segments,
            segments,
            recap: cleanPlan,
          };
        } else {
          currentScript = { ...currentScript, segments };
        }
      }

      if (cleanTitle) currentScript.movieTitle = cleanTitle;
      if (resolvedMovieContext) currentScript.movieContext = resolvedMovieContext;

      // Stage 5: Real TTS Narration + Voice Mastering
      job = await checkActive();
      if (!job) return;
      const needsNarration =
        job.mode !== "SUBTITLE" &&
        !(job.mode === "MANUAL" && (!job.voiceId || job.voiceId === "none")) &&
        (currentScript.segments?.length ?? 0) > 0;

      const narrationRel = `jobs/${jobId}/narration.wav`;
      let hasNarrationAudio = false;

      if (needsNarration) {
        await patchLocalJob(userId, jobId, (rec) =>
          appendLogToRecord(
            {
              ...rec,
              status: "RUNNING",
              stage: "tts",
              progress: Math.max(rec.progress, 75),
              script: currentScript,
            },
            {
              stage: "tts",
              status: "RUNNING",
              level: "info",
              message: "Synthesizing storytelling voiceover & mastering audio…",
            },
          ),
        );

        const ttsRes = await synthesizeJobNarration({
          jobId,
          mode: job.mode,
          lang: job.lang,
          voiceId: job.voiceId,
          look,
          script: currentScript,
          ai,
          media: defaultMediaTools,
          store: storage,
          aiMock: false,
          signal: controller.signal,
        });
        currentScript = ttsRes.script;
        hasNarrationAudio = Boolean(await storage.stat(narrationRel).catch(() => null));
      }

      // Stage 6: Captions, FFmpeg Render & Optional Split Parts
      job = await checkActive();
      if (!job) return;
      const finalSegments = currentScript.segments ?? [];
      const srtRel = `jobs/${jobId}/out.srt`;
      const srtText = segmentsToSrt(finalSegments, job.lang === "my" ? "translated" : "text");
      await writeNonEmptySrt(srtRel, srtText);

      const subSegments = buildSubtitleSegmentsForLook(finalSegments, {
        voiceLang: job.lang,
        subtitleLang: look.subtitleLang,
      });
      const dims = resolveEffectiveRenderDimensions(look);
      const totalAssDuration =
        currentScript.narrationSeconds ??
        (job.mode === "PRO" && currentScript.recap?.keep?.length
          ? currentScript.recap.keep.reduce(
              (s, c) => s + (c.targetSeconds ?? Math.max(0.5, c.end - c.start)),
              0,
            )
          : sourceDurationSec);
      const assText = segmentsToAss(subSegments, look, job.lang, dims, totalAssDuration);
      const assRel = `jobs/${jobId}/captions.ass`;
      await storage.writeFile(assRel, assText, { contentType: "text/plain; charset=utf-8" });

      const postKitRel = `jobs/${jobId}/postkit.txt`;
      const postKitText = generatePostKit({
        title: cleanTitle ?? currentScript.recap?.title ?? "Movie Recap",
        lang: job.lang,
        hook: currentScript.recap?.hook ?? "",
        segments: finalSegments,
      });
      await storage.writeFile(postKitRel, postKitText, { contentType: "text/plain; charset=utf-8" });

      await patchLocalJob(userId, jobId, (rec) =>
        appendLogToRecord(
          {
            ...rec,
            status: "RUNNING",
            stage: "render",
            progress: Math.max(rec.progress, 88),
            srtPath: srtRel,
            postKitPath: postKitRel,
            script: currentScript,
          },
          {
            stage: "render",
            status: "RUNNING",
            level: "info",
            message: "Rendering Look, audio mix & Burmese subtitles via FFmpeg…",
          },
        ),
      );

      let outVideoRel: string | null = null;
      let thumbRel: string | null = null;
      let outputSeconds = Math.round(sourceDurationSec);
      let splitParts: RecapSplitPart[] = [];

      if (sourceAbsPath && job.sourceKind !== "AUDIO") {
        const recapClips =
          currentScript.recap && job.mode === "PRO"
            ? getOrderedRecapClips(currentScript.recap)
            : undefined;
        const estimatedDuration = Math.max(
          sourceDurationSec,
          currentScript.narrationSeconds ?? 0,
        );
        const sourceDuckVolume =
          look.originalAudio === "duck"
            ? job.mode === "DUBBING"
              ? "0.063"
              : DEFAULT_SOURCE_DUCK_VOLUME
            : undefined;

        const outRel = `jobs/${jobId}/out.mp4`;
        const partsRelDir = `jobs/${jobId}/parts`;
        const tRel = `jobs/${jobId}/thumb.jpg`;
        const renderWork =
          storage.driver === "r2" ? await createScopedTempDir("alice-local-ren-") : null;

        try {
          const narAbsPath = hasNarrationAudio
            ? await ensureLocalInputFile(narrationRel).catch(() => null)
            : null;
          const assAbsPath = await ensureLocalInputFile(assRel);
          const collageAssetAbsPath = async (assetPath: string | null | undefined) => {
            if (!assetPath || !assetPath.startsWith(`posters/${userId}/`) || assetPath.includes("..")) return null;
            return ensureLocalInputFile(assetPath).catch(() => null);
          };
          const collageTopAbsPath = await collageAssetAbsPath(look.fbPoster.topImagePath);
          const collageBottomAbsPath = await collageAssetAbsPath(look.fbPoster.bottomImagePath);
          const outVideoAbsPath = renderWork
            ? path.join(renderWork.dir, "out.mp4")
            : resolveSafeStoragePath(outRel);
          const partsDirAbsPath = renderWork
            ? path.join(renderWork.dir, "parts")
            : resolveSafeStoragePath(partsRelDir);
          const outThumbAbsPath = renderWork
            ? path.join(renderWork.dir, "thumb.jpg")
            : resolveSafeStoragePath(tRel);

          const rendered = await renderServerVideo({
            sourceAbsPath,
            narrationAbsPath: narAbsPath,
            assAbsPath,
            userId: "local-solo",
            assSegments: subSegments,
            lang: job.lang,
            outVideoAbsPath,
            look,
            dims,
            durationSeconds: estimatedDuration,
            sourceVideoSeconds: sourceDurationSec,
            narrationSeconds: currentScript.narrationSeconds ?? undefined,
            recapClips,
            collageTopAbsPath,
            collageBottomAbsPath,
            sourceDuckVolume,
            aiMock: false,
            signal: controller.signal,
          });

          splitParts = await splitVideoIntoParts({
            inputAbsPath: outVideoAbsPath,
            outDirAbsPath: partsDirAbsPath,
            relDir: partsRelDir,
            durationSeconds: rendered.seconds,
            segmentSeconds: resolveLookSplitSeconds(look),
            aiMock: false,
            signal: controller.signal,
          });

          await renderThumbnailJpeg({
            sourceAbsPath,
            outThumbAbsPath,
            seekSeconds: 0.5,
            aiMock: false,
            signal: controller.signal,
          }).catch(() => {});

          if (renderWork) {
            await storage.writeFileFromPath(outRel, outVideoAbsPath, { contentType: "video/mp4" });
            await storage.removePrefix(`${partsRelDir}/`).catch(() => 0);
            for (const part of splitParts) {
              await storage.writeFileFromPath(
                part.path,
                path.join(partsDirAbsPath, path.posix.basename(part.path)),
                { contentType: "video/mp4" },
              );
            }
            const thumbExists = await fs.stat(outThumbAbsPath).catch(() => null);
            if (thumbExists && thumbExists.size > 0) {
              await storage.writeFileFromPath(tRel, outThumbAbsPath, { contentType: "image/jpeg" });
            }
          }

          outVideoRel = outRel;
          outputSeconds = rendered.seconds;
          const thumbStat = await storage.stat(tRel).catch(() => null);
          if (thumbStat && thumbStat.size > 0) thumbRel = tRel;
        } finally {
          await renderWork?.cleanup().catch(() => {});
        }
      }

      if (job.sourceKind !== "AUDIO") {
        const outputStat = outVideoRel ? await storage.stat(outVideoRel).catch(() => null) : null;
        if (!outputStat || outputStat.size <= 0) {
          throw new ApiError("RENDER_FAILED", "Video job did not produce a non-empty MP4 output.");
        }
      }

      const finalScript: JobScriptData = {
        ...currentScript,
        splitParts: splitParts.length > 0 ? splitParts : undefined,
      };

      await patchLocalJob(userId, jobId, (rec) =>
        appendLogToRecord(
          {
            ...rec,
            status: "DONE",
            stage: "render",
            progress: 100,
            srtPath: srtRel,
            postKitPath: postKitRel,
            videoPath: outVideoRel,
            thumbPath: thumbRel,
            outputSeconds,
            engine: outVideoRel ? "ffmpeg-server" : "local-solo",
            renderPath: outVideoRel ? "server" : rec.renderPath,
            script: finalScript,
            finishedAt: new Date().toISOString(),
          },
          {
            stage: "render",
            status: "DONE",
            level: "ok",
            message: "Local Solo pipeline complete — ready to preview & download.",
          },
        ),
      );
    } catch (err) {
      if (controller.signal.aborted) return;
      const safeErrorMessage = sanitizeDiagnosticText(
        err instanceof Error ? err.message : "Local Solo pipeline execution failed.",
        500,
      );
      await patchLocalJob(userId, jobId, (rec) =>
        appendLogToRecord(
          {
            ...rec,
            status: "FAILED",
            errorCode: err instanceof ApiError ? err.code : "PIPELINE_FAILED",
            errorMessage: safeErrorMessage,
            finishedAt: new Date().toISOString(),
          },
          {
            stage: rec.stage ?? "render",
            status: "FAILED",
            level: "error",
            message: safeErrorMessage,
          },
        ),
      ).catch(() => {});
    } finally {
      activeControllers.delete(jobId);
      const t = activeTimers.get(jobId);
      if (t) {
        clearTimeout(t);
        activeTimers.delete(jobId);
      }
    }
  };

  const kickoffTimer = setTimeout(() => {
    activeTimers.delete(jobId);
    void run();
  }, 80);
  kickoffTimer.unref?.();
  activeTimers.set(jobId, kickoffTimer);
}

/** Test cleanup helper to abort background Local Solo pipeline timers/jobs. */
export function __abortAllLocalSoloJobsForTests(): void {
  for (const timer of activeTimers.values()) {
    clearTimeout(timer);
  }
  activeTimers.clear();
  for (const controller of activeControllers.values()) {
    controller.abort();
  }
  activeControllers.clear();
}
