import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@alice/db";
import { ApiError } from "@alice/core/errors";
import type { RecapSplitPart } from "@alice/core/pipeline";
import { requireAuth } from "@/lib/auth";
import { createDownloadToken, type DownloadKind } from "@/lib/download-token";
import { jsonError } from "@/lib/http";

export const dynamic = "force-dynamic";

const ALLOWED_KINDS = new Set<string>(["srt", "video", "thumb", "postkit", "part"]);

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const ctx = await requireAuth(request);
    const { id } = await context.params;
    const kindRaw = (request.nextUrl.searchParams.get("kind") ?? "srt") as DownloadKind;
    const partParam = request.nextUrl.searchParams.get("part");

    if (!ALLOWED_KINDS.has(kindRaw)) {
      throw new ApiError("VALIDATION_FAILED", "Invalid download kind.");
    }

    const job = await prisma.job.findUnique({ where: { id } });
    if (!job || job.userId !== ctx.user.id) {
      throw new ApiError("JOB_NOT_FOUND", "Job not found.");
    }

    if (job.status === "EXPIRED") {
      throw new ApiError("JOB_EXPIRED", "This job has expired.");
    }

    let partNum: number | undefined;
    if (kindRaw === "part") {
      const parsedPart = Number.parseInt(partParam ?? "", 10);
      if (!Number.isInteger(parsedPart) || parsedPart < 1) {
        throw new ApiError("VALIDATION_FAILED", "Invalid part number.");
      }
      const script = (job.script as { splitParts?: RecapSplitPart[] } | null) ?? null;
      const found = script?.splitParts?.find((p) => p.index === parsedPart);
      if (!found) {
        throw new ApiError("JOB_NOT_READY", "Requested split part is not ready.");
      }
      partNum = parsedPart;
    } else {
      const pathByKind: Partial<Record<DownloadKind, string | null>> = {
        srt: job.srtPath,
        video: job.outputPath,
        thumb: job.thumbPath,
        postkit: job.postKitPath,
      };
      if (!pathByKind[kindRaw]) {
        throw new ApiError("JOB_NOT_READY", "Requested artifact is not ready yet.");
      }
    }

    const { token, expiresAt } = createDownloadToken({
      jobId: job.id,
      userId: ctx.user.id,
      kind: kindRaw,
      part: partNum,
      ttlSeconds: 30 * 60,
    });

    const url =
      kindRaw === "part" && partNum
        ? `/api/jobs/${encodeURIComponent(job.id)}/download?kind=part&part=${partNum}&token=${encodeURIComponent(token)}`
        : `/api/jobs/${encodeURIComponent(job.id)}/download?kind=${kindRaw}&token=${encodeURIComponent(token)}`;

    return NextResponse.json(
      { url, expiresAt: expiresAt.toISOString() },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}
