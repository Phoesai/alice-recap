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
  detectLinkPlatform,
  defaultMediaTools,
  parseYtDlpProgressLine,
  probeLinkMeta,
  resolvePlatformEnvCookies,
  resolveShortMediaUrl,
  type LinkMeta,
  type ParsedYtDlpProgress,
} from "@alice/pipeline";
import { randomToken } from "@/lib/session";
import { readUserSourceCookies } from "@/lib/source-cookies";
import { resolveSafeStoragePath, storage } from "@/lib/storage";

export const LINK_SOURCE_ID_RE = /^src_[A-Za-z0-9_-]{8,64}$/;
const SAFE_USER_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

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

export function toPublicSourceRecord(s: LinkSourceRecord): PublicSourceRecord {
  const derivedPercent =
    typeof s.downloadPercent === "number" && Number.isFinite(s.downloadPercent)
      ? Math.max(0, Math.min(100, Math.round(s.downloadPercent)))
      : s.status === "READY"
        ? 100
        : s.kind === "UPLOAD" && s.totalBytes && s.totalBytes > 0
          ? Math.min(100, Math.round(((s.receivedBytes ?? 0) / s.totalBytes) * 100))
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
  await storage.writeFile(metaRel, JSON.stringify(record), {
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
}): Promise<LinkSourceRecord> {
  const existing = await listUserSources(opts.userId);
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
      const contentType = mediaKind === "AUDIO" ? "audio/wav" : "video/mp4";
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

export async function startLinkSourceDownload(opts: {
  userId: string;
  url: string;
  maxLenMin: number;
  cookiesText?: string | null;
  dbCookiesText?: string | null;
  aiMock: boolean;
  initialLogs?: LinkDownloadLogEntry[];
}): Promise<LinkSourceRecord> {
  if (!isAllowedSourceUrl(opts.url)) {
    throw new ApiError("LINK_UNREACHABLE", "Could not read that link. Try uploading the file instead.");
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

  await writeMeta(metaRel, initial);
  activeDownloadsByUser.set(opts.userId, currentActive + 1);

  const controller = new AbortController();
  let cancelledByUser = false;
  activeLinkControllers.set(sourceId, {
    userId: opts.userId,
    controller,
    markCancelled: () => {
      cancelledByUser = true;
    },
  });

  const runDownload = async () => {
    let settled = false;
    let flushTimer: ReturnType<typeof setTimeout> | null = null;
    const isR2 = storage.driver === "r2";
    const work = isR2 ? await createScopedTempDir("alice-link-dl-") : null;
    const dlOutAbs = work ? path.join(work.dir, `${sourceId}.mp4`) : mediaAbs;
    let currentUrl = canonicalInputUrl;
    let currentPlatform = initialPlatform;
    const startedAtMs = Date.now();
    let liveDownloadPercent: number | null = 0;
    let liveDownloadSpeed: string | null = null;
    let liveDownloadEta: string | null = null;

    const parseTelemetryFromDetail = (detail: string) => {
      const rawYt = parseYtDlpProgressLine(detail);
      if (rawYt) {
        liveDownloadPercent = Math.max(liveDownloadPercent ?? 0, Math.round(rawYt.percent));
        if (rawYt.speed) liveDownloadSpeed = rawYt.speed;
        if (rawYt.eta) liveDownloadEta = rawYt.eta;
        return;
      }
      const fmtMatch = detail.match(
        /Download\s+(\d+(?:\.\d+)?)%(?:\s+of\s+[^\s·]+)?(?:\s*·\s*([^·\s]+(?:\/s)?))?(?:\s*·\s*ETA\s+([^\s·]+))?/i,
      );
      if (fmtMatch) {
        const pct = Number.parseFloat(fmtMatch[1]!);
        if (Number.isFinite(pct)) {
          liveDownloadPercent = Math.max(liveDownloadPercent ?? 0, Math.min(100, Math.round(pct)));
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
      liveDownloadPercent = Math.max(liveDownloadPercent ?? 0, Math.min(100, Math.round(prog.percent)));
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
      const dbCookies = requestCookies
        ? null
        : opts.dbCookiesText?.trim() ||
          (await readUserSourceCookies(opts.userId, canonicalInputUrl).catch(() => null));
      const initialCookies =
        requestCookies ?? dbCookies ?? resolvePlatformEnvCookies(canonicalInputUrl).cookiesText;

      if (controller.signal.aborted || cancelledByUser) {
        throw new DOMException("Cancelled", "AbortError");
      }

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
      const effectiveProbeCookies =
        requestCookies ??
        resolvedDbCookies ??
        resolvePlatformEnvCookies(resolvedUrl).cookiesText;

      const [metaInfo, probeResult] = await Promise.all([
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
          dbCookiesText: resolvedDbCookies,
          aiMock: opts.aiMock,
          signal: controller.signal,
          onLog: onLiveLog,
          onProgress: onLiveProgress,
        }),
      ]);

      if (controller.signal.aborted || cancelledByUser) {
        throw new DOMException("Cancelled", "AbortError");
      }

      const stat = await fs.stat(dlOutAbs);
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
      activeLinkControllers.delete(sourceId);
      await work?.cleanup();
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

  setImmediate(() => {
    void runDownload();
  });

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
  const initialRecord = await readLinkSource(opts.userId, opts.sourceId);
  if (initialRecord.kind !== "UPLOAD") {
    throw new ApiError("JOB_NOT_READY", "This source is not a file upload.");
  }
  if (initialRecord.status === "READY") {
    return initialRecord;
  }
  if (initialRecord.status !== "UPLOADING") {
    throw new ApiError("JOB_NOT_READY", "This source upload cannot be completed.");
  }

  const { mediaRel, metaRel } = sourceRelPaths(opts.userId, opts.sourceId);
  const st = await storage.stat(mediaRel).catch(() => null);
  if (!st || st.size <= 0) {
    throw new ApiError(
      "UPLOAD_INCOMPLETE",
      "Uploaded file was not found in cloud storage. Please retry.",
    );
  }
  if (st.size > opts.maxUploadBytes) {
    await deleteLinkSource(opts.userId, opts.sourceId).catch(() => {});
    throw new ApiError("UPLOAD_SIZE_EXCEEDED", "The file is larger than the limit.");
  }
  if (initialRecord.totalBytes && st.size !== initialRecord.totalBytes) {
    throw new ApiError(
      "UPLOAD_INCOMPLETE",
      "Uploaded file size does not match declared size. Please retry.",
    );
  }

  const mediaKind = initialRecord.sourceKind === "AUDIO" ? "AUDIO" : "VIDEO";
  const headBuf = await storage.readRange(mediaRel, 0, 64).catch(() => Buffer.alloc(0));
  const detectedFormat = detectMediaFormat(headBuf, mediaKind);
  if (!detectedFormat) {
    await deleteLinkSource(opts.userId, opts.sourceId).catch(() => {});
    throw new ApiError(
      "SOURCE_UNSUPPORTED",
      mediaKind === "AUDIO"
        ? "This audio file type is not supported. Use WAV, MP3, OGG or AAC."
        : "This file type is not supported. Use MP4, MOV, MKV or WebM.",
    );
  }

  return withSourceWriteLock(opts.sourceId, async () => {
    const latest = await readLinkSource(opts.userId, opts.sourceId);
    if (latest.status === "READY") return latest;
    const updated: LinkSourceRecord = {
      ...latest,
      status: "READY",
      bytes: st.size,
      receivedBytes: st.size,
      uploadedRanges: [[0, st.size]],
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
