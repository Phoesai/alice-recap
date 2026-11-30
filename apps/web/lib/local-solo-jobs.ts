import path from "node:path";
import { createAiRegistry, type AiRegistry } from "@alice/ai";
import { ApiError } from "@alice/core/errors";
import { DEFAULT_LOOK, lookSchema } from "@alice/core/look";
import {
  dubbingCuesToSegments,
  type DubbingCue,
  type JobStatus,
} from "@alice/core/pipeline";
import {
  defaultMediaTools,
  getEphemeralJobKeys,
  isNonRetryableError,
  PIPELINE_STAGE_ATTEMPTS,
  runStage,
  type JobScriptData,
  type LinkDownloadLogEntry,
  type MediaTools,
  type ParsedYtDlpProgress,
  type PipelineDeps,
  type PipelineStage,
} from "@alice/pipeline";
import { env } from "@/lib/env";
import { type PublicJob, type PublicSplitPart } from "@/lib/jobs";
import { computePipelineEta } from "@/lib/pipeline-progress";
import { randomToken } from "@/lib/session";
import { copySourcePrepToJob } from "@/lib/source-prep";
import { storage } from "@/lib/storage";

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
  /** Persisted ETA (seconds) computed from the real stage progress on each update. */
  etaSeconds?: number | null;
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
    etaSeconds: rec.etaSeconds ?? etaInfo.remainingSeconds,
    errorCode: rec.errorCode,
    errorMessage: rec.errorMessage,
    sourceKind: rec.sourceKind,
    sourceName: rec.sourceName,
    sourceSize: rec.sourceSize,
    sourceReceived: rec.sourceReceived,
    sourceSeconds: rec.sourceSeconds,
    sourceUrl: rec.sourceUrl,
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
    localSolo: true,
  };
}

