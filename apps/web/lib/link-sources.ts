import fs from "node:fs/promises";
import path from "node:path";
import { ApiError } from "@alice/core/errors";
import {
  detectMediaFormat,
  isAllowedSourceUrl,
  sanitizeDiagnosticText,
  type LinkDownloadLogEntry,
} from "@alice/core/upload";
import {
  detectLinkPlatform,
  defaultMediaTools,
  probeLinkMeta,
  resolvePlatformEnvCookies,
  resolveShortMediaUrl,
  type LinkMeta,
} from "@alice/pipeline";
import { randomToken } from "@/lib/session";
import { readUserSourceCookies } from "@/lib/source-cookies";
import { resolveSafeStoragePath } from "@/lib/storage";

export const LINK_SOURCE_ID_RE = /^src_[A-Za-z0-9_-]{8,64}$/;
const SAFE_USER_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export type LinkSourceStatus = "UPLOADING" | "DOWNLOADING" | "READY" | "FAILED";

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
  logs?: LinkDownloadLogEntry[];
  createdAt: string;
  updatedAt: string;
};

const activeDownloadsByUser = new Map<string, number>();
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

async function writeMeta(metaAbs: string, record: LinkSourceRecord): Promise<void> {
  await fs.mkdir(path.dirname(metaAbs), { recursive: true });
  const payload = JSON.stringify(record);
  const tmp = `${metaAbs}.${randomToken(4)}.tmp`;
  await fs.writeFile(tmp, payload, "utf8");
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      await fs.rename(tmp, metaAbs);
      return;
    } catch (err) {
      const code = (err as { code?: string } | null)?.code;
      if ((code === "EPERM" || code === "EBUSY" || code === "EACCES") && attempt < 4) {
        await new Promise((r) => setTimeout(r, 15 * (attempt + 1)));
        continue;
      }
      if (code === "EPERM" || code === "EBUSY" || code === "EACCES") {
        await fs.writeFile(metaAbs, payload, "utf8");
        await fs.rm(tmp, { force: true }).catch(() => {});
        return;
      }
      await fs.rm(tmp, { force: true }).catch(() => {});
      throw err;
    }
  }
}

export async function readLinkSource(userId: string, sourceId: string): Promise<LinkSourceRecord> {
  const { metaAbs, mediaAbs } = sourceRelPaths(userId, sourceId);
  const raw = await fs.readFile(metaAbs, "utf8").catch(() => null);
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
      const st = await fs.stat(mediaAbs).catch(() => null);
      const sz = st?.isFile() ? st.size : 0;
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
  const { metaAbs } = sourceRelPaths(userId, sourceId);
  const dir = path.dirname(metaAbs);
  const entries = await fs.readdir(dir).catch(() => []);
  const prefix = `${sourceId}.`;
  await Promise.all(
    entries
      .filter((name) => name.startsWith(prefix))
      .map((name) => fs.rm(path.join(dir, name), { force: true }).catch(() => {})),
  );
}

async function pruneOldUserLinkSources(userId: string): Promise<void> {
  if (!SAFE_USER_ID_RE.test(userId)) return;
  const dir = resolveSafeStoragePath(path.posix.join("sources", userId));
  const entries = await fs.readdir(dir).catch(() => []);
  const cutoff = Date.now() - 24 * 60 * 60 * 1000;
  for (const name of entries) {
    const abs = path.join(dir, name);
    const stat = await fs.stat(abs).catch(() => null);
    if (stat && stat.mtimeMs < cutoff) {
      await fs.rm(abs, { force: true }).catch(() => {});
    }
  }
}

