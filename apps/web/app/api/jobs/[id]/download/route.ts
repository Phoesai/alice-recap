import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@alice/db";
import { ApiError } from "@alice/core/errors";
import { requireAuth } from "@/lib/auth";
import { verifyDownloadToken, type DownloadKind } from "@/lib/download-token";
import { jsonError } from "@/lib/http";
import { storage } from "@/lib/storage";

export const dynamic = "force-dynamic";

const MIME_BY_KIND: Partial<Record<DownloadKind, { mime: string; ext: string }>> = {
  srt: { mime: "application/x-subrip; charset=utf-8", ext: "srt" },
  video: { mime: "video/mp4", ext: "mp4" },
  thumb: { mime: "image/jpeg", ext: "jpg" },
  postkit: { mime: "text/plain; charset=utf-8", ext: "txt" },
};

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const ctx = await requireAuth(request);
    const { id } = await context.params;
    const token = request.nextUrl.searchParams.get("token") ?? "";
    const kind = (request.nextUrl.searchParams.get("kind") ?? "srt") as DownloadKind;

    const payload = verifyDownloadToken(token);
    if (!payload || payload.jobId !== id || payload.kind !== kind) {
      throw new ApiError("FORBIDDEN", "Invalid or expired download link.");
    }

    // §15.3 #6: Stealing a download URL and using it as another user -> 403
    if (payload.userId !== ctx.user.id) {
      throw new ApiError("FORBIDDEN", "You do not have permission to use this download link.");
    }

    const job = await prisma.job.findUnique({ where: { id } });
    if (!job || job.userId !== ctx.user.id) {
      throw new ApiError("FORBIDDEN", "You do not have permission to download this file.");
    }

    if (job.status === "EXPIRED") {
      throw new ApiError("JOB_EXPIRED", "This job has expired.");
    }

    const pathByKind: Partial<Record<DownloadKind, string | null>> = {
      srt: job.srtPath,
      video: job.outputPath,
      thumb: job.thumbPath,
      postkit: job.postKitPath,
    };
    const relPath = pathByKind[kind];
    if (!relPath) {
      throw new ApiError("NOT_FOUND", "Artifact not found.");
    }

    const data = await storage.readFile(relPath);
    const meta = MIME_BY_KIND[kind] ?? { mime: "application/octet-stream", ext: "bin" };
    const baseName = (job.sourceName ?? job.id).replace(/[^a-zA-Z0-9._-]/g, "_");
    const filename = `${baseName}.${meta.ext}`;

    return new NextResponse(new Uint8Array(data), {
      status: 200,
      headers: {
        "Content-Type": meta.mime,
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "private, no-store",
      },
    });
  } catch (err) {
    return jsonError(err);
  }
}
