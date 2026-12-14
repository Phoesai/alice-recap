import fs from "node:fs/promises";
import path from "node:path";
import { ApiError } from "@alice/core/errors";
import {
  canonicalizeMediaUrl,
  detectMediaFormat,
  isAllowedSourceUrl,
  sanitizeDiagnosticText,
  type LinkDownloadLogEntry,
} from "@alice/core/upload";
import {
  createScopedTempDir,
  DEFAULT_BROWSER_USER_AGENT,
  DEFAULT_TIKTOK_FALLBACK_API_URL,
  detectLinkPlatform,
  defaultMediaTools,
  isAllowedTikTokStreamUrl,
  maxLinkDownloadBytes,
  parseYtDlpProgressLine,
  probeLinkMeta,
  resolvePlatformEnvCookies,
  resolveShortMediaUrl,
  type LinkMeta,
  type ParsedYtDlpProgress,
} from "@alice/pipeline";
import { isSafeExternalHttpUrl } from "@alice/core/upload";
import { downloadPureHttpStream, resolvePureHttpStream } from "@/lib/pure-http-resolver";
import { randomToken } from "@/lib/session";
import { readUserSourceCookies } from "@/lib/source-cookies";
import { resolveSafeStoragePath, storage } from "@/lib/storage";
import { resolveEffectiveStreamResolverConfig } from "@/lib/stream-resolver-config";

export const LINK_SOURCE_ID_RE = /^src_[A-Za-z0-9_-]{8,64}$/;
const SAFE_USER_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

function isCloudflareWorkerRuntime(): boolean {
  return (
    typeof (globalThis as typeof globalThis & { WebSocketPair?: unknown }).WebSocketPair !== "undefined" ||
    (typeof navigator !== "undefined" && navigator.userAgent === "Cloudflare-Workers") ||
    process.env.CF_PAGES === "1" ||
    process.env.CLOUDFLARE === "1"
  );
}

export type LinkSourceStatus =
  | "UPLOADING"
  | "DOWNLOADING"
  | "READY"
  | "FAILED"
  | "CANCELLED";

export type LinkSourceRecord = {
  sourceId: string;
  userId: string;
  kind?: "LINK" | "UPLOAD";
  sourceKind?: "VIDEO" | "AUDIO";
  url: string;
  platform: LinkMeta["platform"] | "Upload";
  title: string | null;
  status: LinkSourceStatus;
  durationSeconds: number | null;
  bytes: number | null;
  totalBytes?: number | null;
  receivedBytes?: number | null;
  uploadedRanges?: Array<[number, number]>;
  lastModified?: number | null;
  format: string | null;
  errorCode: string | null;
  errorReason?: string | null;
  errorMessage: string | null;
  downloadPercent?: number | null;
  downloadSpeed?: string | null;
  downloadEta?: string | null;
  elapsedSeconds?: number | null;
  logs?: LinkDownloadLogEntry[];
  createdAt: string;
  updatedAt: string;
};

export type PublicSourceRecord = {
  sourceId: string;
  kind: "LINK" | "UPLOAD";
  sourceKind: "VIDEO" | "AUDIO";
  status: LinkSourceStatus;
  platform: LinkMeta["platform"] | "Upload";
  title: string | null;
  url: string;
  durationSeconds: number | null;
  bytes: number | null;
  totalBytes: number | null;
  receivedBytes: number;
  uploadedRanges: Array<[number, number]>;
  format: string | null;
  errorCode: string | null;
  errorReason: string | null;
  errorMessage: string | null;
  downloadPercent: number | null;
  downloadSpeed: string | null;
  downloadEta: string | null;
  elapsedSeconds: number;
  logs: LinkDownloadLogEntry[];
  createdAt: string;
  updatedAt: string;
};

function computeElapsedSinceIso(iso: string | undefined): number {
  if (!iso) return 0;
  const startedMs = Date.parse(iso);
  if (Number.isNaN(startedMs)) return 0;
  return Math.max(0, Math.round((Date.now() - startedMs) / 1000));
}

export function roundProgressPercent(pct: number): number {
  if (!Number.isFinite(pct)) return 0;
  return Math.max(0, Math.min(100, Math.round(pct * 10) / 10));
}

export function toPublicSourceRecord(s: LinkSourceRecord): PublicSourceRecord {
  const derivedPercent =
    typeof s.downloadPercent === "number" && Number.isFinite(s.downloadPercent)
      ? roundProgressPercent(s.downloadPercent)
      : s.status === "READY"
        ? 100
        : s.kind === "UPLOAD" && s.totalBytes && s.totalBytes > 0
          ? Math.min(100, Math.round(((s.receivedBytes ?? 0) / s.totalBytes) * 1000) / 10)
          : s.status === "DOWNLOADING"
            ? 0
            : null;
  const elapsedSeconds =
    s.status === "DOWNLOADING" || s.status === "UPLOADING"
      ? computeElapsedSinceIso(s.createdAt)
      : typeof s.elapsedSeconds === "number" && Number.isFinite(s.elapsedSeconds)
        ? Math.max(0, Math.round(s.elapsedSeconds))
        : computeElapsedSinceIso(s.createdAt);

  return {
    sourceId: s.sourceId,
    kind: s.kind ?? "LINK",
    sourceKind: s.sourceKind ?? "VIDEO",
    status: s.status,
    platform: s.platform,
    title: s.title,
    url: s.url,
    durationSeconds: s.durationSeconds,
    bytes: s.bytes,
    totalBytes: s.totalBytes ?? s.bytes,
    receivedBytes: s.receivedBytes ?? s.bytes ?? 0,
    uploadedRanges: s.uploadedRanges ?? [],
    format: s.format,
    errorCode: s.errorCode,
    errorReason: s.errorReason ?? null,
    errorMessage: s.errorMessage,
    downloadPercent: derivedPercent,
    downloadSpeed: s.downloadSpeed ?? null,
    downloadEta: s.downloadEta ?? (s.status === "READY" ? "00:00" : null),
    elapsedSeconds,
    logs: s.logs ?? [],
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
  };
}

const activeDownloadsByUser = new Map<string, number>();
const MAX_QUEUED_LINK_DOWNLOADS = 4;
let queuedLinkDownloads = 0;
let linkDownloadTail: Promise<void> = Promise.resolve();
const activeLinkControllers = new Map<
  string,
  { userId: string; controller: AbortController; markCancelled: () => void }
>();
const sourceWriteTail = new Map<string, Promise<unknown>>();

function withSourceWriteLock<T>(sourceId: string, fn: () => Promise<T>): Promise<T> {
  const prev = sourceWriteTail.get(sourceId) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  const tracked = next.catch(() => {});
  sourceWriteTail.set(sourceId, tracked);
  void tracked.finally(() => {
    if (sourceWriteTail.get(sourceId) === tracked) {
      sourceWriteTail.delete(sourceId);
    }
  });
  return next;
}

export function mergeRanges(
  existing: Array<[number, number]>,
  added: [number, number],
): Array<[number, number]> {
  if (added[1] <= added[0]) return existing;
  const all = [...existing, added].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const out: Array<[number, number]> = [];
  for (const [s, e] of all) {
    if (e <= s) continue;
    const prev = out[out.length - 1];
    if (!prev || s > prev[1]) {
      out.push([s, e]);
    } else if (e > prev[1]) {
      prev[1] = e;
    }
  }
  return out;
}

export function rangesTotalBytes(ranges: Array<[number, number]> | undefined): number {
  if (!ranges || ranges.length === 0) return 0;
  let sum = 0;
  for (const [s, e] of ranges) {
    if (e > s) sum += e - s;
  }
  return sum;
}

export function assertValidSourceId(sourceId: string): string {
  if (!LINK_SOURCE_ID_RE.test(sourceId)) {
    throw new ApiError("NOT_FOUND", "Source not found.");
  }
  return sourceId;
}

export function sourceRelPaths(userId: string, sourceId: string) {
  if (!SAFE_USER_ID_RE.test(userId)) {
    throw new ApiError("AUTH_REQUIRED", "Invalid user context.");
  }
  assertValidSourceId(sourceId);
  const metaRel = path.posix.join("sources", userId, `${sourceId}.json`);
  const mediaRel = path.posix.join("sources", userId, `${sourceId}.mp4`);
  return {
    metaRel,
    mediaRel,
    metaAbs: resolveSafeStoragePath(metaRel),
    mediaAbs: resolveSafeStoragePath(mediaRel),
  };
}

function sourceChunkPrefix(userId: string, sourceId: string): string {
  return path.posix.join("sources", userId, ".chunks", sourceId) + "/";
}

async function writeMeta(metaRel: string, record: LinkSourceRecord): Promise<void> {
  const serialized = JSON.stringify(record);
  if (!isCloudflareWorkerRuntime() && storage.driver === "local") {
    // A direct writeFile truncates the existing JSON before writing its replacement.
    // A poll that lands during that window can mistake the partial record for a
    // missing source (404). Rename a fully-written sibling into place instead.
    const metaAbs = resolveSafeStoragePath(metaRel);
    const tempAbs = `${metaAbs}.${randomToken(10)}.tmp`;
    await fs.mkdir(path.dirname(metaAbs), { recursive: true });
    try {
      await fs.writeFile(tempAbs, serialized, "utf8");
      await fs.rename(tempAbs, metaAbs);
    } finally {
      await fs.rm(tempAbs, { force: true }).catch(() => {});
    }
    return;
  }

  await storage.writeFile(metaRel, serialized, {
    contentType: "application/json; charset=utf-8",
  });
}

