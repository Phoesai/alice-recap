import { type NextRequest } from "next/server";
import { prisma } from "@alice/db";
import { ApiError } from "@alice/core/errors";
import { requireActiveLicense } from "@/lib/auth";
import { verifyDownloadToken, type DownloadKind } from "@/lib/download-token";
import { jsonError } from "@/lib/http";
import { streamStorageResponse } from "@/lib/stream-storage";

export const dynamic = "force-dynamic";

const ALLOWED_SOURCE_KINDS = new Set<DownloadKind>(["source", "narration", "ass", "srt"]);

const MIME_MAP: Record<string, string> = {
  source: "video/mp4",
  narration: "audio/wav",
  ass: "text/plain; charset=utf-8",
  srt: "application/x-subrip; charset=utf-8",
};

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const ctx = await requireActiveLicense(request);
    const { id } = await context.params;
    const token = request.nextUrl.searchParams.get("token") ?? "";
    const kind = (request.nextUrl.searchParams.get("kind") ?? "source") as DownloadKind;

    if (!ALLOWED_SOURCE_KINDS.has(kind)) {
      throw new ApiError("VALIDATION_FAILED", "Invalid media kind.");
    }

    const payload = verifyDownloadToken(token);
    if (!payload || payload.jobId !== id || payload.kind !== kind) {
      throw new ApiError("FORBIDDEN", "Invalid or expired source link.");
    }
    if (payload.userId !== ctx.user.id) {
      throw new ApiError("FORBIDDEN", "You do not have permission to access this source.");
    }

    const job = await prisma.job.findUnique({ where: { id } });
    if (!job || job.userId !== ctx.user.id) {
      throw new ApiError("FORBIDDEN", "You do not have permission to access this job.");
    }
    if (job.status === "EXPIRED") {
      throw new ApiError("JOB_EXPIRED", "This job has expired.");
    }

    const relByKind: Record<string, string | null> = {
      source: job.sourcePath ?? `jobs/${job.id}/source.bin`,
      narration: `jobs/${job.id}/narration.wav`,
      ass: `jobs/${job.id}/captions.ass`,
      srt: job.srtPath ?? `jobs/${job.id}/subtitles.srt`,
    };
    const rel = relByKind[kind];
    if (!rel) {
      throw new ApiError("NOT_FOUND", "Media artifact missing.");
    }

    return streamStorageResponse({
      relPath: rel,
      rangeHeader: request.headers.get("range"),
      contentType: MIME_MAP[kind] ?? "application/octet-stream",
      cacheControl: "private, no-store",
      extraHeaders: { "Cross-Origin-Resource-Policy": "same-origin" },
      notFoundMessage: "Media file not found.",
    });
  } catch (err) {
    return jsonError(err);
  }
}
