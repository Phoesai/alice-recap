import fs from "node:fs/promises";
import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@alice/db";
import { ApiError } from "@alice/core/errors";
import { resolveSafeStoragePath } from "@alice/pipeline";
import { requireAuth } from "@/lib/auth";
import { verifyDownloadToken, type DownloadKind } from "@/lib/download-token";
import { jsonError } from "@/lib/http";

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
    const ctx = await requireAuth(request);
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

    const abs = resolveSafeStoragePath(rel);
    const stat = await fs.stat(abs).catch(() => null);
    if (!stat) {
      throw new ApiError("NOT_FOUND", "Media file not found.");
    }

    const total = stat.size;
    const rangeHeader = request.headers.get("range");
    const mime = MIME_MAP[kind] ?? "application/octet-stream";

    if (rangeHeader && rangeHeader.startsWith("bytes=")) {
      const [startStr, endStr] = rangeHeader.replace("bytes=", "").split("-");
      const start = Math.max(0, Number.parseInt(startStr || "0", 10) || 0);
      const end = Math.min(total - 1, endStr ? Number.parseInt(endStr, 10) : total - 1);
      if (start <= end && start < total) {
        const len = end - start + 1;
        const buf = Buffer.alloc(len);
        const fh = await fs.open(abs, "r");
        try {
          await fh.read(buf, 0, len, start);
        } finally {
          await fh.close();
        }
        return new NextResponse(new Uint8Array(buf), {
          status: 206,
          headers: {
            "Content-Type": mime,
            "Content-Length": String(len),
            "Content-Range": `bytes ${start}-${end}/${total}`,
            "Accept-Ranges": "bytes",
            "Cross-Origin-Resource-Policy": "same-origin",
            "Cache-Control": "private, no-store",
          },
        });
      }
    }

    const full = await fs.readFile(abs);
    return new NextResponse(new Uint8Array(full), {
      status: 200,
      headers: {
        "Content-Type": mime,
        "Content-Length": String(full.byteLength),
        "Accept-Ranges": "bytes",
        "Cross-Origin-Resource-Policy": "same-origin",
        "Cache-Control": "private, no-store",
      },
    });
  } catch (err) {
    return jsonError(err);
  }
}
