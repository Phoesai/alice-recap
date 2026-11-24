import fs from "node:fs/promises";
import fsSync from "node:fs";
import { Readable } from "node:stream";
import { NextResponse, type NextRequest } from "next/server";
import { ApiError } from "@alice/core/errors";
import { CHUNK_SIZE } from "@alice/core/upload";
import { requireAuth } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { jsonError } from "@/lib/http";
import { maxUploadBytes } from "@/lib/jobs";
import {
  appendUploadSourceChunk,
  deleteLinkSource,
  getLinkSourceMediaAbsPath,
  readLinkSource,
} from "@/lib/link-sources";

export const dynamic = "force-dynamic";

function previewMimeForRecord(format: string | null | undefined, sourceKind: string | undefined): string {
  if (sourceKind === "AUDIO") {
    if (format === "mp3") return "audio/mpeg";
    if (format === "aac") return "audio/mp4";
    return "audio/wav";
  }
  if (format === "webm" || format === "mkv") return "video/webm";
  if (format === "mov") return "video/quicktime";
  return "video/mp4";
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ sourceId: string }> },
) {
  try {
    const ctx = await requireAuth(request);
    const { sourceId } = await context.params;
    const record = await readLinkSource(ctx.user.id, sourceId);

    if (request.nextUrl.searchParams.get("preview") === "1") {
      if (record.status !== "READY") {
        throw new ApiError("NOT_FOUND", "Uploaded preview is not ready yet.");
      }
      const { mediaAbs } = getLinkSourceMediaAbsPath(ctx.user.id, sourceId);
      const stat = await fs.stat(mediaAbs).catch(() => null);
      if (!stat?.isFile()) {
        throw new ApiError("NOT_FOUND", "Source file not found.");
      }

      const total = stat.size;
      const mime = previewMimeForRecord(record.format, record.sourceKind);
      const rangeHeader = request.headers.get("range");

      if (rangeHeader && /^bytes=\d+-\d*$/.test(rangeHeader)) {
        const [startRaw, endRaw] = rangeHeader.replace("bytes=", "").split("-");
        const start = Math.max(0, Number.parseInt(startRaw ?? "0", 10) || 0);
        const requestedEnd = endRaw
          ? Number.parseInt(endRaw, 10)
          : Math.min(total - 1, start + 2 * 1024 * 1024 - 1);
        const end = Math.min(total - 1, Math.max(start, requestedEnd));
        const chunkLen = end - start + 1;
        const fh = await fs.open(mediaAbs, "r");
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

      const webStream = Readable.toWeb(fsSync.createReadStream(mediaAbs)) as ReadableStream;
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
        source: {
          sourceId: record.sourceId,
          kind: record.kind ?? "UPLOAD",
          sourceKind: record.sourceKind ?? "VIDEO",
          status: record.status,
          platform: record.platform,
          title: record.title,
          url: record.url,
          durationSeconds: record.durationSeconds,
          bytes: record.bytes,
          totalBytes: record.totalBytes ?? record.bytes,
          receivedBytes: record.receivedBytes ?? record.bytes ?? 0,
          uploadedRanges: record.uploadedRanges ?? [],
          format: record.format,
          errorCode: record.errorCode,
          errorMessage: record.errorMessage,
        },
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}

export async function PUT(
  request: NextRequest,
  context: { params: Promise<{ sourceId: string }> },
) {
  try {
    verifyCsrf(request);
    const ctx = await requireAuth(request);
    const { sourceId } = await context.params;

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

    const result = await appendUploadSourceChunk({
      userId: ctx.user.id,
      sourceId,
      offset,
      chunk,
      maxUploadBytes: maxUploadBytes(),
    });

    if (result.conflict) {
      return NextResponse.json(
        {
          error: "The upload got out of step. Retrying…",
          code: "UPLOAD_OFFSET_CONFLICT",
          received: result.received,
          details: { received: result.received },
        },
        { status: 409, headers: { "Cache-Control": "no-store" } },
      );
    }

    return NextResponse.json(
      {
        received: result.received,
        status: result.status,
        source:
          result.status === "READY"
            ? {
                sourceId: result.record.sourceId,
                kind: result.record.kind ?? "UPLOAD",
                sourceKind: result.record.sourceKind ?? "VIDEO",
                status: result.record.status,
                platform: result.record.platform,
                title: result.record.title,
                url: result.record.url,
                durationSeconds: result.record.durationSeconds,
                bytes: result.record.bytes,
                totalBytes: result.record.totalBytes ?? result.record.bytes,
                receivedBytes: result.record.receivedBytes ?? result.record.bytes ?? 0,
                uploadedRanges: result.record.uploadedRanges ?? [],
                format: result.record.format,
                errorCode: null,
                errorMessage: null,
              }
            : undefined,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ sourceId: string }> },
) {
  try {
    verifyCsrf(request);
    const ctx = await requireAuth(request);
    const { sourceId } = await context.params;
    await readLinkSource(ctx.user.id, sourceId);
    await deleteLinkSource(ctx.user.id, sourceId);
    return NextResponse.json({ deleted: true }, { status: 200 });
  } catch (err) {
    return jsonError(err);
  }
}
