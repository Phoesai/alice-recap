import { NextResponse, type NextRequest } from "next/server";
import { ApiError } from "@alice/core/errors";
import { requireLocalSoloOrAuth } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { jsonError } from "@/lib/http";
import {
  deleteLinkSource,
  getLinkSourceMediaAbsPath,
  readLinkSource,
} from "@/lib/link-sources";
import { streamStorageResponse } from "@/lib/stream-storage";

export const dynamic = "force-dynamic";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ sourceId: string }> },
) {
  try {
    const ctx = await requireLocalSoloOrAuth(request);
    const { sourceId } = await context.params;
    const record = await readLinkSource(ctx.user.id, sourceId);

    if (request.nextUrl.searchParams.get("preview") === "1") {
      if (record.status !== "READY") {
        throw new ApiError("NOT_FOUND", "Downloaded preview is not ready yet.");
      }
      const { mediaRel } = getLinkSourceMediaAbsPath(ctx.user.id, sourceId);
      const mime = record.format === "wav" ? "audio/wav" : "video/mp4";
      return streamStorageResponse({
        relPath: mediaRel,
        rangeHeader: request.headers.get("range"),
        contentType: mime,
        cacheControl: "private, max-age=300",
        notFoundMessage: "Source file not found.",
        defaultOpenEndedRangeBytes: 2 * 1024 * 1024,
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
    const ctx = await requireLocalSoloOrAuth(request);
    const { sourceId } = await context.params;
    await readLinkSource(ctx.user.id, sourceId);
    await deleteLinkSource(ctx.user.id, sourceId);
    return NextResponse.json({ deleted: true }, { status: 200 });
  } catch (err) {
    return jsonError(err);
  }
}
