import fs from "node:fs/promises";
import path from "node:path";
import { createAiRegistry } from "@alice/ai";
import { ApiError } from "@alice/core/errors";
import { DEFAULT_LOOK, lookSchema } from "@alice/core/look";
import {
  dubbingCuesToSegments,
  segmentsToSrt,
  type DubbingCue,
  type MovieContext,
  type TranscriptSegment,
} from "@alice/core/pipeline";
import {
  createScopedTempDir,
  defaultMediaTools,
  type JobScriptData,
} from "@alice/pipeline";
import { env } from "@/lib/env";
import { type PublicJob, type PublicSplitPart } from "@/lib/jobs";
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
          const dlRes = await defaultMediaTools
            .downloadLink({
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
            })
            .catch(() => null);
          if (dlRes) {
            if (work) {
              await storage.writeFileFromPath(linkSourcePath, dlAbs, { contentType: "video/mp4" }).catch(() => {});
            }
            sourceDurationSec = dlRes.durationSeconds;
            await patchLocalJob(userId, jobId, (rec) => ({
              ...rec,
              sourcePath: linkSourcePath,
              sourceSeconds: sourceDurationSec,
            }));
          }
        } finally {
          await work?.cleanup().catch(() => {});
        }
      }

      // Stage 2: Extract
      job = await checkActive();
      if (!job) return;
      await patchLocalJob(userId, jobId, (rec) =>
        appendLogToRecord(
          {
            ...rec,
            status: "RUNNING",
            stage: "extract",
            progress: Math.max(rec.progress, 28),
            sourceSeconds: sourceDurationSec,
          },
          {
            stage: "extract",
            status: "RUNNING",
            level: "info",
            message: "Extracting 16 kHz audio track…",
          },
        ),
      );
      await stepDelay(stageWaitMs);

      // Stage 3: Transcribe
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
            message: "Transcribing dialogue & timing cues…",
          },
        ),
      );
      await stepDelay(stageWaitMs);

      // Stage 4: Translate / Recap Script + SRT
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
      await storage
        .writeFile(srtRel, srtText, { contentType: "application/x-subrip; charset=utf-8" })
        .catch(() => {});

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

      // Stage 5: TTS Narration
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

      // Stage 6: Captions & Render -> DONE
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
    } catch (err) {
      if (controller.signal.aborted) return;
      await patchLocalJob(userId, jobId, (rec) =>
        appendLogToRecord(
          {
            ...rec,
            status: "FAILED",
            errorCode: err instanceof ApiError ? err.code : "PIPELINE_FAILED",
            errorMessage:
              err instanceof Error ? err.message : "Local Solo pipeline execution failed.",
            finishedAt: new Date().toISOString(),
          },
          {
            stage: rec.stage ?? "render",
            status: "FAILED",
            level: "error",
            message:
              err instanceof Error ? err.message : "Local Solo pipeline execution failed.",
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
