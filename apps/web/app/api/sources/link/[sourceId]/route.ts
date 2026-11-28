import fs from "node:fs/promises";
import fsSync from "node:fs";
import { Readable } from "node:stream";
import { NextResponse, type NextRequest } from "next/server";
import { ApiError } from "@alice/core/errors";
import { requireAuth } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { jsonError } from "@/lib/http";
import {
  deleteLinkSource,
  getLinkSourceMediaAbsPath,
  readLinkSource,
} from "@/lib/link-sources";

export const dynamic = "force-dynamic";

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
        throw new ApiError("NOT_FOUND", "Downloaded preview is not ready yet.");
      }
      const { mediaAbs } = getLinkSourceMediaAbsPath(ctx.user.id, sourceId);
      const stat = await fs.stat(mediaAbs).catch(() => null);
      if (!stat?.isFile()) {
        throw new ApiError("NOT_FOUND", "Source file not found.");
      }

      const total = stat.size;
      const mime = record.format === "wav" ? "audio/wav" : "video/mp4";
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
        logs: record.logs ?? [],
        source: {
          sourceId: record.sourceId,
          status: record.status,
          platform: record.platform,
          title: record.title,
          url: record.url,
          resolvedUrl: record.url,
          durationSeconds: record.durationSeconds,
          bytes: record.bytes,
          format: record.format,
          errorCode: record.errorCode,
          errorReason: record.errorReason ?? null,
          errorMessage: record.errorMessage,
          logs: record.logs ?? [],
        },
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
