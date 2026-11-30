import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@alice/db";
import { ApiError } from "@alice/core/errors";
import { CHUNK_SIZE, detectMediaFormat } from "@alice/core/upload";
import { isPrismaConnectivityError, requireLocalSoloOrAuth } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { isLocalSoloModeEnabled } from "@/lib/env";
import { jsonError } from "@/lib/http";
import { maxUploadBytes } from "@/lib/jobs";
import { isLocalSoloJobId, readLocalSoloJob } from "@/lib/local-solo-jobs";
import { storage } from "@/lib/storage";
import { streamStorageResponse } from "@/lib/stream-storage";

export const dynamic = "force-dynamic";

function guessPreviewMime(name: string | null | undefined, sourceKind: string): string {
  const lower = (name ?? "").toLowerCase();
  if (lower.endsWith(".webm")) return sourceKind === "AUDIO" ? "audio/webm" : "video/webm";
  if (lower.endsWith(".mov")) return "video/quicktime";
  if (lower.endsWith(".mkv")) return "video/x-matroska";
  if (lower.endsWith(".mp3")) return "audio/mpeg";
  if (lower.endsWith(".wav")) return "audio/wav";
  if (lower.endsWith(".m4a")) return "audio/mp4";
  return sourceKind === "AUDIO" ? "audio/mpeg" : "video/mp4";
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const ctx = await requireLocalSoloOrAuth(request);
    const { id } = await context.params;

    let job:
      | {
          id: string;
          userId: string;
          status: string;
          mode: string;
          sourceKind: string;
          sourceName: string | null;
          sourcePath: string | null;
          sourceReceived: bigint | number;
          sourceSize: bigint | number | null;
        }
      | null = null;

    if (isLocalSoloJobId(id)) {
      const local = await readLocalSoloJob(ctx.user.id, id);
      if (local) {
        job = {
          id: local.id,
          userId: local.userId,
          status: local.status,
          mode: local.mode,
          sourceKind: local.sourceKind,
          sourceName: local.sourceName,
          sourcePath: local.sourcePath,
          sourceReceived: local.sourceReceived,
          sourceSize: local.sourceSize,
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
              mode: local.mode,
              sourceKind: local.sourceKind,
              sourceName: local.sourceName,
              sourcePath: local.sourcePath,
              sourceReceived: local.sourceReceived,
              sourceSize: local.sourceSize,
            };
          }
        } else {
          throw err;
        }
      }
    }

    if (!job || job.userId !== ctx.user.id) {
      throw new ApiError("JOB_NOT_FOUND", "Job not found.");
    }

    if (request.nextUrl.searchParams.get("preview") === "1") {
      if (!job.sourcePath || job.status === "EXPIRED") {
        throw new ApiError("NOT_FOUND", "Source preview unavailable.");
      }
      return streamStorageResponse({
        relPath: job.sourcePath,
        rangeHeader: request.headers.get("range"),
        contentType: guessPreviewMime(job.sourceName, job.sourceKind),
        cacheControl: "private, max-age=300",
        notFoundMessage: "Source file not found.",
        defaultOpenEndedRangeBytes: 2 * 1024 * 1024,
      });
    }

    return NextResponse.json(
      {
        received: Number(job.sourceReceived),
        size: job.sourceSize !== null ? Number(job.sourceSize) : null,
        status: job.status,
        mode: job.mode,
        sourceKind: job.sourceKind,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}

export async function PUT(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    verifyCsrf(request);
    const ctx = await requireLocalSoloOrAuth(request);
    const { id } = await context.params;

    const job = await prisma.job.findUnique({ where: { id } });
    if (!job || job.userId !== ctx.user.id) {
      throw new ApiError("JOB_NOT_FOUND", "Job not found.");
    }

    if (job.status !== "AWAITING_VIDEO" || !job.sourcePath) {
      throw new ApiError("JOB_NOT_READY", "This job is not accepting video chunks.");
    }

    const offsetRaw = request.nextUrl.searchParams.get("offset") ?? "";
    if (!/^\d+$/.test(offsetRaw)) {
      throw new ApiError("VALIDATION_FAILED", "Invalid upload offset.");
    }
    const offset = Number(offsetRaw);
    if (!Number.isSafeInteger(offset) || offset < 0) {
      throw new ApiError("VALIDATION_FAILED", "Invalid upload offset.");
    }

    const chunk = Buffer.from(await request.arrayBuffer());
    if (chunk.length === 0) {
      throw new ApiError("UPLOAD_EMPTY_CHUNK", "Empty upload chunk.");
    }
    if (chunk.length > CHUNK_SIZE) {
      throw new ApiError("UPLOAD_SIZE_EXCEEDED", "Chunk exceeds 10 MB limit.");
    }

    const receivedSoFar = Number(job.sourceReceived);
    if (offset !== receivedSoFar) {
      return NextResponse.json(
        {
          error: "The upload got out of step. Retrying…",
          code: "UPLOAD_OFFSET_CONFLICT",
          received: receivedSoFar,
          details: { received: receivedSoFar },
        },
        { status: 409, headers: { "Cache-Control": "no-store" } },
      );
    }

    const nextReceived = offset + chunk.length;
    if (nextReceived > maxUploadBytes()) {
      throw new ApiError("UPLOAD_SIZE_EXCEEDED", "The file is larger than the limit.");
    }
    if (job.sourceSize !== null && nextReceived > Number(job.sourceSize)) {
      throw new ApiError("UPLOAD_SIZE_EXCEEDED", "Upload exceeds declared file size.");
    }

    if (offset === 0) {
      const kind = job.sourceKind === "AUDIO" ? "AUDIO" : "VIDEO";
      const detected = detectMediaFormat(chunk, kind);
      if (!detected) {
        throw new ApiError(
          "SOURCE_UNSUPPORTED",
          "This file type is not supported. Use MP4, MOV, MKV or WebM.",
        );
      }
    }

    await storage.appendAtOffset(job.sourcePath, chunk, offset);

    await prisma.job.update({
      where: { id: job.id },
      data: { sourceReceived: BigInt(nextReceived) },
    });

    return NextResponse.json(
      { received: nextReceived },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}