export async function readLinkSource(userId: string, sourceId: string): Promise<LinkSourceRecord> {
  const { metaRel, mediaRel } = sourceRelPaths(userId, sourceId);
  const raw = await storage
    .readFile(metaRel)
    .then((b) => b.toString("utf8"))
    .catch(() => null);
  if (!raw) {
    throw new ApiError("NOT_FOUND", "Source not found.");
  }
  let parsed: LinkSourceRecord;
  try {
    parsed = JSON.parse(raw) as LinkSourceRecord;
  } catch {
    throw new ApiError("NOT_FOUND", "Source metadata corrupt.");
  }
  if (parsed.userId !== userId || parsed.sourceId !== sourceId) {
    throw new ApiError("NOT_FOUND", "Source not found.");
  }
  const ageMs = Date.now() - Date.parse(parsed.updatedAt || parsed.createdAt);
  const staleWorker = Number.isFinite(ageMs) && ageMs > 60_000;
  const hasActiveLinkWorker = activeLinkControllers.get(sourceId)?.userId === userId;
  const uploadLooksComplete =
    parsed.status === "UPLOADING" &&
    parsed.totalBytes != null &&
    (await storage.stat(mediaRel).catch(() => null))?.size === parsed.totalBytes;
  if (
    staleWorker &&
    !hasActiveLinkWorker &&
    ((parsed.kind ?? "LINK") === "LINK" && parsed.status === "DOWNLOADING" ||
      (parsed.kind === "UPLOAD" && parsed.status === "UPLOADING" && !uploadLooksComplete))
  ) {
    parsed = {
      ...parsed,
      status: "FAILED",
      errorCode: "WORKER_INTERRUPTED",
      errorReason: "WORKER_INTERRUPTED",
      errorMessage: "Download interrupted by server restart. Click Retry or use Upload file.",
      updatedAt: new Date().toISOString(),
      logs: [
        ...(parsed.logs ?? []),
        {
          ts: new Date().toISOString(),
          level: "error" as const,
          step: "error",
          detail: "Download interrupted by server restart. Click Retry or use Upload file.",
        },
      ].slice(-120),
    };
    await writeMeta(metaRel, parsed);
  }
  if (parsed.status === "UPLOADING") {
    if (Array.isArray(parsed.uploadedRanges)) {
      parsed.receivedBytes = rangesTotalBytes(parsed.uploadedRanges);
    } else {
      const st = await storage.stat(mediaRel).catch(() => null);
      const sz = st?.size ?? 0;
      parsed.receivedBytes = sz;
      parsed.uploadedRanges = sz > 0 ? [[0, sz]] : [];
    }
  }
  return parsed;
}

export function sourceAudioRelPath(userId: string, sourceId: string): string {
  sourceRelPaths(userId, sourceId);
  return path.posix.join("sources", userId, `${sourceId}.audio.wav`);
}

export function getLinkSourceMediaAbsPath(userId: string, sourceId: string): {
  mediaRel: string;
  mediaAbs: string;
  metaAbs: string;
} {
  const paths = sourceRelPaths(userId, sourceId);
  return {
    mediaRel: paths.mediaRel,
    mediaAbs: paths.mediaAbs,
    metaAbs: paths.metaAbs,
  };
}

export async function deleteLinkSource(userId: string, sourceId: string): Promise<void> {
  assertValidSourceId(sourceId);
  if (!SAFE_USER_ID_RE.test(userId)) {
    throw new ApiError("AUTH_REQUIRED", "Invalid user context.");
  }
  const active = activeLinkControllers.get(sourceId);
  if (active && active.userId === userId) {
    active.markCancelled();
    active.controller.abort();
    activeLinkControllers.delete(sourceId);
  }
  await Promise.all([
    storage.removePrefix(path.posix.join("sources", userId, `${sourceId}.`)).catch(() => 0),
    storage.removePrefix(sourceChunkPrefix(userId, sourceId)).catch(() => 0),
  ]);
}

async function pruneOldUserLinkSources(userId: string): Promise<void> {
  if (!SAFE_USER_ID_RE.test(userId)) return;
  const items = await storage.list(path.posix.join("sources", userId) + "/").catch(() => []);
  const cutoff = Date.now() - 24 * 60 * 60 * 1000;
  for (const item of items) {
    if (item.lastModified.getTime() < cutoff) {
      await storage.remove(item.key).catch(() => {});
    }
  }
}

export async function listUserSources(userId: string): Promise<LinkSourceRecord[]> {
  if (!SAFE_USER_ID_RE.test(userId)) return [];
  const prefix = path.posix.join("sources", userId) + "/";
  const items = await storage.list(prefix).catch(() => []);
  const seen = new Set<string>();
  const out: LinkSourceRecord[] = [];
  for (const item of items) {
    const rest = item.key.slice(prefix.length);
    if (!rest || rest.includes("/") || !rest.endsWith(".json")) continue;
    const sourceId = rest.slice(0, -5);
    if (!LINK_SOURCE_ID_RE.test(sourceId) || seen.has(sourceId)) continue;
    seen.add(sourceId);
    try {
      const rec = await readLinkSource(userId, sourceId);
      if (rec.status === "READY") {
        const { mediaRel } = sourceRelPaths(userId, sourceId);
        const st = await storage.stat(mediaRel).catch(() => null);
        if (!st || st.size <= 0) {
          await deleteLinkSource(userId, sourceId);
          continue;
        }
      }
      out.push(rec);
    } catch {
      // ignore corrupt entries
    }
  }
  out.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  return out;
}

export async function initUploadSource(opts: {
  userId: string;
  fileName: string;
  size: number;
  lastModified?: number | null;
  sourceKind: "VIDEO" | "AUDIO";
  durationSeconds?: number | null;
  /** Start a distinct chunk-upload session after a failed presigned PUT. */
  forceNewSession?: boolean;
}): Promise<LinkSourceRecord> {
  const existing = opts.forceNewSession ? [] : await listUserSources(opts.userId);
  const match = existing.find(
    (s) =>
      s.kind === "UPLOAD" &&
      (s.status === "UPLOADING" || s.status === "READY") &&
      s.title === opts.fileName &&
      s.totalBytes === opts.size &&
      (opts.lastModified == null || s.lastModified == null || s.lastModified === opts.lastModified) &&
      (s.sourceKind ?? "VIDEO") === opts.sourceKind,
  );
  if (match) {
    const { mediaRel, mediaAbs, metaRel } = sourceRelPaths(opts.userId, match.sourceId);
    const st = await storage.stat(mediaRel).catch(() => null);
    const chunkItems =
      !st && storage.driver === "r2"
        ? await storage.list(sourceChunkPrefix(opts.userId, match.sourceId)).catch(() => [])
        : [];
    if (!st && chunkItems.length === 0) {
      if (storage.driver !== "r2") {
        await fs.mkdir(path.dirname(mediaAbs), { recursive: true });
        const fh = await fs.open(mediaAbs, "w");
        await fh.close().catch(() => {});
      }
      const reset: LinkSourceRecord = {
        ...match,
        status: "UPLOADING",
        bytes: null,
        receivedBytes: 0,
        uploadedRanges: [],
        updatedAt: new Date().toISOString(),
      };
      await writeMeta(metaRel, reset);
      return reset;
    }

    const ranges = Array.isArray(match.uploadedRanges) && match.uploadedRanges.length > 0
      ? match.uploadedRanges
      : st && st.size > 0
        ? ([[0, st.size]] as Array<[number, number]>)
        : [];
    const received = rangesTotalBytes(ranges);
    const complete =
      Boolean(st && st.size === opts.size) &&
      ranges.length === 1 &&
      ranges[0]![0] === 0 &&
      ranges[0]![1] === opts.size;

    if (complete && match.status !== "READY") {
      const mediaKind = match.sourceKind === "AUDIO" ? "AUDIO" : "VIDEO";
      let verifiedFormat = match.format;
      if (!verifiedFormat) {
        const headBuf = await storage.readRange(mediaRel, 0, 64).catch(() => Buffer.alloc(0));
        verifiedFormat = detectMediaFormat(headBuf, mediaKind);
      }
      if (verifiedFormat) {
        const ready: LinkSourceRecord = {
          ...match,
          status: "READY",
          bytes: opts.size,
          receivedBytes: opts.size,
          uploadedRanges: ranges,
          format: verifiedFormat,
          updatedAt: new Date().toISOString(),
        };
        await writeMeta(metaRel, ready);
        return ready;
      }
      // Corrupt/unverified object sitting at mediaRel — reset cleanly so fresh upload proceeds
      await storage.remove(mediaRel).catch(() => {});
      const resetUnverified: LinkSourceRecord = {
        ...match,
        status: "UPLOADING",
        bytes: null,
        receivedBytes: 0,
        uploadedRanges: [],
        format: null,
        updatedAt: new Date().toISOString(),
      };
      await writeMeta(metaRel, resetUnverified);
      return resetUnverified;
    }
    return {
      ...match,
      uploadedRanges: ranges,
      receivedBytes: received,
    };
  }

  const sourceId = `src_${randomToken(10)}`;
  const { metaRel, mediaAbs } = sourceRelPaths(opts.userId, sourceId);
  if (storage.driver !== "r2") {
    await fs.mkdir(path.dirname(mediaAbs), { recursive: true });
    const fh = await fs.open(mediaAbs, "w");
    await fh.close().catch(() => {});
  }

  const now = new Date().toISOString();
  const initial: LinkSourceRecord = {
    sourceId,
    userId: opts.userId,
    kind: "UPLOAD",
    sourceKind: opts.sourceKind,
    url: "",
    platform: "Upload",
    title: opts.fileName,
    status: "UPLOADING",
    durationSeconds: opts.durationSeconds ?? null,
    bytes: null,
    totalBytes: opts.size,
    receivedBytes: 0,
    uploadedRanges: [],
    lastModified: opts.lastModified ?? null,
    format: null,
    errorCode: null,
    errorMessage: null,
    createdAt: now,
    updatedAt: now,
  };
  await writeMeta(metaRel, initial);
  pruneOldUserLinkSources(opts.userId).catch(() => {});
  return initial;
}

export async function appendUploadSourceChunk(opts: {
  userId: string;
  sourceId: string;
  offset: number;
  chunk: Buffer;
  maxUploadBytes: number;
}): Promise<
  | { conflict: true; received: number }
  | { conflict: false; received: number; status: LinkSourceStatus; record: LinkSourceRecord }
