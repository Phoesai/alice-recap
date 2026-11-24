import fs from "node:fs/promises";
import path from "node:path";
import { ApiError } from "@alice/core/errors";
import { detectMediaFormat, isAllowedSourceUrl } from "@alice/core/upload";
import { detectLinkPlatform, defaultMediaTools, probeLinkMeta, type LinkMeta } from "@alice/pipeline";
import { randomToken } from "@/lib/session";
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
  lastModified?: number | null;
  format: string | null;
  errorCode: string | null;
  errorMessage: string | null;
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

export function assertValidSourceId(sourceId: string): string {
  if (!LINK_SOURCE_ID_RE.test(sourceId)) {
    throw new ApiError("NOT_FOUND", "Source not found.");
  }
  return sourceId;
}

function sourceRelPaths(userId: string, sourceId: string) {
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
  const tmp = `${metaAbs}.${randomToken(4)}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(record), "utf8");
  await fs.rename(tmp, metaAbs);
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
    const st = await fs.stat(mediaAbs).catch(() => null);
    parsed.receivedBytes = st?.isFile() ? st.size : 0;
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
  const { metaAbs, mediaAbs } = sourceRelPaths(userId, sourceId);
  await Promise.all([
    fs.rm(metaAbs, { force: true }).catch(() => {}),
    fs.rm(mediaAbs, { force: true }).catch(() => {}),
  ]);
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
  // Check for existing resumable upload matching file metadata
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
    const received = st?.isFile() ? st.size : 0;
    if (received === opts.size && match.status !== "READY") {
      const ready: LinkSourceRecord = {
        ...match,
        status: "READY",
        bytes: received,
        receivedBytes: received,
        updatedAt: new Date().toISOString(),
      };
      await writeMeta(metaAbs, ready);
      return ready;
    }
    return {
      ...match,
      receivedBytes: received,
    };
  }

  const sourceId = `src_${randomToken(10)}`;
  const { metaAbs } = sourceRelPaths(opts.userId, sourceId);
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
  return withSourceWriteLock(opts.sourceId, async () => {
    const record = await readLinkSource(opts.userId, opts.sourceId);
    if (record.kind !== "UPLOAD" || record.status !== "UPLOADING") {
      throw new ApiError("JOB_NOT_READY", "This source is not accepting file chunks.");
    }
    const { mediaAbs, metaAbs } = sourceRelPaths(opts.userId, opts.sourceId);
    await fs.mkdir(path.dirname(mediaAbs), { recursive: true });
    const st = await fs.stat(mediaAbs).catch(() => null);
    const receivedSoFar = st?.isFile() ? st.size : 0;

    if (opts.offset !== receivedSoFar) {
      return { conflict: true, received: receivedSoFar };
    }

    const nextReceived = opts.offset + opts.chunk.length;
    if (nextReceived > opts.maxUploadBytes) {
      throw new ApiError("UPLOAD_SIZE_EXCEEDED", "The file is larger than the limit.");
    }
    if (record.totalBytes && nextReceived > record.totalBytes) {
      throw new ApiError("UPLOAD_SIZE_EXCEEDED", "Upload exceeds declared file size.");
    }

    let detectedFormat = record.format;
    if (opts.offset === 0) {
      const mediaKind = record.sourceKind === "AUDIO" ? "AUDIO" : "VIDEO";
      const fmt = detectMediaFormat(opts.chunk, mediaKind);
      if (!fmt) {
        throw new ApiError(
          "SOURCE_UNSUPPORTED",
          "This file type is not supported. Use MP4, MOV, MKV or WebM.",
        );
      }
      detectedFormat = fmt;
    }

    const fh = await fs.open(mediaAbs, opts.offset === 0 ? "w" : "r+");
    try {
      await fh.write(opts.chunk, 0, opts.chunk.length, opts.offset);
    } finally {
      await fh.close().catch(() => {});
    }

    const isDone = Boolean(record.totalBytes && nextReceived >= record.totalBytes);
    const updated: LinkSourceRecord = {
      ...record,
      status: isDone ? "READY" : "UPLOADING",
      bytes: isDone ? nextReceived : null,
      receivedBytes: nextReceived,
      format: detectedFormat,
      updatedAt: new Date().toISOString(),
    };

    if (isDone || opts.offset === 0) {
      await writeMeta(metaAbs, updated);
    }

    return {
      conflict: false,
      received: nextReceived,
      status: updated.status,
      record: updated,
    };
  });
}

export async function startLinkSourceDownload(opts: {
  userId: string;
  url: string;
  maxLenMin: number;
  aiMock: boolean;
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
  const platform = detectLinkPlatform(opts.url);

  const initial: LinkSourceRecord = {
    sourceId,
    userId: opts.userId,
    kind: "LINK",
    sourceKind: "VIDEO",
    url: opts.url,
    platform,
    title: null,
    status: "DOWNLOADING",
    durationSeconds: null,
    bytes: null,
    totalBytes: null,
    receivedBytes: null,
    lastModified: null,
    format: null,
    errorCode: null,
    errorMessage: null,
    createdAt: now,
    updatedAt: now,
  };

  await writeMeta(metaAbs, initial);
  activeDownloadsByUser.set(opts.userId, currentActive + 1);

  const runDownload = async () => {
    try {
      const [metaInfo, probeResult] = await Promise.all([
        probeLinkMeta({ url: opts.url, aiMock: opts.aiMock }).catch(() => ({
          platform,
          title: null,
          durationSeconds: null,
        })),
        defaultMediaTools.downloadLink({
          url: opts.url,
          outAbsPath: mediaAbs,
          maxLenMin: opts.maxLenMin,
          includeVideo: true,
          aiMock: opts.aiMock,
        }),
      ]);

      const stat = await fs.stat(mediaAbs);
      const completed: LinkSourceRecord = {
        ...initial,
        title: metaInfo.title ?? null,
        status: "READY",
        durationSeconds: probeResult.durationSeconds,
        bytes: stat.size,
        totalBytes: stat.size,
        receivedBytes: stat.size,
        format: probeResult.format,
        updatedAt: new Date().toISOString(),
      };
      await writeMeta(metaAbs, completed);
    } catch (err) {
      await fs.rm(mediaAbs, { force: true }).catch(() => {});
      const apiErr = err instanceof ApiError ? err : null;
      const failed: LinkSourceRecord = {
        ...initial,
        status: "FAILED",
        errorCode: apiErr?.code ?? "LINK_UNREACHABLE",
        errorMessage:
          apiErr?.message ?? "Could not download this video link. Try uploading the file instead.",
        updatedAt: new Date().toISOString(),
      };
      await writeMeta(metaAbs, failed).catch(() => {});
    } finally {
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
