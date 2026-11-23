import fs from "node:fs/promises";
import path from "node:path";
import { ApiError } from "@alice/core/errors";
import { isAllowedSourceUrl } from "@alice/core/upload";
import { detectLinkPlatform, defaultMediaTools, probeLinkMeta, type LinkMeta } from "@alice/pipeline";
import { randomToken } from "@/lib/session";
import { resolveSafeStoragePath } from "@/lib/storage";

export const LINK_SOURCE_ID_RE = /^src_[A-Za-z0-9_-]{8,64}$/;
const SAFE_USER_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export type LinkSourceStatus = "DOWNLOADING" | "READY" | "FAILED";

export type LinkSourceRecord = {
  sourceId: string;
  userId: string;
  url: string;
  platform: LinkMeta["platform"];
  title: string | null;
  status: LinkSourceStatus;
  durationSeconds: number | null;
  bytes: number | null;
  format: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
};

const activeDownloadsByUser = new Map<string, number>();

export function assertValidSourceId(sourceId: string): string {
  if (!LINK_SOURCE_ID_RE.test(sourceId)) {
    throw new ApiError("NOT_FOUND", "Link source not found.");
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
  const { metaAbs } = sourceRelPaths(userId, sourceId);
  const raw = await fs.readFile(metaAbs, "utf8").catch(() => null);
  if (!raw) {
    throw new ApiError("NOT_FOUND", "Link source not found.");
  }
  let parsed: LinkSourceRecord;
  try {
    parsed = JSON.parse(raw) as LinkSourceRecord;
  } catch {
    throw new ApiError("NOT_FOUND", "Link source metadata corrupt.");
  }
  if (parsed.userId !== userId || parsed.sourceId !== sourceId) {
    throw new ApiError("NOT_FOUND", "Link source not found.");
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
  const cutoff = Date.now() - 6 * 60 * 60 * 1000;
  for (const name of entries) {
    const abs = path.join(dir, name);
    const stat = await fs.stat(abs).catch(() => null);
    if (stat && stat.mtimeMs < cutoff) {
      await fs.rm(abs, { force: true }).catch(() => {});
    }
  }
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
    url: opts.url,
    platform,
    title: null,
    status: "DOWNLOADING",
    durationSeconds: null,
    bytes: null,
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