> {
  const initialRecord = await readLinkSource(opts.userId, opts.sourceId);
  if (initialRecord.kind !== "UPLOAD" || initialRecord.status !== "UPLOADING") {
    throw new ApiError("JOB_NOT_READY", "This source is not accepting file chunks.");
  }

  const nextEnd = opts.offset + opts.chunk.length;
  if (nextEnd > opts.maxUploadBytes) {
    throw new ApiError("UPLOAD_SIZE_EXCEEDED", "The file is larger than the limit.");
  }
  if (initialRecord.totalBytes && nextEnd > initialRecord.totalBytes) {
    throw new ApiError("UPLOAD_SIZE_EXCEEDED", "Upload exceeds declared file size.");
  }

  const mediaKind = initialRecord.sourceKind === "AUDIO" ? "AUDIO" : "VIDEO";
  let detectedFormatFromHead: string | null = null;
  if (opts.offset === 0) {
    const fmt = detectMediaFormat(opts.chunk, mediaKind);
    if (!fmt) {
      throw new ApiError(
        "SOURCE_UNSUPPORTED",
        "This file type is not supported. Use MP4, MOV, MKV or WebM.",
      );
    }
    detectedFormatFromHead = fmt;
  }

  const { mediaRel, mediaAbs, metaRel } = sourceRelPaths(opts.userId, opts.sourceId);
  const isR2 = storage.driver === "r2";
  const chunkRel = path.posix.join(
    "sources",
    opts.userId,
    ".chunks",
    opts.sourceId,
    `${String(opts.offset).padStart(16, "0")}-${opts.chunk.length}`,
  );

  if (isR2) {
    await storage.writeFile(chunkRel, opts.chunk, {
      contentType: "application/octet-stream",
    });
  } else {
    await fs.mkdir(path.dirname(mediaAbs), { recursive: true });
    const fh = await fs.open(mediaAbs, "r+").catch(async () => fs.open(mediaAbs, "w+"));
    try {
      await fh.write(opts.chunk, 0, opts.chunk.length, opts.offset);
    } finally {
      await fh.close().catch(() => {});
    }
  }

  return withSourceWriteLock(opts.sourceId, async () => {
    const record = await readLinkSource(opts.userId, opts.sourceId);
    if (record.kind !== "UPLOAD") {
      throw new ApiError("JOB_NOT_READY", "This source is not accepting file chunks.");
    }
    if (record.status === "READY") {
      return {
        conflict: false,
        received: record.bytes ?? record.totalBytes ?? 0,
        status: "READY",
        record,
      };
    }

    const mergedRanges = mergeRanges(record.uploadedRanges ?? [], [opts.offset, nextEnd]);
    const received = rangesTotalBytes(mergedRanges);
    const total = record.totalBytes ?? 0;
    const isDone =
      total > 0 &&
      mergedRanges.length === 1 &&
      mergedRanges[0]![0] === 0 &&
      mergedRanges[0]![1] === total;

    let finalFormat = detectedFormatFromHead ?? record.format;
    if (isR2 && isDone) {
      const audioMimeByFormat: Record<string, string> = {
        wav: "audio/wav",
        mp3: "audio/mpeg",
        aac: "audio/aac",
        ogg: "audio/ogg",
        webm: "audio/webm",
        mp4: "audio/mp4",
        mov: "audio/mp4",
      };
      const contentType = mediaKind === "AUDIO"
        ? audioMimeByFormat[finalFormat ?? ""] ?? "application/octet-stream"
        : "video/mp4";
      if (opts.offset === 0 && opts.chunk.length === total) {
        await storage.writeFile(mediaRel, opts.chunk, { contentType });
        await storage.removePrefix(sourceChunkPrefix(opts.userId, opts.sourceId)).catch(() => 0);
      } else {
        const work = await createScopedTempDir("alice-src-assemble-");
        try {
          const assembledPath = path.join(work.dir, `${opts.sourceId}.mp4`);
          const chunkObjs = await storage.list(sourceChunkPrefix(opts.userId, opts.sourceId));
          const parsedChunks = chunkObjs
            .map((obj) => {
              const name = path.posix.basename(obj.key);
              const off = Number.parseInt(name.split("-")[0] ?? "", 10);
              return Number.isSafeInteger(off) ? { key: obj.key, offset: off, size: obj.size } : null;
            })
            .filter((x): x is { key: string; offset: number; size: number } => Boolean(x))
            .sort((a, b) => a.offset - b.offset);

          const outFh = await fs.open(assembledPath, "w+");
          try {
            for (const part of parsedChunks) {
              const buf = await storage.readFile(part.key);
              await outFh.write(buf, 0, buf.length, part.offset);
            }
            if (!finalFormat) {
              const headBuf = Buffer.alloc(64);
              const { bytesRead } = await outFh.read(headBuf, 0, 64, 0);
              const fmt = detectMediaFormat(headBuf.subarray(0, bytesRead), mediaKind);
              if (!fmt) {
                throw new ApiError(
                  "SOURCE_UNSUPPORTED",
                  "This file type is not supported. Use MP4, MOV, MKV or WebM.",
                );
              }
              finalFormat = fmt;
            }
          } finally {
            await outFh.close().catch(() => {});
          }

          await storage.writeFileFromPath(mediaRel, assembledPath, { contentType });
          await storage.removePrefix(sourceChunkPrefix(opts.userId, opts.sourceId)).catch(() => 0);
        } finally {
          await work.cleanup();
        }
      }
    } else if (!isR2 && isDone && !finalFormat) {
      const headFh = await fs.open(mediaAbs, "r");
      try {
        const headBuf = Buffer.alloc(64);
        const { bytesRead } = await headFh.read(headBuf, 0, 64, 0);
        const fmt = detectMediaFormat(headBuf.subarray(0, bytesRead), mediaKind);
        if (!fmt) {
          throw new ApiError(
            "SOURCE_UNSUPPORTED",
            "This file type is not supported. Use MP4, MOV, MKV or WebM.",
          );
        }
        finalFormat = fmt;
      } finally {
        await headFh.close().catch(() => {});
      }
    }

    const updated: LinkSourceRecord = {
      ...record,
      status: isDone ? "READY" : "UPLOADING",
      bytes: isDone ? total : null,
      receivedBytes: received,
      uploadedRanges: mergedRanges,
      format: finalFormat,
      updatedAt: new Date().toISOString(),
    };

    await writeMeta(metaRel, updated);

    return {
      conflict: false,
      received,
      status: updated.status,
      record: updated,
    };
  });
}

const TIKTOK_RESOLVE_TIMEOUT_MS = 12_000;
const TIKTOK_PARALLEL_CHUNKS = 4;
const MAX_TIKTOK_DIRECT_BYTES = 500 * 1024 * 1024;
const DIRECT_REDIRECT_STATUS_CODES = new Set([301, 302, 303, 307, 308]);

function formatDownloadSpeedLabel(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return "0.0KiB/s";
  if (bytesPerSec >= 1024 * 1024) {
    return `${(bytesPerSec / (1024 * 1024)).toFixed(2)}MiB/s`;
  }
  return `${(bytesPerSec / 1024).toFixed(1)}KiB/s`;
}