async function writeJobRecord(rec: LocalSoloJobRecord): Promise<void> {
  const rel = localJobRelPath(rec.userId, rec.id);
  await storage.writeFile(rel, JSON.stringify(rec, null, 2), {
    contentType: "application/json; charset=utf-8",
  });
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
  const buf = await storage.readFile(rel).catch(() => null);
  if (!buf) return null;
  try {
    return JSON.parse(buf.toString("utf8")) as LocalSoloJobRecord;
  } catch {
    return null;
  }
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
    const buf = await storage.readFile(item.key).catch(() => null);
    if (!buf) continue;
    try {
      const parsed = JSON.parse(buf.toString("utf8")) as LocalSoloJobRecord;
      if (parsed && parsed.userId === userId) {
        if (opts?.status && parsed.status !== opts.status) continue;
        if (opts?.mode && parsed.mode !== opts.mode) continue;
        records.push(parsed);
      }
    } catch {
      // ignore corrupt file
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
  burmeseLexicon?: Array<{ from: string; to: string }>;
  keepNames?: string[];
  hasLocalBrowserFile?: boolean;
  preferServer?: boolean;
  preparedSourceId?: string | null;
  preparedMediaRel?: string | null;
  preparedBytes?: number | null;
}): Promise<LocalSoloJobRecord> {
  const jobId = `local_${randomToken(10)}`;
  const nowIso = new Date().toISOString();
  const isPrepared = Boolean(opts.preparedMediaRel && opts.preparedBytes != null);
  const hasDirectSource = isPrepared || opts.sourceKind === "LINK";
  const initialStatus = hasDirectSource ? "QUEUED" : "AWAITING_VIDEO";
  const initialStage = initialStatus === "QUEUED" ? "probe" : "upload";
  const sourcePath =
    isPrepared || opts.sourceKind !== "LINK" ? `jobs/${jobId}/source.bin` : null;

  const parsedLook = lookSchema.parse({
    ...(opts.look && typeof opts.look === "object" ? (opts.look as Record<string, unknown>) : DEFAULT_LOOK),
    ...(opts.dubbingVoices ? { dubbingVoices: opts.dubbingVoices } : {}),
  });

  const initialScript: JobScriptData = {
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
    etaSeconds: null,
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
  return withJobWriteLock(jobId, async () => {
    const cur = await readLocalSoloJob(userId, jobId);
    if (!cur) return null;
    const next = updater(cur);
    next.updatedAt = new Date().toISOString();
    await writeJobRecord(next);
    return next;
  });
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

  const kickoffTimer = setTimeout(() => {
    activeTimers.delete(jobId);
    void (async () => {
      try {
        await runLocalSoloPipeline(userId, jobId, controller.signal);
      } catch (err) {
        if (controller.signal.aborted) return;
        console.error(
          "[local-solo:pipeline]",
          jobId,
          err instanceof Error ? err.message : err,
        );
        const latest = await readLocalSoloJob(userId, jobId).catch(() => null);
        await markLocalSoloJobFailed(
          userId,
          jobId,
          (latest?.stage ?? "probe") as PipelineStage,
          err,
        ).catch(() => {});
      } finally {
        activeControllers.delete(jobId);
        const pending = activeTimers.get(jobId);
        if (pending) {
          clearTimeout(pending);
          activeTimers.delete(jobId);
        }
      }
    })();
  }, 80);
  kickoffTimer.unref?.();
  activeTimers.set(jobId, kickoffTimer);
}

// ─────────────────────────────────────────────────────────────────────────────
// Real DB-less Local Solo pipeline
//
// Local Solo jobs live in `.storage/local-jobs` and intentionally have no Prisma
// row, so `runJobPipeline` cannot be used directly. Instead we execute the exact
// same stage bodies from `packages/pipeline/src/runner.ts` (`runStage`) against a
// small JSON-backed Prisma-compatible adapter that persists every stage, progress,
// ETA, log and artifact path into the job record. The result is the real media
// pipeline (FFmpeg extract → STT → translate/recap → Edge TTS → ASS/SRT → FFmpeg
// burn-in + audio mix) with no fake sleeps and no raw-input copy shortcut.
// ─────────────────────────────────────────────────────────────────────────────

type LocalSoloDbJob = {
  id: string;
  userId: string;
  mode: string;
  status: string;
  stage: string | null;
  progress: number;
  sourceKind: string;
  sourceName: string | null;
  sourceSize: bigint | null;
  sourceSeconds: number | null;
  sourcePath: string | null;
  sourceUrl: string | null;
  sourceLang: string | null;
  lang: string;
  voiceId: string | null;
  fontId: string | null;
  look: unknown;
  script: JobScriptData | null;
  srtPath: string | null;
  outputPath: string | null;
  outputBytes: bigint | null;
  outputSha256: string | null;
  thumbPath: string | null;
  postKitPath: string | null;
  creditsHeld: number;
  creditsCharged: number;
  engine: string | null;
  renderPath: string | null;
  outputSeconds: number | null;
  expiresAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  startedAt: Date | null;
  finishedAt: Date | null;
  errorCode: string | null;
  errorMessage: string | null;
};

const LOCAL_SOLO_STOPPED_STATUSES = new Set(["DONE", "FAILED", "CANCELLED", "EXPIRED"]);

/** Errors that will not succeed on retry (missing keys, unsupported media, …). */
const LOCAL_SOLO_NON_RETRYABLE_CODES = new Set([
  "STT_FAILED",
  "TRANSLATE_UNREACHABLE",
  "TTS_FAILED",
  "GEMINI_KEY_NEEDED",
  "KEY_INVALID_GROQ",
  "KEY_INVALID_ASSEMBLYAI",
  "SOURCE_UNSUPPORTED",
  "SOURCE_NO_AUDIO",
  "SOURCE_TOO_LONG",
  "UPLOAD_INCOMPLETE",
  "LINK_UNREACHABLE",
  "LINK_IP_BLOCKED",
  "JOB_NOT_FOUND",
  "JOB_NOT_READY",
]);

function localRecordToDbJob(rec: LocalSoloJobRecord): LocalSoloDbJob {
  return {
    id: rec.id,
    userId: rec.userId,
    mode: rec.mode,
    status: rec.status,
    stage: rec.stage,
    progress: rec.progress,
    sourceKind: rec.sourceKind,
    sourceName: rec.sourceName,
    sourceSize:
      rec.sourceSize === null ? null : BigInt(Math.max(0, Math.round(rec.sourceSize))),
    sourceSeconds: rec.sourceSeconds,
    sourcePath: rec.sourcePath,
    sourceUrl: rec.sourceUrl,
    sourceLang: rec.sourceLang,
    lang: rec.lang,
    voiceId: rec.voiceId,
    fontId: rec.fontId,
    look: rec.look ?? DEFAULT_LOOK,
    script: rec.script,
    srtPath: rec.srtPath,
    outputPath: rec.videoPath,
    outputBytes: null,
    outputSha256: null,
    thumbPath: rec.thumbPath,
    postKitPath: rec.postKitPath,
    creditsHeld: rec.creditsHeld,
    creditsCharged: rec.creditsCharged,
    engine: rec.engine,
    renderPath: rec.renderPath,
    outputSeconds: rec.outputSeconds,
    expiresAt: rec.expiresAt ? new Date(rec.expiresAt) : null,
    createdAt: new Date(rec.createdAt),
    updatedAt: new Date(rec.updatedAt),
    startedAt: rec.startedAt ? new Date(rec.startedAt) : null,
    finishedAt: rec.finishedAt ? new Date(rec.finishedAt) : null,
    errorCode: rec.errorCode,
    errorMessage: rec.errorMessage,
  };
}

function asIsoOrUndefined(value: unknown): string | null | undefined {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") return value;
  if (value === null) return null;
  return undefined;
}

function applyDbJobUpdateToRecord(
  current: LocalSoloJobRecord,
  data: Record<string, unknown>,
): LocalSoloJobRecord {
  // Cancellation/expiry always win over an in-flight stage update.
  if (current.status === "CANCELLED" || current.status === "EXPIRED") return current;

  const next: LocalSoloJobRecord = { ...current };
  if (typeof data.status === "string") next.status = data.status;
  if (typeof data.stage === "string") next.stage = data.stage;
  else if (data.stage === null) next.stage = null;

  if (typeof data.progress === "number" && Number.isFinite(data.progress)) {
    const rounded = Math.max(0, Math.min(100, Math.round(data.progress)));
    const nextStatus = typeof data.status === "string" ? data.status : next.status;
    // Never let stage bookkeeping move the bar backwards; DONE always pins to 100.
    next.progress = nextStatus === "DONE" ? 100 : Math.max(current.progress, rounded);
  }

  const startedAt = asIsoOrUndefined(data.startedAt);
  if (startedAt !== undefined) next.startedAt = startedAt;
  const finishedAt = asIsoOrUndefined(data.finishedAt);
  if (finishedAt !== undefined) next.finishedAt = finishedAt;
  const expiresAt = asIsoOrUndefined(data.expiresAt);
  if (expiresAt !== undefined) next.expiresAt = expiresAt;

  if (data.srtPath === null || typeof data.srtPath === "string") next.srtPath = data.srtPath;
  if (data.postKitPath === null || typeof data.postKitPath === "string") {
    next.postKitPath = data.postKitPath;
  }
  if (data.thumbPath === null || typeof data.thumbPath === "string") next.thumbPath = data.thumbPath;
  if (data.outputPath === null || typeof data.outputPath === "string") {
    next.videoPath = data.outputPath;
  }
  if (data.renderPath === null || typeof data.renderPath === "string") {
    next.renderPath = data.renderPath;
  }
  if (data.engine === null || typeof data.engine === "string") next.engine = data.engine;
  if (data.sourcePath === null || typeof data.sourcePath === "string") {
    next.sourcePath = data.sourcePath;
  }
  if (data.sourceUrl === null || typeof data.sourceUrl === "string") {
    next.sourceUrl = data.sourceUrl;
  }
  if (data.sourceLang === null || typeof data.sourceLang === "string") {
    next.sourceLang = data.sourceLang;
  }
  if (data.lang === "my" || data.lang === "en") next.lang = data.lang;
  if (data.voiceId === null || typeof data.voiceId === "string") next.voiceId = data.voiceId;
  if (data.fontId === null || typeof data.fontId === "string") next.fontId = data.fontId;
  if (data.look !== undefined && data.look !== null) next.look = data.look;
  if (data.script !== undefined && data.script !== null && typeof data.script === "object") {
    next.script = data.script as JobScriptData;
  }
  if (typeof data.sourceSeconds === "number" && Number.isFinite(data.sourceSeconds)) {
    next.sourceSeconds = data.sourceSeconds;
  }
  if (typeof data.outputSeconds === "number" && Number.isFinite(data.outputSeconds)) {
    next.outputSeconds = data.outputSeconds;
  }
  if (typeof data.creditsHeld === "number") next.creditsHeld = data.creditsHeld;
  if (typeof data.creditsCharged === "number") next.creditsCharged = data.creditsCharged;

  const eta = computePipelineEta({
    progressPct: next.progress,
    elapsedSec: computeElapsedForRecord(next),
    sourceSeconds: next.sourceSeconds,
    status: next.status,
  });
  next.etaSeconds = eta.remainingSeconds;
  return next;
}

function createLocalSoloPipelineDb(
  userId: string,
  jobId: string,
): NonNullable<PipelineDeps["db"]> {
  const findJob = async (id: string): Promise<LocalSoloDbJob | null> => {
    const rec = await readLocalSoloJob(userId, id);
    return rec ? localRecordToDbJob(rec) : null;
  };

  const updateJob = async (
    id: string,
    data: Record<string, unknown>,
  ): Promise<LocalSoloDbJob | null> => {
    const rec = await patchLocalJob(userId, id, (cur) => applyDbJobUpdateToRecord(cur, data));
    return rec ? localRecordToDbJob(rec) : null;
  };

  const appendEvent = async (args?: { data?: Record<string, unknown> }): Promise<object> => {
    const data = args?.data ?? {};
    const rawLevel = data.level;
    const level =
      rawLevel === "warn" || rawLevel === "error" || rawLevel === "ok" ? rawLevel : "info";
    await patchLocalJob(userId, jobId, (rec) =>
      appendLogToRecord(rec, {
        stage: typeof data.stage === "string" ? data.stage : rec.stage,
        status: typeof data.status === "string" ? data.status : rec.status,
        level,
        message: typeof data.message === "string" ? data.message : null,
        ...(data.meta && typeof data.meta === "object"
          ? { meta: data.meta as Record<string, unknown> }
          : {}),
      }),
    ).catch(() => null);
    return {};
  };

  const soloUser = {
    id: userId,
    email: "local@localhost",
    name: "Local Solo Creator",
    avatarUrl: null,
    role: "ADMIN" as const,
    planId: "pro",
    credits: 999,
    banned: false,
    beta: false,
    locale: "en",
    emailVerified: null,
    prefs: null,
    dailyJobsDate: null,
    dailyJobsCount: 0,
    createdAt: new Date(0),
    updatedAt: new Date(0),
  };

  const db = {
    job: {
      findUnique: async (args: { where?: { id?: string } }) =>
        findJob(args?.where?.id ?? jobId),
      update: async (args: { where?: { id?: string }; data?: Record<string, unknown> }) => {
        const updated = await updateJob(args?.where?.id ?? jobId, args?.data ?? {});
        if (!updated) throw new ApiError("JOB_NOT_FOUND", "Job not found.");
        return updated;
      },
      updateMany: async (args: {
        where?: Record<string, unknown>;
        data?: Record<string, unknown>;
      }) => {
        const where = args?.where ?? {};
        const id = typeof where.id === "string" ? where.id : jobId;
        const rec = await readLocalSoloJob(userId, id);
        if (!rec) return { count: 0 };
        const whereStatus = where.status;
        if (typeof whereStatus === "string" && rec.status !== whereStatus) return { count: 0 };
        if (
          whereStatus &&
          typeof whereStatus === "object" &&
          Array.isArray((whereStatus as { notIn?: unknown }).notIn) &&
          ((whereStatus as { notIn: string[] }).notIn as string[]).includes(rec.status)
        ) {
          return { count: 0 };
        }
        await updateJob(id, args?.data ?? {});
        return { count: 1 };
      },
      count: async () => 0,
    },
    user: {
      findUnique: async (args: { where?: { id?: string } }) =>
        args?.where?.id === userId ? soloUser : null,
    },
    plan: {
      findUnique: async () => ({ id: "pro", maxLenMin: 180, perDay: null, manualOnly: false }),
    },
    userKey: { findMany: async () => [] },
    userMediaCookie: { findMany: async () => [] },
    userVoiceProfile: { findMany: async () => [] },
    ledgerEntry: {
      findMany: async () => [],
      create: async () => ({}),
    },
    jobEvent: { create: appendEvent },
    funnelEvent: { create: async () => ({}) },
  };

  const dbWithTx = {
    ...db,
    $transaction: async <T,>(fn: (tx: typeof db) => Promise<T>): Promise<T> => fn(db),
  };

  return dbWithTx as unknown as NonNullable<PipelineDeps["db"]>;
}

function readEnvApiKeys(provider: string): string[] {
  const rawValues = [
    process.env[`${provider}_API_KEYS`],
    process.env[`${provider}_API_KEY`],
    ...Array.from({ length: 10 }, (_, idx) => process.env[`${provider}_API_KEY_${idx + 1}`]),
  ];
  const keys: string[] = [];
  for (const raw of rawValues) {
    for (const part of (raw ?? "").split(/[,\n]/)) {
      const key = part.trim();
      if (key && !keys.includes(key)) keys.push(key);
    }
  }
  return keys;
}

/**
 * Builds the AI registry for a Local Solo job: `localByokKeys` (registered in-process
 * by the route) take priority, configured server env keys stay as fallbacks, and
 * `AI_MOCK=true` keeps every provider stubbed for tests/offline dev.
 */
function createLocalSoloAiRegistry(jobId: string, aiMock: boolean): AiRegistry {
  const byok = getEphemeralJobKeys(jobId) ?? {};
  const dedupe = (values: Array<string | undefined>): string[] => [
    ...new Set(values.filter((v): v is string => Boolean(v && v.trim())).map((v) => v.trim())),
  ];
  const groqKeys = dedupe([byok.groq, ...readEnvApiKeys("GROQ")]);
  const geminiKeys = dedupe([byok.gemini, ...readEnvApiKeys("GEMINI")]);
  const openaiKey = byok.openai?.trim() || process.env.OPENAI_API_KEY?.trim() || "";
  const openrouterKey =
    byok.openrouter?.trim() || process.env.OPENROUTER_API_KEY?.trim() || "";
  const assemblyKey =
    byok.assemblyai?.trim() || process.env.ASSEMBLYAI_API_KEY?.trim() || "";
  const deepseekKey = process.env.DEEPSEEK_API_KEY?.trim() || "";

  return createAiRegistry({
    aiMock,
    ...(groqKeys.length > 0 ? { groqApiKeys: groqKeys } : {}),
    ...(geminiKeys.length > 0 ? { geminiApiKeys: geminiKeys } : {}),
    ...(openaiKey ? { openaiApiKey: openaiKey } : {}),
    ...(openrouterKey ? { openrouterApiKey: openrouterKey } : {}),
    ...(assemblyKey ? { assemblyAiApiKey: assemblyKey } : {}),
    ...(deepseekKey ? { deepseekApiKey: deepseekKey } : {}),
  });
}

function isNonRetryableLocalSoloError(err: unknown): boolean {
  if (err instanceof DOMException && err.name === "AbortError") return true;
  if (err instanceof ApiError) {
    return (
      LOCAL_SOLO_NON_RETRYABLE_CODES.has(err.code) || isNonRetryableError(err)
    );
  }
  return isNonRetryableError(err);
}

async function markLocalSoloJobFailed(
  userId: string,
  jobId: string,
  stage: PipelineStage,
  err: unknown,
): Promise<void> {
  if (err instanceof DOMException && err.name === "AbortError") return;
  const code = err instanceof ApiError ? err.code : "LOCAL_SOLO_PIPELINE_FAILED";
  const message =
    err instanceof Error && err.message.trim()
      ? err.message.trim()
      : "Local Solo pipeline failed.";

  await patchLocalJob(userId, jobId, (rec) => {
    if (LOCAL_SOLO_STOPPED_STATUSES.has(rec.status) && rec.status !== "FAILED") return rec;
    return appendLogToRecord(
      {
        ...rec,
        status: "FAILED",
        stage,
        errorCode: code,
        errorMessage: message.slice(0, 500),
        etaSeconds: null,
        finishedAt: new Date().toISOString(),
      },
      {
        stage,
        status: "FAILED",
        level: "error",
        message: message.slice(0, 500),
      },
    );
  }).catch(() => null);
}

function stalledStageMessage(status: JobStatus): string {
  if (status === "AWAITING_TRANSLATION") {
    return "MANUAL mode needs a translated script from Step 2 (or MANUAL translation) before Local Solo can render it.";
  }
  if (status === "AWAITING_REVIEW") {
    return "Local Solo does not pause for script review — the recap script could not be auto-approved.";
  }
  if (status === "AWAITING_BROWSER_RENDER") {
    return "Local Solo renders on the server, but this source has no video stream it can burn subtitles into.";
  }
  return `Local Solo pipeline stopped unexpectedly at status ${status}.`;
}

async function bumpLocalSoloProgress(
  userId: string,
  jobId: string,
  progressPct: number,
): Promise<void> {
  const target = Math.max(0, Math.min(100, Math.round(progressPct)));
  await patchLocalJob(userId, jobId, (rec) => {
    if (LOCAL_SOLO_STOPPED_STATUSES.has(rec.status)) return rec;
    const next: LocalSoloJobRecord = { ...rec, progress: Math.max(rec.progress, target) };
    const eta = computePipelineEta({
      progressPct: next.progress,
      elapsedSec: computeElapsedForRecord(next),
      sourceSeconds: next.sourceSeconds,
      status: next.status,
    });
    next.etaSeconds = eta.remainingSeconds;
    return next;
  }).catch(() => null);
}

/**
 * Wraps the shared media tools so real yt-dlp download telemetry (and its progress
 * percentage) lands in the local job log/record while a Local Solo source downloads.
 */
function createLocalSoloMediaTools(userId: string, jobId: string): MediaTools {
  return {
    ...defaultMediaTools,
    downloadLink: async (opts) => {
      const forwardLog = (entry: LinkDownloadLogEntry) => {
        void patchLocalJob(userId, jobId, (rec) =>
          appendLogToRecord(rec, {
            stage: "probe",
            status: "RUNNING",
            level: entry.level,
            message: entry.detail,
          }),
        ).catch(() => null);
        opts.onLog?.(entry);
      };
      const forwardProgress = (progress: ParsedYtDlpProgress) => {
        // Downloading is the bulk of the 3% weighted "probe" stage.
        void bumpLocalSoloProgress(userId, jobId, 1 + progress.percent * 0.02);
        opts.onProgress?.(progress);
      };
      return defaultMediaTools.downloadLink({
        ...opts,
        onLog: forwardLog,
        onProgress: forwardProgress,
      });
    },
  };
}

async function runLocalSoloPipeline(
  userId: string,
  jobId: string,
  signal: AbortSignal,
): Promise<void> {
  const cfg = env();
  const aiMock = cfg.AI_MOCK;
  const initial = await readLocalSoloJob(userId, jobId);
  if (!initial || LOCAL_SOLO_STOPPED_STATUSES.has(initial.status)) return;

  const ai = createLocalSoloAiRegistry(jobId, aiMock);
  const db = createLocalSoloPipelineDb(userId, jobId);
  const deps: PipelineDeps = {
    db,
    ai,
    media: createLocalSoloMediaTools(userId, jobId),
    store: storage,
    aiMock,
    userKeysResolver: async () => ({ ...getEphemeralJobKeys(jobId) }),
  };

  // Local Solo is a one-click server-side run: no review pause and no browser render hand-off.
  // MANUAL jobs are only auto-rendered when Step 2 already produced a translated script.
  await patchLocalJob(userId, jobId, (rec) => ({
    ...rec,
    status: "RUNNING",
    stage: "probe",
    progress: Math.max(rec.progress, 1),
    startedAt: rec.startedAt ?? new Date().toISOString(),
    etaSeconds: null,
    script: {
      ...(rec.script ?? {}),
      reviewed: true,
      preferServerRender: true,
      ...(rec.mode === "MANUAL" ? { manualAutoRender: true } : {}),
    },
  }));

  await patchLocalJob(userId, jobId, (rec) =>
    appendLogToRecord(rec, {
      stage: "probe",
      status: "RUNNING",
      level: "info",
      message: aiMock
        ? "Local Solo pipeline started (AI_MOCK=true — STT/TTS/translate providers stubbed)."
        : "Local Solo pipeline started — extract audio, transcribe, translate, synthesize voice, render MP4.",
    }),
  );

  let stage: PipelineStage = "probe";
  for (;;) {
    if (signal.aborted) return;
    const current = await readLocalSoloJob(userId, jobId);
    if (!current || LOCAL_SOLO_STOPPED_STATUSES.has(current.status)) return;

    const attempts = Math.max(1, PIPELINE_STAGE_ATTEMPTS[stage]);
    let outcome: { nextStage: PipelineStage | null; status: JobStatus } | null = null;
    let lastError: unknown = null;

    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        outcome = await runStage(stage, jobId, { signal, deps });
        lastError = null;
        break;
      } catch (err) {
        lastError = err;
        if (signal.aborted) return;
        if (err instanceof DOMException && err.name === "AbortError") return;
        if (attempt >= attempts || isNonRetryableLocalSoloError(err)) break;
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 250 * attempt);
          timer.unref?.();
        });
      }
    }

    if (!outcome) {
      if (lastError) await markLocalSoloJobFailed(userId, jobId, stage, lastError);
      return;
    }
    if (outcome.status === "CANCELLED") return;
    if (outcome.nextStage) {
      stage = outcome.nextStage;
      continue;
    }
    if (outcome.status === "DONE") return;

    await markLocalSoloJobFailed(
      userId,
      jobId,
      stage,
      new ApiError("INTERNAL", stalledStageMessage(outcome.status)),
    );
    return;
  }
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
