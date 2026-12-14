import { env } from "@/lib/env";
import { computePipelineEta } from "@/lib/pipeline-progress";

export type PublicSplitPart = {
  index: number;
  seconds: number;
  bytes: number;
};

export type PublicJob = {
  id: string;
  mode: "AI" | "PRO" | "SUBTITLE" | "MANUAL" | "DUBBING";
  status: string;
  stage: string | null;
  progress: number;
  progressPct: number;
  elapsedSeconds: number;
  etaSeconds: number | null;
  errorCode: string | null;
  errorMessage: string | null;
  sourceKind: string;
  sourceName: string | null;
  sourceSize: number | null;
  sourceReceived: number;
  sourceSeconds: number | null;
  sourceUrl: string | null;
  sourceLang: string | null;
  lang: string;
  voiceId: string | null;
  fontId: string | null;
  look: unknown;
  creditsHeld: number;
  creditsCharged: number;
  engine: string | null;
  renderPath: string | null;
  outputSeconds: number | null;
  clipCount: number;
  splitParts: PublicSplitPart[];
  hasSrt: boolean;
  hasVideo: boolean;
  hasAudio: boolean;
  hasThumb: boolean;
  hasPostKit: boolean;
  hasScript?: boolean;
  isStalled?: boolean;
  expiresAt: Date | null;
  createdAt: Date;
  updatedAt?: Date | null;
  startedAt: Date | null;
  finishedAt: Date | null;
};

function extractClipCount(script: unknown): number {
  if (!script || typeof script !== "object") return 0;
  const keep = (script as { recap?: { keep?: unknown } }).recap?.keep;
  return Array.isArray(keep) ? keep.length : 0;
}

function extractPublicSplitParts(script: unknown): PublicSplitPart[] {
  if (!script || typeof script !== "object") return [];
  const raw = (script as { splitParts?: unknown }).splitParts;
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (p): p is { index: number; seconds: number; bytes: number } =>
        Boolean(p) &&
        typeof p === "object" &&
        typeof (p as { index?: unknown }).index === "number" &&
        typeof (p as { seconds?: unknown }).seconds === "number" &&
        typeof (p as { bytes?: unknown }).bytes === "number",
    )
    .map((p) => ({ index: p.index, seconds: p.seconds, bytes: p.bytes }));
}

export function toPublicJob(job: {
  id: string;
  mode: "AI" | "PRO" | "SUBTITLE" | "MANUAL" | "DUBBING";
  status: string;
  stage: string | null;
  progress: number;
  errorCode: string | null;
  errorMessage: string | null;
  sourceKind: string;
  sourceName: string | null;
  sourceSize: bigint | number | null;
  sourceReceived: bigint | number;
  sourceSeconds: number | null;
  sourceUrl: string | null;
  sourceLang: string | null;
  lang: string;
  voiceId: string | null;
  fontId: string | null;
  look: unknown;
  script?: unknown;
  creditsHeld: number;
  creditsCharged: number;
  engine: string | null;
  renderPath: string | null;
  outputSeconds: number | null;
  srtPath?: string | null;
  outputPath?: string | null;
  thumbPath?: string | null;
  postKitPath?: string | null;
  expiresAt: Date | null;
  createdAt: Date;
  updatedAt?: Date | null;
  startedAt: Date | null;
  finishedAt: Date | null;
}): PublicJob {
  const activeStallable = job.status === "QUEUED" || job.status === "RUNNING";
  const lastTouch =
    job.updatedAt?.getTime() ?? job.startedAt?.getTime() ?? job.createdAt.getTime();
  const isStalled = activeStallable && Date.now() - lastTouch >= 45_000;
  const progressPct = Math.max(
    0,
    Math.min(100, job.status === "DONE" ? 100 : Math.round(job.progress ?? 0)),
  );
  const startRef = (job.startedAt ?? job.createdAt).getTime();
  const endRef = job.finishedAt ? job.finishedAt.getTime() : Date.now();
  const elapsedSeconds = Math.max(0, Math.round((endRef - startRef) / 1000));
  const etaInfo = computePipelineEta({
    progressPct,
    elapsedSec: elapsedSeconds,
    sourceSeconds: job.sourceSeconds,
    status: job.status,
  });

  return {
    id: job.id,
    mode: job.mode,
    status: job.status,
    stage: job.stage,
    progress: job.progress,
    progressPct,
    elapsedSeconds,
    etaSeconds: etaInfo.remainingSeconds,
    errorCode: job.errorCode,
    errorMessage: job.errorMessage,
    sourceKind: job.sourceKind,
    sourceName: job.sourceName,
    sourceSize: job.sourceSize !== null ? Number(job.sourceSize) : null,
    sourceReceived: Number(job.sourceReceived),
    sourceSeconds: job.sourceSeconds,
    sourceUrl: job.sourceUrl,
    sourceLang: job.sourceLang,
    lang: job.lang,
    voiceId: job.voiceId,
    fontId: job.fontId,
    look: job.look,
    creditsHeld: job.creditsHeld,
    creditsCharged: job.creditsCharged,
    engine: job.engine,
    renderPath: job.renderPath,
    outputSeconds: job.outputSeconds,
    clipCount: extractClipCount(job.script),
    splitParts: extractPublicSplitParts(job.script),
    hasSrt: Boolean(job.srtPath),
    hasVideo: Boolean(job.outputPath),
    hasAudio: false,
    hasThumb: Boolean(job.thumbPath),
    hasPostKit: Boolean(job.postKitPath),
    isStalled,
    expiresAt: job.expiresAt,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt ?? job.createdAt,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
  };
}

export function maxUploadBytes(): number {
  return env().MAX_UPLOAD_MB * 1024 * 1024;
}

export function utcDayStart(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

export const ACTIVE_JOB_STATUSES = [
  "QUEUED",
  "AWAITING_VIDEO",
  "RUNNING",
  "AWAITING_TRANSLATION",
  "AWAITING_REVIEW",
  "AWAITING_BROWSER_RENDER",
] as const;

export const TERMINAL_JOB_STATUSES = ["DONE", "FAILED", "CANCELLED", "EXPIRED"] as const;