function formatDownloadEtaClock(remainingSeconds: number): string {
  if (!Number.isFinite(remainingSeconds) || remainingSeconds <= 0) return "00:00";
  const clamped = Math.min(359_999, Math.ceil(remainingSeconds));
  const h = Math.floor(clamped / 3600);
  const m = Math.floor((clamped % 3600) / 60);
  const s = clamped % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function parseDirectContentRange(header: string | null): {
  start: number;
  end: number | null;
  total: number | null;
} | null {
  if (!header) return null;
  const match = /^bytes\s+(\d+)-(\d+|\*)\/(\d+|\*)$/i.exec(header.trim());
  if (!match) return null;
  const start = Number(match[1]);
  const end = match[2] === "*" ? null : Number(match[2]);
  const total = match[3] === "*" ? null : Number(match[3]);
  if (!Number.isFinite(start)) return null;
  return {
    start,
    end: end !== null && Number.isFinite(end) ? end : null,
    total: total !== null && Number.isFinite(total) ? total : null,
  };
}

export type ResolvedTikTokDirectCdn = {
  streamUrl: string;
  fallbackStreamUrl?: string | null;
  title: string | null;
  durationSeconds: number | null;
  extraAllowedHosts: string[];
};

export async function resolveTikTokDirectCdnUrl(
  url: string,
  opts?: {
    apiUrl?: string | null;
    timeoutMs?: number;
    signal?: AbortSignal;
    fetchImpl?: typeof fetch;
    onLog?: (entry: LinkDownloadLogEntry) => void;
  },
): Promise<ResolvedTikTokDirectCdn | null> {
  const apiBase = (
    opts?.apiUrl ??
    process.env.TIKTOK_FALLBACK_API_URL ??
    DEFAULT_TIKTOK_FALLBACK_API_URL
  ).trim();
  if (!apiBase || !isSafeExternalHttpUrl(apiBase)) {
    return null;
  }

  let resolverUrl: URL;
  try {
    resolverUrl = new URL(apiBase);
    resolverUrl.searchParams.set("url", url);
    resolverUrl.searchParams.set("hd", "1");
  } catch {
    return null;
  }

  const timeoutMs = Math.max(1_000, Math.min(20_000, opts?.timeoutMs ?? TIKTOK_RESOLVE_TIMEOUT_MS));
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const combinedSignal = opts?.signal
    ? AbortSignal.any([opts.signal, timeoutSignal])
    : timeoutSignal;
  const fetchFn = opts?.fetchImpl ?? fetch;

  try {
    opts?.onLog?.({
      ts: new Date().toISOString(),
      level: "info",
      step: "tiktok-direct",
      detail: `Resolving watermark-free TikTok HD CDN stream (${resolverUrl.hostname})...`,
    });

    const res = await fetchFn(resolverUrl.toString(), {
      method: "GET",
      headers: {
        Accept: "application/json",
        "User-Agent": DEFAULT_BROWSER_USER_AGENT,
        Referer: "https://www.tiktok.com/",
      },
      signal: combinedSignal,
    });

    if (!res.ok) {
      opts?.onLog?.({
        ts: new Date().toISOString(),
        level: "warn",
        step: "tiktok-direct",
        detail: `TikTok direct resolver returned HTTP ${res.status}; falling back to yt-dlp.`,
      });
      return null;
    }

    const json = (await res.json().catch(() => null)) as {
      code?: number;
      data?: {
        hdplay?: string;
        play?: string;
        title?: string;
        duration?: number;
      };
    } | null;

    if (!json || (typeof json.code === "number" && json.code !== 0)) {
      opts?.onLog?.({
        ts: new Date().toISOString(),
        level: "warn",
        step: "tiktok-direct",
        detail: "TikTok direct resolver returned no playable media; falling back to yt-dlp.",
      });
      return null;
    }

    const hdCandidate = json.data?.hdplay?.trim() || "";
    const sdCandidate = json.data?.play?.trim() || "";
    const rawCandidate = hdCandidate || sdCandidate;
    if (!rawCandidate) {
      opts?.onLog?.({
        ts: new Date().toISOString(),
        level: "warn",
        step: "tiktok-direct",
        detail: "TikTok direct resolver returned empty hdplay/play URL; falling back to yt-dlp.",
      });
      return null;
    }

    const streamUrl = new URL(rawCandidate, apiBase).toString();
    const extraAllowedHosts = [new URL(apiBase).hostname.toLowerCase()];
    if (!isAllowedTikTokStreamUrl(streamUrl, extraAllowedHosts)) {
      opts?.onLog?.({
        ts: new Date().toISOString(),
        level: "warn",
        step: "tiktok-direct",
        detail: "Blocked unsafe TikTok CDN stream URL; falling back to yt-dlp.",
      });
      return null;
    }

    let fallbackStreamUrl: string | null = null;
    if (hdCandidate && sdCandidate && sdCandidate !== hdCandidate) {
      try {
        const candidateFallback = new URL(sdCandidate, apiBase).toString();
        if (
          candidateFallback !== streamUrl &&
          isAllowedTikTokStreamUrl(candidateFallback, extraAllowedHosts)
        ) {
          fallbackStreamUrl = candidateFallback;
        }
      } catch {
        // ignore invalid secondary URL
      }
    }

    const title =
      typeof json.data?.title === "string" && json.data.title.trim()
        ? json.data.title.trim()
        : null;
    const durationSeconds =
      typeof json.data?.duration === "number" &&
      Number.isFinite(json.data.duration) &&
      json.data.duration > 0
        ? json.data.duration
        : null;

    opts?.onLog?.({
      ts: new Date().toISOString(),
      level: "ok",
      step: "tiktok-direct",
      detail: `Resolved TikTok direct HD MP4 CDN (${new URL(streamUrl).hostname}).`,
    });

    return {
      streamUrl,
      fallbackStreamUrl,
      title,
      durationSeconds,
      extraAllowedHosts,
    };
  } catch (err) {
    if (opts?.signal?.aborted) throw err;
    opts?.onLog?.({
      ts: new Date().toISOString(),
      level: "warn",
      step: "tiktok-direct",
      detail: `TikTok direct resolver failed (${err instanceof Error ? sanitizeDiagnosticText(err.message) : "timeout"}); falling back to yt-dlp.`,
    });
    return null;
  }
}

export async function downloadUrlWithParallelRanges(opts: {
  streamUrl: string;
  outAbsPath: string;
  concurrency?: number;
  headers?: Record<string, string>;
  extraAllowedHosts?: string[];
  maxBytes?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  onLog?: (entry: LinkDownloadLogEntry) => void;
  onProgress?: (progress: ParsedYtDlpProgress) => void;
}): Promise<{ ok: boolean; bytes: number; format: string | null }> {
  const fetchFn = opts.fetchImpl ?? fetch;
  const concurrency = Math.max(1, Math.min(8, opts.concurrency ?? TIKTOK_PARALLEL_CHUNKS));
  const maxBytes = opts.maxBytes ?? MAX_TIKTOK_DIRECT_BYTES;
  const timeoutMs = Math.max(5_000, Math.min(180_000, opts.timeoutMs ?? 60_000));
  const extraAllowedHosts = opts.extraAllowedHosts ?? [];

  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const overallSignal = opts.signal
    ? AbortSignal.any([opts.signal, timeoutSignal])
    : timeoutSignal;

  const baseHeaders: Record<string, string> = {
    "User-Agent": DEFAULT_BROWSER_USER_AGENT,
    Referer: "https://www.tiktok.com/",
    Origin: "https://www.tiktok.com",
    Accept: "*/*",
    ...(opts.headers ?? {}),
  };

  const validateTarget = (targetUrl: string): boolean => {
    if (!isSafeExternalHttpUrl(targetUrl)) return false;
    return isAllowedTikTokStreamUrl(targetUrl, extraAllowedHosts);
  };

  let effectiveStreamUrl = opts.streamUrl;
  let totalBytes: number | null = null;
  let supportsRanges = false;
  let directBodyResponse: Response | null = null;

  // Step 1: Resolve redirects & inspect Content-Length / Accept-Ranges via HEAD (fallback to bytes=0-0 GET)
  for (let hop = 0; hop <= 3; hop += 1) {
    if (!validateTarget(effectiveStreamUrl)) {
      return { ok: false, bytes: 0, format: null };
    }
    try {
      const headRes = await fetchFn(effectiveStreamUrl, {
        method: "HEAD",
        redirect: "manual",
        headers: baseHeaders,
        signal: overallSignal,
      });
      if (DIRECT_REDIRECT_STATUS_CODES.has(headRes.status)) {
        await headRes.body?.cancel?.().catch(() => {});
        const loc = headRes.headers.get("location")?.trim();
        if (!loc) return { ok: false, bytes: 0, format: null };
        effectiveStreamUrl = new URL(loc, effectiveStreamUrl).toString();
        continue;
      }
      if (headRes.ok) {
        const len = Number(headRes.headers.get("content-length"));
        const acceptRanges = (headRes.headers.get("accept-ranges") ?? "").toLowerCase();
        if (Number.isFinite(len) && len > 0) {
          totalBytes = len;
        }
        if (acceptRanges === "bytes") {
          supportsRanges = true;
        }
      }
      await headRes.body?.cancel?.().catch(() => {});
      break;
    } catch (err) {
      if (opts.signal?.aborted) throw err;
      break;
    }
  }

  if (!supportsRanges || totalBytes === null || totalBytes <= 0) {
    for (let hop = 0; hop <= 3; hop += 1) {
      if (!validateTarget(effectiveStreamUrl)) {
        return { ok: false, bytes: 0, format: null };
      }
      const probeRes = await fetchFn(effectiveStreamUrl, {
        method: "GET",
        redirect: "manual",
        headers: {
          ...baseHeaders,
          Range: "bytes=0-0",
        },
        signal: overallSignal,
      });
      if (DIRECT_REDIRECT_STATUS_CODES.has(probeRes.status)) {
        await probeRes.body?.cancel?.().catch(() => {});
        const loc = probeRes.headers.get("location")?.trim();
        if (!loc) return { ok: false, bytes: 0, format: null };
        effectiveStreamUrl = new URL(loc, effectiveStreamUrl).toString();
        continue;
      }
      if (probeRes.status === 206) {
        const cr = parseDirectContentRange(probeRes.headers.get("content-range"));
        await probeRes.body?.cancel?.().catch(() => {});
        if (cr?.total && cr.total > 0) {
          totalBytes = cr.total;
          supportsRanges = true;
        }
      } else if (probeRes.ok) {
        const cl = Number(probeRes.headers.get("content-length"));
        if (Number.isFinite(cl) && cl > 0) {
          totalBytes = cl;
        }
        supportsRanges = false;
        directBodyResponse = probeRes;
      } else {
        await probeRes.body?.cancel?.().catch(() => {});
        return { ok: false, bytes: 0, format: null };
      }
      break;
    }
  }

  if (totalBytes !== null && totalBytes > maxBytes) {
    await directBodyResponse?.body?.cancel?.().catch(() => {});
    throw new ApiError("UPLOAD_SIZE_EXCEEDED", "Video stream exceeds maximum size limit.");
  }

  await fs.mkdir(path.dirname(opts.outAbsPath), { recursive: true });
  const partPath = `${opts.outAbsPath}.part-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

  const startedAtMs = Date.now();
  let receivedBytes = 0;
  let lastEmitAtMs = 0;
  let lastEmitPct = -1;

  const emitProgress = (force = false) => {
    const now = Date.now();
    const elapsedSec = Math.max(0.05, (now - startedAtMs) / 1000);
    const bytesPerSec = receivedBytes / elapsedSec;
    const rawPct =
      totalBytes && totalBytes > 0 ? (receivedBytes / totalBytes) * 100 : force ? 100 : 0;
    const percent = roundProgressPercent(rawPct);
    const pctDelta = Math.abs(percent - lastEmitPct);
    if (!force && lastEmitPct >= 0 && now - lastEmitAtMs < 200 && pctDelta < 5) {
      return;
    }
    lastEmitAtMs = now;
    lastEmitPct = percent;
    const speed = formatDownloadSpeedLabel(bytesPerSec);
    const remainingSec =
      totalBytes && totalBytes > receivedBytes && bytesPerSec > 0
        ? (totalBytes - receivedBytes) / bytesPerSec
        : 0;
    const eta = totalBytes && totalBytes > 0 ? formatDownloadEtaClock(remainingSec) : null;
    const sizeLabel =
      totalBytes && totalBytes > 0
        ? `${(totalBytes / (1024 * 1024)).toFixed(1)}MiB`
        : null;
    const percentLabel = Number.isInteger(percent) ? `${percent}%` : `${percent.toFixed(1)}%`;
    const parts = [`Download ${percentLabel}${sizeLabel ? ` of ${sizeLabel}` : ""}`];
    parts.push(speed);
    if (eta) parts.push(`ETA ${eta}`);
    const parsedProgress: ParsedYtDlpProgress = {
      percent,
      percentLabel,
      size: sizeLabel,
      speed,
      eta,
      formatted: parts.join(" · "),
    };
    opts.onProgress?.(parsedProgress);
    if (force || percent === 100 || pctDelta >= 15) {
      opts.onLog?.({
        ts: new Date().toISOString(),
        level: "info",
        step: "tiktok-direct",
        detail: parsedProgress.formatted,
      });
    }
  };

  try {
    const fh = await fs.open(partPath, "w+");
    try {
      if (supportsRanges && totalBytes !== null && totalBytes >= 4096) {
        const partCount = Math.min(concurrency, Math.max(1, Math.floor(totalBytes / 1024)));
        const ranges: Array<{ start: number; end: number }> = [];
        for (let i = 0; i < partCount; i += 1) {
          const start = Math.floor((totalBytes * i) / partCount);
          const end =
            i === partCount - 1
              ? totalBytes - 1
              : Math.floor((totalBytes * (i + 1)) / partCount) - 1;
          if (end >= start) {
            ranges.push({ start, end });
          }
        }

        opts.onLog?.({
          ts: new Date().toISOString(),
          level: "info",
          step: "tiktok-direct",
          detail: `Downloading TikTok MP4 (${(totalBytes / (1024 * 1024)).toFixed(1)} MB) over ${ranges.length} parallel HTTP range connections...`,
        });

        await Promise.all(
          ranges.map(async ({ start, end }) => {
            const expectedChunkBytes = end - start + 1;
            let chunkWritten = 0;
            let lastErr: unknown = null;

            for (let attempt = 1; attempt <= 3; attempt += 1) {
              if (overallSignal.aborted) {
                throw overallSignal.reason ?? new DOMException("Aborted", "AbortError");
              }
              const reqStart = start + chunkWritten;
              if (reqStart > end) return;
              try {
                const res = await fetchFn(effectiveStreamUrl, {
                  method: "GET",
                  redirect: "follow",
                  headers: {
                    ...baseHeaders,
                    Range: `bytes=${reqStart}-${end}`,
                  },
                  signal: overallSignal,
                });

                if (res.status !== 206 && !(res.status === 200 && reqStart === 0 && ranges.length === 1)) {
                  await res.body?.cancel?.().catch(() => {});
                  throw new Error(`Unexpected HTTP ${res.status} for byte range ${reqStart}-${end}`);
                }

                if (res.body && typeof res.body.getReader === "function") {
                  const reader = res.body.getReader();
                  while (true) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    if (!value || value.byteLength === 0) continue;
                    const remainingInChunk = expectedChunkBytes - chunkWritten;
                    if (remainingInChunk <= 0) {
                      await reader.cancel().catch(() => {});
                      break;
                    }
                    const slice =
                      value.byteLength > remainingInChunk
                        ? value.subarray(0, remainingInChunk)
                        : value;
                    const buf = Buffer.from(slice.buffer, slice.byteOffset, slice.byteLength);
                    await fh.write(buf, 0, buf.byteLength, start + chunkWritten);
                    chunkWritten += buf.byteLength;
                    receivedBytes += buf.byteLength;
                    emitProgress(false);
                  }
                } else {
                  const raw = Buffer.from(await res.arrayBuffer());
                  const remainingInChunk = expectedChunkBytes - chunkWritten;
                  const buf =
                    raw.byteLength > remainingInChunk ? raw.subarray(0, remainingInChunk) : raw;
                  if (buf.byteLength > 0) {
                    await fh.write(buf, 0, buf.byteLength, start + chunkWritten);
                    chunkWritten += buf.byteLength;
                    receivedBytes += buf.byteLength;
                    emitProgress(false);
                  }
                }

                if (chunkWritten >= expectedChunkBytes) {
                  return;
                }
                lastErr = new Error(`Truncated range ${start}-${end} at ${chunkWritten}/${expectedChunkBytes}`);
              } catch (err) {
                if (opts.signal?.aborted) throw err;
                lastErr = err;
              }
            }

            throw lastErr ?? new Error(`Range chunk ${start}-${end} failed`);
          }),
        );
      } else {
        // Single-stream fallback when origin server does not support HTTP byte ranges
        const res =
          directBodyResponse ??
          (await fetchFn(effectiveStreamUrl, {
            method: "GET",
            redirect: "follow",
            headers: baseHeaders,
            signal: overallSignal,
          }));

        if (!res.ok) {
          await res.body?.cancel?.().catch(() => {});
          return { ok: false, bytes: 0, format: null };
        }
        if (totalBytes === null) {
          const cl = Number(res.headers.get("content-length"));
          if (Number.isFinite(cl) && cl > 0) totalBytes = cl;
        }
        if (totalBytes !== null && totalBytes > maxBytes) {
          await res.body?.cancel?.().catch(() => {});
          throw new ApiError("UPLOAD_SIZE_EXCEEDED", "Video stream exceeds maximum size limit.");
        }

        if (res.body && typeof res.body.getReader === "function") {
          const reader = res.body.getReader();
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value || value.byteLength === 0) continue;
            if (receivedBytes + value.byteLength > maxBytes) {
              await reader.cancel().catch(() => {});
              throw new ApiError("UPLOAD_SIZE_EXCEEDED", "Video stream exceeds maximum size limit.");
            }
            const buf = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
            await fh.write(buf, 0, buf.byteLength, receivedBytes);
            receivedBytes += buf.byteLength;
            emitProgress(false);
          }
        } else {
          const buf = Buffer.from(await res.arrayBuffer());
          if (buf.byteLength > maxBytes) {
            throw new ApiError("UPLOAD_SIZE_EXCEEDED", "Video stream exceeds maximum size limit.");
          }
          if (buf.byteLength > 0) {
            await fh.write(buf, 0, buf.byteLength, 0);
            receivedBytes += buf.byteLength;
            emitProgress(false);
          }
        }
      }
    } finally {
      await fh.close().catch(() => {});
    }

    const stat = await fs.stat(partPath).catch(() => null);
    if (!stat || stat.size <= 1024) {
      return { ok: false, bytes: 0, format: null };
    }

    const head = Buffer.alloc(64);
    const checkFh = await fs.open(partPath, "r");
    let headBytes = 0;
    try {
      ({ bytesRead: headBytes } = await checkFh.read(head, 0, 64, 0));
    } finally {
      await checkFh.close();
    }

    const detectedFormat = detectMediaFormat(head.subarray(0, headBytes), "VIDEO");
    if (!detectedFormat) {
      opts.onLog?.({
        ts: new Date().toISOString(),
        level: "warn",
        step: "tiktok-direct",
        detail: "TikTok CDN stream failed container verification; falling back to yt-dlp.",
      });
      return { ok: false, bytes: 0, format: null };
    }

    emitProgress(true);
    await fs.rename(partPath, opts.outAbsPath);
    return {
      ok: true,
      bytes: stat.size,
      format: detectedFormat,
    };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    if (opts.signal?.aborted) throw err;
    opts.onLog?.({
      ts: new Date().toISOString(),
      level: "warn",
      step: "tiktok-direct",
      detail: `TikTok parallel range download failed (${err instanceof Error ? sanitizeDiagnosticText(err.message) : "error"}); falling back to yt-dlp.`,
    });
    return { ok: false, bytes: 0, format: null };
  } finally {
    await fs.rm(partPath, { force: true }).catch(() => {});
  }
}

export async function tryFastTikTokDirectDownload(opts: {
  url: string;
  outAbsPath: string;
  apiUrl?: string | null;
  concurrency?: number;
  timeoutMs?: number;
  maxBytes?: number;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  onLog?: (entry: LinkDownloadLogEntry) => void;
  onProgress?: (progress: ParsedYtDlpProgress) => void;
}): Promise<{
  ok: boolean;
  title: string | null;
  durationSeconds: number | null;
  bytes: number;
  format: string | null;
}> {
  const resolved = await resolveTikTokDirectCdnUrl(opts.url, {
    apiUrl: opts.apiUrl,
    timeoutMs: opts.timeoutMs ?? TIKTOK_RESOLVE_TIMEOUT_MS,
    signal: opts.signal,
    fetchImpl: opts.fetchImpl,
    onLog: opts.onLog,
  });

  if (!resolved) {
    return { ok: false, title: null, durationSeconds: null, bytes: 0, format: null };
  }

  let dl = await downloadUrlWithParallelRanges({
    streamUrl: resolved.streamUrl,
    outAbsPath: opts.outAbsPath,
    concurrency: opts.concurrency ?? TIKTOK_PARALLEL_CHUNKS,
    extraAllowedHosts: resolved.extraAllowedHosts,
    maxBytes: opts.maxBytes,
    signal: opts.signal,
    fetchImpl: opts.fetchImpl,
    onLog: opts.onLog,
    onProgress: opts.onProgress,
  });

  if (!dl.ok && resolved.fallbackStreamUrl) {
    dl = await downloadUrlWithParallelRanges({
      streamUrl: resolved.fallbackStreamUrl,
      outAbsPath: opts.outAbsPath,
      concurrency: opts.concurrency ?? TIKTOK_PARALLEL_CHUNKS,
      extraAllowedHosts: resolved.extraAllowedHosts,
      maxBytes: opts.maxBytes,
      signal: opts.signal,
      fetchImpl: opts.fetchImpl,
      onLog: opts.onLog,
      onProgress: opts.onProgress,
    });
  }

  if (!dl.ok) {
    return { ok: false, title: null, durationSeconds: null, bytes: 0, format: null };
  }

  return {
    ok: true,
    title: resolved.title,
    durationSeconds: resolved.durationSeconds,
    bytes: dl.bytes,
    format: dl.format,
  };
}

export async function startLinkSourceDownload(opts: {
  userId: string;
  url: string;
  maxLenMin: number;
  cookiesText?: string | null;
  dbCookiesText?: string | null;
  aiMock: boolean;
  initWatchdogMs?: number;
  initialLogs?: LinkDownloadLogEntry[];
  waitUntil?: (promise: Promise<unknown>) => void;
}): Promise<LinkSourceRecord> {
  if (!isAllowedSourceUrl(opts.url)) {
    throw new ApiError("LINK_UNREACHABLE", "Could not read that link. Try uploading the file instead.");
  }

  if (queuedLinkDownloads >= MAX_QUEUED_LINK_DOWNLOADS) {
    throw new ApiError(
      "TOO_MANY_JOBS",
      "The media download queue is full. Please wait for a current link download to finish.",
    );
  }

  const currentActive = activeDownloadsByUser.get(opts.userId) ?? 0;
  if (currentActive >= 2) {
    throw new ApiError(
      "TOO_MANY_JOBS",
      "Please wait for your current link download to finish before starting another.",
    );
  }

  const sourceId = `src_${randomToken(10)}`;
  const { metaRel, mediaRel, mediaAbs } = sourceRelPaths(opts.userId, sourceId);
  const now = new Date().toISOString();
  const canonicalInputUrl = canonicalizeMediaUrl(opts.url);
  const initialPlatform = detectLinkPlatform(canonicalInputUrl);
  const requestCookies = opts.cookiesText?.trim() || null;

  const liveLogs: LinkDownloadLogEntry[] = (opts.initialLogs ?? []).slice(-80).map((entry) => ({
    ts: entry.ts || now,
    level: entry.level,
    step: entry.step,
    detail: sanitizeDiagnosticText(entry.detail),
  }));

  const pushLogEntry = (entry: LinkDownloadLogEntry) => {
    liveLogs.push({
      ts: entry.ts || new Date().toISOString(),
      level: entry.level,
      step: entry.step,
      detail: sanitizeDiagnosticText(entry.detail),
    });
    if (liveLogs.length > 120) {
      liveLogs.splice(0, liveLogs.length - 120);
    }
  };

  if (liveLogs.length === 0) {
    pushLogEntry({
      ts: now,
      level: "info",
      step: "init",
      detail: "Queued extraction...",
    });
  }

  const initial: LinkSourceRecord = {
    sourceId,
    userId: opts.userId,
    kind: "LINK",
    sourceKind: "VIDEO",
    url: canonicalInputUrl,
    platform: initialPlatform,
    title: null,
    status: "DOWNLOADING",
    durationSeconds: null,
    bytes: null,
    totalBytes: null,
    receivedBytes: null,
    uploadedRanges: [],
    lastModified: null,
    format: null,
    errorCode: null,
    errorReason: null,
    errorMessage: null,
    logs: [...liveLogs],
    createdAt: now,
    updatedAt: now,
  };

  queuedLinkDownloads += 1;
  activeDownloadsByUser.set(opts.userId, currentActive + 1);
  try {
    await writeMeta(metaRel, initial);
  } catch (err) {
    queuedLinkDownloads = Math.max(0, queuedLinkDownloads - 1);
    if (currentActive === 0) activeDownloadsByUser.delete(opts.userId);
    else activeDownloadsByUser.set(opts.userId, currentActive);
    throw err;
  }

  const controller = new AbortController();
  let cancelledByUser = false;
  let timedOut = false;
  let initWatchdogTripped = false;
  let initStreamResolved = false;
  const maxExtractMs = opts.aiMock ? 15_000 : 45_000;
  const initWatchdogMs = Math.max(25, opts.initWatchdogMs ?? 15_000);
  const extractTimeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, maxExtractMs);
  let initWatchdogTimer: ReturnType<typeof setTimeout> | null = !opts.aiMock
    ? setTimeout(() => {
        if (!initStreamResolved && !cancelledByUser) {
          initWatchdogTripped = true;
          controller.abort();
        }
      }, initWatchdogMs)
    : null;
  const markInitResolved = () => {
    initStreamResolved = true;
    if (initWatchdogTimer) {
      clearTimeout(initWatchdogTimer);
      initWatchdogTimer = null;
    }
  };
  activeLinkControllers.set(sourceId, {
    userId: opts.userId,
    controller,
    markCancelled: () => {
      cancelledByUser = true;
      markInitResolved();
    },
  });

  const runDownload = async () => {
    let settled = false;
    let flushTimer: ReturnType<typeof setTimeout> | null = null;
    const isR2 = storage.driver === "r2";
    let work: Awaited<ReturnType<typeof createScopedTempDir>> | null = null;
    let dlOutAbs = mediaAbs;
    let currentUrl = canonicalInputUrl;
    let currentPlatform = initialPlatform;
    const startedAtMs = Date.now();
    let liveDownloadPercent: number | null = 0;
    let liveDownloadSpeed: string | null = null;
    let liveDownloadEta: string | null = null;

    const parseTelemetryFromDetail = (detail: string) => {
      const rawYt = parseYtDlpProgressLine(detail);
      if (rawYt) {
        if (rawYt.percent > 0) markInitResolved();
        liveDownloadPercent = Math.max(
          liveDownloadPercent ?? 0,
          roundProgressPercent(rawYt.percent),
        );
        if (rawYt.speed) liveDownloadSpeed = rawYt.speed;
        if (rawYt.eta) liveDownloadEta = rawYt.eta;
        return;
      }
      const fmtMatch = detail.match(
        /(?:Download|TikTok[^\d%]{0,24})?\s*(\d+(?:\.\d+)?)%(?:\s+of\s+(?:~\s*)?[^\s·]+)?(?:\s*·\s*(?!ETA\b)([^·\s]+(?:\/s)?))?(?:\s*·\s*ETA\s+([^\s·]+))?/i,
      );
      if (fmtMatch) {
        const pct = Number.parseFloat(fmtMatch[1]!);
        if (Number.isFinite(pct)) {
          if (pct > 0) markInitResolved();
          liveDownloadPercent = Math.max(liveDownloadPercent ?? 0, roundProgressPercent(pct));
        }
        if (fmtMatch[2] && !/^ETA$/i.test(fmtMatch[2])) liveDownloadSpeed = fmtMatch[2];
        if (fmtMatch[3]) liveDownloadEta = fmtMatch[3];
      }
    };

    const flushLogsSnapshot = async () => {
      await withSourceWriteLock(sourceId, async () => {
        if (settled) return;
        const current = await readLinkSource(opts.userId, sourceId).catch(() => initial);
        if (current.status !== "DOWNLOADING") return;
        await writeMeta(metaRel, {
          ...current,
          url: currentUrl,
          platform: currentPlatform,
          downloadPercent: liveDownloadPercent,
          downloadSpeed: liveDownloadSpeed,
          downloadEta: liveDownloadEta,
          elapsedSeconds: Math.max(0, Math.round((Date.now() - startedAtMs) / 1000)),
          logs: [...liveLogs],
          updatedAt: new Date().toISOString(),
        });
      });
    };

    const onLiveProgress = (prog: ParsedYtDlpProgress) => {
      if (prog.percent > 0) markInitResolved();
      liveDownloadPercent = Math.max(
        liveDownloadPercent ?? 0,
        roundProgressPercent(prog.percent),
      );
      if (prog.speed) liveDownloadSpeed = prog.speed;
      if (prog.eta) liveDownloadEta = prog.eta;
      if (!settled && !flushTimer) {
        flushTimer = setTimeout(() => {
          flushTimer = null;
          void flushLogsSnapshot().catch(() => {});
        }, 250);
      }
    };

    const onLiveLog = (entry: LinkDownloadLogEntry) => {
      parseTelemetryFromDetail(entry.detail);
      pushLogEntry(entry);
      if (settled) return;
      if (entry.level === "warn" || entry.level === "error" || entry.level === "ok") {
        if (flushTimer) {
          clearTimeout(flushTimer);
          flushTimer = null;
        }
        void flushLogsSnapshot().catch(() => {});
      } else if (!flushTimer) {
        flushTimer = setTimeout(() => {
          flushTimer = null;
          void flushLogsSnapshot().catch(() => {});
        }, 250);
      }
    };

    try {
      pushLogEntry({
        ts: new Date().toISOString(),
        level: "info",
        step: "extract",
        detail: "Resolving stream...",
      });
      await flushLogsSnapshot().catch(() => {});

      if (isR2 && !isCloudflareWorkerRuntime()) {
        work = await createScopedTempDir("alice-link-dl-");
        dlOutAbs = path.join(work.dir, `${sourceId}.mp4`);
      }

      const [dbCookies, streamResolverConfig] = await Promise.all([
        requestCookies
          ? Promise.resolve(null)
          : opts.dbCookiesText?.trim()
            ? Promise.resolve(opts.dbCookiesText.trim())
            : readUserSourceCookies(opts.userId, canonicalInputUrl).catch(() => null),
        resolveEffectiveStreamResolverConfig(opts.userId).catch(() => ({
          streamResolverUrl: null,
          relaySecret: null,
          youtubeCookies: null,
          source: { resolverUrl: "none" as const, relaySecret: "none" as const, youtubeCookies: "none" as const },
        })),
      ]);

      const settingsYtCookies =
        initialPlatform === "YouTube" ? streamResolverConfig.youtubeCookies : null;
      const initialCookies =
        requestCookies ??
        dbCookies ??
        settingsYtCookies ??
        resolvePlatformEnvCookies(canonicalInputUrl).cookiesText;

      if (controller.signal.aborted || cancelledByUser) {
        throw new DOMException("Cancelled", "AbortError");
      }

      onLiveLog({
        ts: new Date().toISOString(),
        level: "info",
        step: "probe",
        detail: `Connecting to ${initialPlatform} & resolving stream metadata...`,
      });
      await flushLogsSnapshot().catch(() => {});

      const resolvedUrl = await resolveShortMediaUrl(canonicalInputUrl, {
        cookiesText: initialCookies,
        aiMock: opts.aiMock,
        signal: controller.signal,
        onLog: onLiveLog,
      });
      currentUrl = resolvedUrl;
      currentPlatform = detectLinkPlatform(resolvedUrl);

      if (resolvedUrl !== canonicalInputUrl) {
        onLiveLog({
          ts: new Date().toISOString(),
          level: "info",
          step: "redirect",
          detail: `Resolved ${currentPlatform} URL (${new URL(resolvedUrl).hostname}).`,
        });
      }

      if (controller.signal.aborted || cancelledByUser) {
        throw new DOMException("Cancelled", "AbortError");
      }

      const resolvedDbCookies =
        requestCookies || resolvedUrl === canonicalInputUrl
          ? dbCookies
          : await readUserSourceCookies(opts.userId, resolvedUrl).catch(() => dbCookies);
      const resolvedSettingsYtCookies =
        currentPlatform === "YouTube" ? streamResolverConfig.youtubeCookies : null;
      const effectiveProbeCookies =
        requestCookies ??
        resolvedDbCookies ??
        resolvedSettingsYtCookies ??
        resolvePlatformEnvCookies(resolvedUrl).cookiesText;

      let fastDirectResult: {
        ok: boolean;
        title: string | null;
        durationSeconds: number | null;
        bytes: number;
        format: string | null;
      } | null = null;

      if (!opts.aiMock) {
        const pureStream = await resolvePureHttpStream({
          url: resolvedUrl,
          resolverUrl: streamResolverConfig.streamResolverUrl,
          relaySecret: streamResolverConfig.relaySecret,
          youtubeCookies: effectiveProbeCookies,
          signal: controller.signal,
          onLog: onLiveLog,
        }).catch((err) => {
          if (err instanceof DOMException && err.name === "AbortError") throw err;
          if (err instanceof Error && err.name === "AbortError") throw err;
          return null;
        });

        if (pureStream) {
          markInitResolved();
          const dl = await downloadPureHttpStream({
            resolved: pureStream,
            outAbsPath: dlOutAbs,
            maxBytes: isCloudflareWorkerRuntime()
              ? Math.min(maxLinkDownloadBytes(), 120 * 1024 * 1024)
              : maxLinkDownloadBytes(),
            ...(isCloudflareWorkerRuntime()
              ? {
                  writeBytes: async (bytes: Uint8Array, contentType: string) => {
                    await storage.writeFile(mediaRel, bytes, { contentType });
                  },
                }
              : {}),
            signal: controller.signal,
            onLog: onLiveLog,
            onProgress: onLiveProgress,
          }).catch((err) => {
            if (err instanceof DOMException && err.name === "AbortError") throw err;
            if (err instanceof Error && err.name === "AbortError") throw err;
            if (err instanceof ApiError && err.code === "UPLOAD_SIZE_EXCEEDED") throw err;
            return null;
          });
          if (dl?.ok) {
            fastDirectResult = {
              ok: true,
              title: pureStream.title,
              durationSeconds: pureStream.durationSeconds,
              bytes: dl.bytes,
              format: dl.format,
            };
          }
        }
      }

      if (!opts.aiMock && !fastDirectResult?.ok && currentPlatform === "TikTok") {
        fastDirectResult = await tryFastTikTokDirectDownload({
          url: resolvedUrl,
          outAbsPath: dlOutAbs,
          concurrency: TIKTOK_PARALLEL_CHUNKS,
          maxBytes: maxLinkDownloadBytes(),
          signal: controller.signal,
          onLog: onLiveLog,
          onProgress: onLiveProgress,
        }).catch((err) => {
          if (err instanceof DOMException && err.name === "AbortError") throw err;
          if (err instanceof Error && err.name === "AbortError") throw err;
          if (err instanceof ApiError && err.code === "UPLOAD_SIZE_EXCEEDED") throw err;
          return null;
        });
        if (fastDirectResult?.ok) {
          markInitResolved();
        }
      }

      // Workers cannot spawn yt-dlp. The pure HTTP relay, Cobalt, and YouTube InnerTube
      // resolvers above were attempted first; stop with actionable configuration guidance.
      if (!fastDirectResult?.ok && isCloudflareWorkerRuntime()) {
        const configuredRelay = Boolean(streamResolverConfig.streamResolverUrl?.trim());
        const configuredCobalt = Boolean(process.env.COBALT_API_URL?.trim());
        const cookieHint = effectiveProbeCookies
          ? " Platform cookies were supplied, but the configured resolver did not return a playable stream."
          : " This platform may require cookies or a configured stream relay.";
        const message = configuredRelay || configuredCobalt
          ? `Cloudflare could not resolve this link through the configured pure-HTTP resolver.${cookieHint} Try a resolver with platform-cookie support or upload the media file.`
          : `Cloudflare Workers cannot run yt-dlp. Configure STREAM_RESOLVER_URL or COBALT_API_URL${cookieHint} or upload the media file.`;
        onLiveLog({
          ts: new Date().toISOString(),
          level: "error",
          step: "resolver-required",
          detail: message,
        });
        await flushLogsSnapshot().catch(() => {});
        throw new ApiError("LINK_UNREACHABLE", message, { reason: "PURE_HTTP_RESOLVER_REQUIRED" });
      }

      // Persist an explicit step before starting either network metadata probing
      // or yt-dlp. The polling endpoint reads this JSON snapshot, not live memory.
      if (!fastDirectResult?.ok) {
        onLiveLog({
          ts: new Date().toISOString(),
          level: "info",
          step: "yt-dlp",
          detail: "Starting yt-dlp extraction and metadata probe (45s server limit)...",
        });
        await flushLogsSnapshot();
      }

      const [metaInfo, probeResult] = fastDirectResult?.ok
        ? await (async () => {
            if (isCloudflareWorkerRuntime()) {
              return [
                {
                  platform: currentPlatform,
                  title: fastDirectResult.title,
                  durationSeconds: fastDirectResult.durationSeconds,
                },
                {
                  durationSeconds: fastDirectResult.durationSeconds ?? 60,
                  format: fastDirectResult.format ?? "mp4",
                },
              ] as const;
            }
            const probed = await defaultMediaTools.probe({
              absPath: dlOutAbs,
              sourceKind: "VIDEO",
              durationHintSec: fastDirectResult.durationSeconds,
              maxLenMin: opts.maxLenMin,
              aiMock: false,
              signal: controller.signal,
            });
            return [
              {
                platform: currentPlatform,
                title: fastDirectResult.title,
                durationSeconds: probed.durationSeconds ?? fastDirectResult.durationSeconds,
              },
              probed,
            ] as const;
          })()
        : await Promise.all([
            probeLinkMeta({
              url: resolvedUrl,
              cookiesText: effectiveProbeCookies,
              aiMock: opts.aiMock,
              signal: controller.signal,
              onLog: onLiveLog,
            }).catch(() => ({
              platform: currentPlatform,
              title: null,
              durationSeconds: null,
            })),
            defaultMediaTools.downloadLink({
              url: resolvedUrl,
              outAbsPath: dlOutAbs,
              maxLenMin: opts.maxLenMin,
              includeVideo: true,
              cookiesText: requestCookies,
              dbCookiesText:
                resolvedDbCookies ??
                (currentPlatform === "YouTube" ? streamResolverConfig.youtubeCookies : null),
              aiMock: opts.aiMock,
              signal: controller.signal,
              onLog: onLiveLog,
              onProgress: onLiveProgress,
            }),
          ]);

      markInitResolved();

      if (controller.signal.aborted || cancelledByUser) {
        throw new DOMException("Cancelled", "AbortError");
      }

      const stat = isCloudflareWorkerRuntime()
        ? await storage.stat(mediaRel)
        : await fs.stat(dlOutAbs);
      if (!stat) throw new Error("Resolved media was not persisted to storage.");
      if (work) {
        await storage.writeFileFromPath(mediaRel, dlOutAbs, { contentType: "video/mp4" });
      }
      settled = true;
      if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
      if (!liveLogs.some((l) => l.step === "ready")) {
        pushLogEntry({
          ts: new Date().toISOString(),
          level: "ok",
          step: "ready",
          detail: `Download ready: ${(stat.size / (1024 * 1024)).toFixed(2)} MB · ${Math.round(probeResult.durationSeconds)}s (${probeResult.format}).`,
        });
      }

      await withSourceWriteLock(sourceId, async () => {
        const completed: LinkSourceRecord = {
          ...initial,
          url: resolvedUrl,
          platform: currentPlatform,
          title: metaInfo.title ?? null,
          status: "READY",
          durationSeconds: probeResult.durationSeconds,
          bytes: stat.size,
          totalBytes: stat.size,
          receivedBytes: stat.size,
          uploadedRanges: [[0, stat.size]],
          format: probeResult.format,
          downloadPercent: 100,
          downloadSpeed: liveDownloadSpeed,
          downloadEta: "00:00",
          elapsedSeconds: Math.max(0, Math.round((Date.now() - startedAtMs) / 1000)),
          errorReason: null,
          logs: [...liveLogs],
          updatedAt: new Date().toISOString(),
        };
        await writeMeta(metaRel, completed);
      });
    } catch (err) {
      settled = true;
      if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
      await fs.rm(dlOutAbs, { force: true }).catch(() => {});
      await fs.rm(`${dlOutAbs}.part`, { force: true }).catch(() => {});
      if (work) {
        await storage.remove(mediaRel).catch(() => {});
      }

      if (initWatchdogTripped && !cancelledByUser) {
        const blockedMsg =
          "Cloud stream initialization timed out after 15s (datacenter IP blocked or throttled). Use Open SnapWC, Send to Local PC Bridge, Copy yt-dlp Command, or Upload file.";
        pushLogEntry({
          ts: new Date().toISOString(),
          level: "error",
          step: "error",
          detail: blockedMsg,
        });
        await withSourceWriteLock(sourceId, async () => {
          const failed: LinkSourceRecord = {
            ...initial,
            url: currentUrl,
            platform: currentPlatform,
            status: "FAILED",
            errorCode: "CLOUD_IP_BLOCKED",
            errorReason: "CLOUD_IP_BLOCKED",
            errorMessage: blockedMsg,
            logs: [...liveLogs],
            updatedAt: new Date().toISOString(),
          };
          await writeMeta(metaRel, failed).catch(() => {});
        });
        return;
      }

      if (timedOut && !cancelledByUser) {
        const timeoutMsg =
          "Server extraction timed out after 45s (cloud server IP may be blocked by YouTube/platform). Use Open SnapWC, Send to Local PC Bridge, Copy yt-dlp Command, or Upload file.";
        pushLogEntry({
          ts: new Date().toISOString(),
          level: "error",
          step: "error",
          detail: timeoutMsg,
        });
        await withSourceWriteLock(sourceId, async () => {
          const failed: LinkSourceRecord = {
            ...initial,
            url: currentUrl,
            platform: currentPlatform,
            status: "FAILED",
            errorCode: "LINK_TIMEOUT",
            errorReason: "TIMEOUT",
            errorMessage: timeoutMsg,
            logs: [...liveLogs],
            updatedAt: new Date().toISOString(),
          };
          await writeMeta(metaRel, failed).catch(() => {});
        });
        return;
      }

      const isCancelled =
        cancelledByUser ||
        controller.signal.aborted ||
        (err instanceof DOMException && err.name === "AbortError") ||
        (err instanceof Error && err.name === "AbortError") ||
        (err instanceof ApiError && err.code === "JOB_CANCELLED");

      if (isCancelled) {
        if (!liveLogs.some((l) => l.step === "cancel")) {
          pushLogEntry({
            ts: new Date().toISOString(),
            level: "warn",
            step: "cancel",
            detail: "Download cancelled by user.",
          });
        }
        await withSourceWriteLock(sourceId, async () => {
          const existing = await readLinkSource(opts.userId, sourceId).catch(() => null);
          if (!existing) return;
          const cancelled: LinkSourceRecord = {
            ...existing,
            url: currentUrl,
            platform: currentPlatform,
            status: "CANCELLED",
            errorCode: "JOB_CANCELLED",
            errorReason: "CANCELLED",
            errorMessage: "Link download cancelled.",
            logs: [...liveLogs],
            updatedAt: new Date().toISOString(),
          };
          await writeMeta(metaRel, cancelled).catch(() => {});
        });
        return;
      }

      const apiErr = err instanceof ApiError ? err : null;
      const reason =
        typeof (apiErr?.details as { reason?: unknown } | undefined)?.reason === "string"
          ? String((apiErr?.details as { reason?: unknown }).reason)
          : null;
      const errMessage =
        apiErr?.message ?? "Could not download this video link. Try uploading the file instead.";
      if (liveLogs[liveLogs.length - 1]?.level !== "error") {
        pushLogEntry({
          ts: new Date().toISOString(),
          level: "error",
          step: "error",
          detail: reason ? `[${reason}] ${errMessage}` : errMessage,
        });
      }
      await withSourceWriteLock(sourceId, async () => {
        const failed: LinkSourceRecord = {
          ...initial,
          url: currentUrl,
          platform: currentPlatform,
          status: "FAILED",
          errorCode: apiErr?.code ?? "LINK_UNREACHABLE",
          errorReason: reason,
          errorMessage: sanitizeDiagnosticText(errMessage),
          logs: [...liveLogs],
          updatedAt: new Date().toISOString(),
        };
        await writeMeta(metaRel, failed).catch(() => {});
      });
    } finally {
      clearTimeout(extractTimeout);
      if (initWatchdogTimer) {
        clearTimeout(initWatchdogTimer);
        initWatchdogTimer = null;
      }
      activeLinkControllers.delete(sourceId);
      queuedLinkDownloads = Math.max(0, queuedLinkDownloads - 1);
      if (work) {
        await fs.rm(dlOutAbs, { force: true }).catch(() => {});
        await fs.rm(`${dlOutAbs}.part`, { force: true }).catch(() => {});
        await work.cleanup();
      }
      if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
      const prev = activeDownloadsByUser.get(opts.userId) ?? 1;
      if (prev <= 1) activeDownloadsByUser.delete(opts.userId);
      else activeDownloadsByUser.set(opts.userId, prev - 1);
      pruneOldUserLinkSources(opts.userId).catch(() => {});
    }
  };

  // Keep link extraction single-flight on the small Render web process. The
  // metadata row is returned immediately; accepted downloads run FIFO so a burst
  // cannot launch multiple yt-dlp/FFmpeg child processes at once.
  const backgroundTask = linkDownloadTail.then(runDownload, runDownload);
  linkDownloadTail = backgroundTask.then(() => undefined, () => undefined);
  if (opts.waitUntil) {
    opts.waitUntil(backgroundTask);
  } else {
    // Node fallback for local/Render runtimes; Cloudflare callers must supply ctx.waitUntil.
    queueMicrotask(() => { void backgroundTask; });
  }

  return initial;
}

export async function cancelLinkSourceDownload(
  userId: string,
  sourceId: string,
): Promise<LinkSourceRecord> {
  const current = await readLinkSource(userId, sourceId);
  const { metaRel, mediaRel, mediaAbs } = sourceRelPaths(userId, sourceId);

  const active = activeLinkControllers.get(sourceId);
  if (active && active.userId === userId) {
    active.markCancelled();
    active.controller.abort();
  }

  await fs.rm(mediaAbs, { force: true }).catch(() => {});
  await fs.rm(`${mediaAbs}.part`, { force: true }).catch(() => {});
  await storage.remove(mediaRel).catch(() => {});

  if (current.status === "READY" || current.status === "FAILED" || current.status === "CANCELLED") {
    return current;
  }

  return withSourceWriteLock(sourceId, async () => {
    const latest = await readLinkSource(userId, sourceId).catch(() => current);
    if (latest.status === "READY" || latest.status === "FAILED" || latest.status === "CANCELLED") {
      return latest;
    }
    const nextLogs: LinkDownloadLogEntry[] = [
      ...(latest.logs ?? []),
      {
        ts: new Date().toISOString(),
        level: "warn",
        step: "cancel",
        detail: "Download cancelled by user.",
      },
    ];
    const updated: LinkSourceRecord = {
      ...latest,
      status: "CANCELLED",
      errorCode: "JOB_CANCELLED",
      errorReason: "CANCELLED",
      errorMessage: "Link download cancelled.",
      logs: nextLogs,
      updatedAt: new Date().toISOString(),
    };
    await writeMeta(metaRel, updated);
    return updated;
  });
}

export async function completeDirectUploadSource(opts: {
  userId: string;
  sourceId: string;
  maxUploadBytes: number;
}): Promise<LinkSourceRecord> {
  return withSourceWriteLock(opts.sourceId, async () => {
    // Serialize completion with final chunk metadata commits before reading status.
    const initialRecord = await readLinkSource(opts.userId, opts.sourceId);
    if (initialRecord.kind !== "UPLOAD") {
      throw new ApiError("JOB_NOT_READY", "This source is not a file upload.");
    }

    const { mediaRel, metaRel } = sourceRelPaths(opts.userId, opts.sourceId);
    const st = await storage.stat(mediaRel).catch(() => null);
    const declaredBytes = initialRecord.totalBytes ?? 0;
    const actualBytes = st?.size ?? 0;
    const mismatch = `Uploaded file byte count mismatch: expected ${declaredBytes} bytes, received ${actualBytes} bytes.`;

    if (initialRecord.status === "READY") {
      if (declaredBytes > 0 && actualBytes === declaredBytes) return initialRecord;
      throw new ApiError("UPLOAD_INCOMPLETE", mismatch, {
        expectedBytes: declaredBytes,
        receivedBytes: actualBytes,
      });
    }
    if (initialRecord.status !== "UPLOADING") {
      throw new ApiError(
        "JOB_NOT_READY",
        `Upload cannot be completed from status ${initialRecord.status}.`,
        { status: initialRecord.status },
      );
    }
    if (actualBytes <= 0 || !st || declaredBytes <= 0 || actualBytes !== declaredBytes) {
      throw new ApiError("UPLOAD_INCOMPLETE", mismatch, {
        expectedBytes: declaredBytes,
        receivedBytes: actualBytes,
      });
    }
    if (actualBytes > opts.maxUploadBytes) {
      await storage.remove(mediaRel).catch(() => {});
      throw new ApiError("UPLOAD_SIZE_EXCEEDED", "The uploaded file exceeds the maximum allowed size.");
    }

    const mediaKind = initialRecord.sourceKind === "AUDIO" ? "AUDIO" : "VIDEO";
    const headBuf = await storage.readRange(mediaRel, 0, 64).catch(() => Buffer.alloc(0));
    const detectedFormat = detectMediaFormat(headBuf, mediaKind);
    if (!detectedFormat) {
      await storage.remove(mediaRel).catch(() => {});
      throw new ApiError(
        "SOURCE_UNSUPPORTED",
        mediaKind === "AUDIO"
          ? "This audio file type is not supported. Use WAV, MP3, OGG or AAC."
          : "This file type is not supported. Use MP4, MOV, MKV or WebM.",
      );
    }

    const updated: LinkSourceRecord = {
      ...initialRecord,
      status: "READY",
      bytes: actualBytes,
      totalBytes: declaredBytes,
      receivedBytes: actualBytes,
      uploadedRanges: [[0, actualBytes]],
      format: detectedFormat,
      errorCode: null,
      errorReason: null,
      errorMessage: null,
      updatedAt: new Date().toISOString(),
    };
    await writeMeta(metaRel, updated);
    return updated;
  });
}
