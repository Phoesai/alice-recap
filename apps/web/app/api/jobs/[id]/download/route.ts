import { type NextRequest } from "next/server";
import { prisma } from "@alice/db";
import { ApiError } from "@alice/core/errors";
import { detectImageUploadFormat } from "@alice/core/payments";
import type { RecapSplitPart } from "@alice/core/pipeline";
import { isPrismaConnectivityError, requireLocalSoloOrAuth } from "@/lib/auth";
import { verifyDownloadToken, type DownloadKind } from "@/lib/download-token";
import { isLocalSoloModeEnabled } from "@/lib/env";
import { jsonError } from "@/lib/http";
import { isLocalSoloJobId, readLocalSoloJob } from "@/lib/local-solo-jobs";
import { storage } from "@/lib/storage";
import { streamStorageResponse } from "@/lib/stream-storage";

export const dynamic = "force-dynamic";

const MIME_BY_KIND: Partial<Record<DownloadKind, { mime: string; ext: string }>> = {
  srt: { mime: "application/x-subrip; charset=utf-8", ext: "srt" },
  narration: { mime: "audio/wav", ext: "wav" },
  script: { mime: "text/plain; charset=utf-8", ext: "txt" },
  video: { mime: "video/mp4", ext: "mp4" },
  thumb: { mime: "image/jpeg", ext: "jpg" },
  postkit: { mime: "text/plain; charset=utf-8", ext: "txt" },
  part: { mime: "video/mp4", ext: "mp4" },
};

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const ctx = await requireLocalSoloOrAuth(request);
    const { id } = await context.params;
    const token = request.nextUrl.searchParams.get("token") ?? "";
    const kind = (request.nextUrl.searchParams.get("kind") ?? "srt") as DownloadKind;
    const partParam = request.nextUrl.searchParams.get("part");

    const payload = verifyDownloadToken(token);
    if (!payload || payload.jobId !== id || payload.kind !== kind) {
      throw new ApiError("FORBIDDEN", "Invalid or expired download link.");
    }

    // §15.3 #6: Stealing a download URL and using it as another user -> 403
    if (payload.userId !== ctx.user.id) {
      throw new ApiError("FORBIDDEN", "You do not have permission to use this download link.");
    }

    let job:
      | {
          id: string;
          userId: string;
          status: string;
          sourceName: string | null;
          script: unknown;
          srtPath: string | null;
          outputPath: string | null;
          thumbPath: string | null;
          postKitPath: string | null;
        }
      | null = null;

    if (isLocalSoloJobId(id)) {
      const local = await readLocalSoloJob(ctx.user.id, id);
      if (local) {
        job = {
          id: local.id,
          userId: local.userId,
          status: local.status,
          sourceName: local.sourceName,
          script: local.script,
          srtPath: local.srtPath,
          outputPath: local.videoPath,
          thumbPath: local.thumbPath,
          postKitPath: local.postKitPath,
        };
      }
    } else {
      try {
        job = await prisma.job.findUnique({ where: { id } });
      } catch (err) {
        if (
          (isLocalSoloModeEnabled() || process.env.NODE_ENV !== "production") &&
          isPrismaConnectivityError(err)
        ) {
          const local = await readLocalSoloJob(ctx.user.id, id);
          if (local) {
            job = {
              id: local.id,
              userId: local.userId,
              status: local.status,
              sourceName: local.sourceName,
              script: local.script,
              srtPath: local.srtPath,
              outputPath: local.videoPath,
              thumbPath: local.thumbPath,
              postKitPath: local.postKitPath,
            };
          }
        } else {
          throw err;
        }
      }
    }

    if (!job || job.userId !== ctx.user.id) {
      throw new ApiError("FORBIDDEN", "You do not have permission to download this file.");
    }

    if (job.status === "EXPIRED") {
      throw new ApiError("JOB_EXPIRED", "This job has expired.");
    }

    let relPath: string | null | undefined;
    let suffix = "";
    if (kind === "part") {
      const reqPart = Number.parseInt(partParam ?? String(payload.part ?? ""), 10);
      if (!Number.isInteger(reqPart) || reqPart < 1 || payload.part !== reqPart) {
        throw new ApiError("FORBIDDEN", "Invalid split part token.");
      }
      const script = (job.script as { splitParts?: RecapSplitPart[] } | null) ?? null;
      const found = script?.splitParts?.find((p) => p.index === reqPart);
      relPath = found?.path ?? `jobs/${job.id}/parts/part_${String(reqPart).padStart(3, "0")}.mp4`;
      suffix = `.part${reqPart}`;
    } else {
      const pathByKind: Partial<Record<DownloadKind, string | null>> = {
        narration: `jobs/${job.id}/narration.wav`,
        script: `jobs/${job.id}/script.txt`,
        srt: job.srtPath,
        video: job.outputPath,
        thumb: job.thumbPath,
        postkit: job.postKitPath,
      };
      relPath = pathByKind[kind];
    }

    if (!relPath) {
      throw new ApiError("NOT_FOUND", "Artifact not found.");
    }

    let meta = MIME_BY_KIND[kind] ?? { mime: "application/octet-stream", ext: "bin" };
    if (kind === "thumb") {
      const head = await storage.readRange(relPath, 0, 16).catch(() => null);
      if (head) {
        const detectedImg = detectImageUploadFormat(head);
        if (detectedImg === "png") meta = { mime: "image/png", ext: "png" };
        else if (detectedImg === "webp") meta = { mime: "image/webp", ext: "webp" };
        else meta = { mime: "image/jpeg", ext: "jpg" };
      }
    }
    const baseName = (job.sourceName ?? job.id).replace(/[^a-zA-Z0-9._-]/g, "_");
    const filename = `${baseName}${suffix}.${meta.ext}`;

    return streamStorageResponse({
      relPath,
      rangeHeader: request.headers.get("range"),
      contentType: meta.mime,
      contentDisposition: `attachment; filename="${filename}"`,
      cacheControl: "private, no-store",
      notFoundMessage: "Artifact not found.",
    });
  } catch (err) {
    return jsonError(err);
  }
}