export async function listUserSources(userId: string): Promise<LinkSourceRecord[]> {
  if (!SAFE_USER_ID_RE.test(userId)) return [];
  const dir = resolveSafeStoragePath(path.posix.join("sources", userId));
  const entries = await fs.readdir(dir).catch(() => []);
  const out: LinkSourceRecord[] = [];
  for (const name of entries) {
    if (!name.endsWith(".json")) continue;
    const sourceId = name.slice(0, -5);
    if (!LINK_SOURCE_ID_RE.test(sourceId)) continue;
    try {
      const rec = await readLinkSource(userId, sourceId);
      if (rec.status === "READY") {
        const { mediaAbs } = sourceRelPaths(userId, sourceId);
        const st = await fs.stat(mediaAbs).catch(() => null);
        if (!st?.isFile() || st.size <= 0) {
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
    const { mediaAbs, metaAbs } = sourceRelPaths(opts.userId, match.sourceId);
    const st = await fs.stat(mediaAbs).catch(() => null);
    if (!st?.isFile()) {
      await fs.mkdir(path.dirname(mediaAbs), { recursive: true });
      const fh = await fs.open(mediaAbs, "w");
      await fh.close().catch(() => {});
      const reset: LinkSourceRecord = {
        ...match,
        status: "UPLOADING",
        bytes: null,
        receivedBytes: 0,
        uploadedRanges: [],
        updatedAt: new Date().toISOString(),
      };
      await writeMeta(metaAbs, reset);
      return reset;
    }

    const ranges = Array.isArray(match.uploadedRanges)
      ? match.uploadedRanges
      : st.size > 0
        ? ([[0, st.size]] as Array<[number, number]>)
        : [];
    const received = rangesTotalBytes(ranges);
    const complete =
      ranges.length === 1 && ranges[0]![0] === 0 && ranges[0]![1] === opts.size;

    if (complete && match.status !== "READY") {
      const ready: LinkSourceRecord = {
        ...match,
        status: "READY",
        bytes: opts.size,
        receivedBytes: opts.size,
        uploadedRanges: ranges,
        updatedAt: new Date().toISOString(),
      };
      await writeMeta(metaAbs, ready);
      return ready;
    }
    return {
      ...match,
      uploadedRanges: ranges,
      receivedBytes: received,
    };
  }

  const sourceId = `src_${randomToken(10)}`;
  const { metaAbs, mediaAbs } = sourceRelPaths(opts.userId, sourceId);
  await fs.mkdir(path.dirname(mediaAbs), { recursive: true });
  const fh = await fs.open(mediaAbs, "w");
  await fh.close().catch(() => {});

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
  await writeMeta(metaAbs, initial);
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

  const { mediaAbs, metaAbs } = sourceRelPaths(opts.userId, opts.sourceId);
  await fs.mkdir(path.dirname(mediaAbs), { recursive: true });
  const fh = await fs.open(mediaAbs, "r+").catch(async () => fs.open(mediaAbs, "w+"));
  try {
    await fh.write(opts.chunk, 0, opts.chunk.length, opts.offset);
  } finally {
    await fh.close().catch(() => {});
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
    if (isDone && !finalFormat) {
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

    await writeMeta(metaAbs, updated);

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
  const { metaAbs, mediaAbs } = sourceRelPaths(opts.userId, sourceId);
  const now = new Date().toISOString();
  const requestCookies = opts.cookiesText?.trim() || null;
  const dbCookies = requestCookies
    ? null
    : opts.dbCookiesText?.trim() ||
      (await readUserSourceCookies(opts.userId, opts.url).catch(() => null));
  const resolvedCookies =
    requestCookies ?? dbCookies ?? resolvePlatformEnvCookies(opts.url).cookiesText;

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

  const resolvedUrl = await resolveShortMediaUrl(opts.url, {
    cookiesText: resolvedCookies,
    aiMock: opts.aiMock,
    onLog: pushLogEntry,
  });
  const platform = detectLinkPlatform(resolvedUrl);

  if (liveLogs.length === 0) {
    pushLogEntry({
      ts: now,
      level: "info",
      step: "init",
      detail: `Queued ${platform} extraction (${new URL(resolvedUrl).hostname})...`,
    });
  }

  const initial: LinkSourceRecord = {
    sourceId,
    userId: opts.userId,
    kind: "LINK",
    sourceKind: "VIDEO",
    url: resolvedUrl,
    platform,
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

  await writeMeta(metaAbs, initial);
  activeDownloadsByUser.set(opts.userId, currentActive + 1);

  const runDownload = async () => {
    let settled = false;
    let flushTimer: ReturnType<typeof setTimeout> | null = null;

    const flushLogsSnapshot = async () => {
      await withSourceWriteLock(sourceId, async () => {
        if (settled) return;
        const current = await readLinkSource(opts.userId, sourceId).catch(() => initial);
        if (current.status !== "DOWNLOADING") return;
        await writeMeta(metaAbs, {
          ...current,
          logs: [...liveLogs],
          updatedAt: new Date().toISOString(),
        });
      });
    };

    const onLiveLog = (entry: LinkDownloadLogEntry) => {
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
        }, 180);
      }
    };

    try {
      const resolvedDbCookies =
        requestCookies || resolvedUrl === opts.url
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
          onLog: onLiveLog,
        }).catch(() => ({
          platform,
          title: null,
          durationSeconds: null,
        })),
        defaultMediaTools.downloadLink({
          url: resolvedUrl,
          outAbsPath: mediaAbs,
          maxLenMin: opts.maxLenMin,
          includeVideo: true,
          cookiesText: requestCookies,
          dbCookiesText: resolvedDbCookies,
          aiMock: opts.aiMock,
          onLog: onLiveLog,
        }),
      ]);

      const stat = await fs.stat(mediaAbs);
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
          title: metaInfo.title ?? null,
          status: "READY",
          durationSeconds: probeResult.durationSeconds,
          bytes: stat.size,
          totalBytes: stat.size,
          receivedBytes: stat.size,
          uploadedRanges: [[0, stat.size]],
          format: probeResult.format,
          errorReason: null,
          logs: [...liveLogs],
          updatedAt: new Date().toISOString(),
        };
        await writeMeta(metaAbs, completed);
      });
    } catch (err) {
      settled = true;
      if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
      await fs.rm(mediaAbs, { force: true }).catch(() => {});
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
          status: "FAILED",
          errorCode: apiErr?.code ?? "LINK_UNREACHABLE",
          errorReason: reason,
          errorMessage: sanitizeDiagnosticText(errMessage),
          logs: [...liveLogs],
          updatedAt: new Date().toISOString(),
        };
        await writeMeta(metaAbs, failed).catch(() => {});
      });
    } finally {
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
