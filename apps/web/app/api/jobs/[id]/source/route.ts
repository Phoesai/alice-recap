import fs from "node:fs/promises";
import fsSync from "node:fs";
import { Readable } from "node:stream";
import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@alice/db";
import { ApiError } from "@alice/core/errors";
import { CHUNK_SIZE, detectMediaFormat } from "@alice/core/upload";
import { requireAuth } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { jsonError } from "@/lib/http";
import { maxUploadBytes } from "@/lib/jobs";
import { resolveSafeStoragePath, storage } from "@/lib/storage";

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
    const ctx = await requireAuth(request);
    const { id } = await context.params;

    const job = await prisma.job.findUnique({ where: { id } });
    if (!job || job.userId !== ctx.user.id) {
      throw new ApiError("JOB_NOT_FOUND", "Job not found.");
    }

    if (request.nextUrl.searchParams.get("preview") === "1") {
      if (!job.sourcePath || job.status === "EXPIRED") {
        throw new ApiError("NOT_FOUND", "Source preview unavailable.");
      }
      const absPath = resolveSafeStoragePath(job.sourcePath);
      const stat = await fs.stat(absPath).catch(() => null);
      if (!stat?.isFile()) {
        throw new ApiError("NOT_FOUND", "Source file not found.");
      }

      const total = stat.size;
      const mime = guessPreviewMime(job.sourceName, job.sourceKind);
      const rangeHeader = request.headers.get("range");

      if (rangeHeader && /^bytes=\d+-\d*$/.test(rangeHeader)) {
        const [startRaw, endRaw] = rangeHeader.replace("bytes=", "").split("-");
        const start = Math.max(0, Number.parseInt(startRaw ?? "0", 10) || 0);
        const requestedEnd = endRaw ? Number.parseInt(endRaw, 10) : Math.min(total - 1, start + 2 * 1024 * 1024 - 1);
        const end = Math.min(total - 1, Math.max(start, requestedEnd));
        const chunkLen = end - start + 1;
        const fh = await fs.open(absPath, "r");
        try {
          const buf = Buffer.allocUnsafe(chunkLen);
          await fh.read(buf, 0, chunkLen, start);
          return new NextResponse(new Uint8Array(buf), {
            status: 206,
            headers: {
              "Content-Type": mime,
              "Content-Range": `bytes ${start}-${end}/${total}`,
              "Accept-Ranges": "bytes",
              "Content-Length": String(chunkLen),
              "Cache-Control": "private, max-age=300",
            },
          });
        } finally {
          await fh.close().catch(() => {});
        }
      }

      // Stream full file cleanly without buffering entire video in 512MB memory
      const webStream = Readable.toWeb(fsSync.createReadStream(absPath)) as ReadableStream;
      return new NextResponse(webStream, {
        status: 200,
        headers: {
          "Content-Type": mime,
          "Accept-Ranges": "bytes",
          "Content-Length": String(total),
          "Cache-Control": "private, max-age=300",
        },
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
    const ctx = await requireAuth(request);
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
