import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@alice/db";
import { ApiError } from "@alice/core/errors";
import { DEFAULT_LOOK, lookSchema } from "@alice/core/look";
import { resolveRenderDimensions } from "@alice/core/render";
import { requireAuth } from "@/lib/auth";
import { createDownloadToken } from "@/lib/download-token";
import { jsonError } from "@/lib/http";
import { storage } from "@/lib/storage";

export const dynamic = "force-dynamic";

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

    if (job.status === "EXPIRED") {
      throw new ApiError("JOB_EXPIRED", "This job has expired.");
    }

    if (
      job.status !== "AWAITING_BROWSER_RENDER" &&
      job.status !== "RUNNING" &&
      job.status !== "DONE"
    ) {
      throw new ApiError("JOB_NOT_READY", "Job media is not ready for browser rendering.");
    }

    const ttlSeconds = 30 * 60;
    const base = `/api/jobs/${encodeURIComponent(job.id)}/source-media`;

    const sourceToken = createDownloadToken({ jobId: job.id, userId: ctx.user.id, kind: "source", ttlSeconds });
    const hasNarration = Boolean(await storage.stat(`jobs/${job.id}/narration.wav`));
    const hasAss = Boolean(await storage.stat(`jobs/${job.id}/captions.ass`));

    const narrationToken = hasNarration
      ? createDownloadToken({ jobId: job.id, userId: ctx.user.id, kind: "narration", ttlSeconds })
      : null;
    const assToken = hasAss
      ? createDownloadToken({ jobId: job.id, userId: ctx.user.id, kind: "ass", ttlSeconds })
      : null;
    const srtToken = job.srtPath
      ? createDownloadToken({ jobId: job.id, userId: ctx.user.id, kind: "srt", ttlSeconds })
      : null;

    const look = lookSchema.parse(job.look ?? DEFAULT_LOOK);
    const dimensions = resolveRenderDimensions(look.ratio, look.quality);

    return NextResponse.json(
      {
        videoUrl: job.sourcePath
          ? `${base}?kind=source&token=${encodeURIComponent(sourceToken.token)}`
          : null,
        audioUrl: narrationToken
          ? `${base}?kind=narration&token=${encodeURIComponent(narrationToken.token)}`
          : null,
        assUrl: assToken
          ? `${base}?kind=ass&token=${encodeURIComponent(assToken.token)}`
          : null,
        srtUrl: srtToken
          ? `${base}?kind=srt&token=${encodeURIComponent(srtToken.token)}`
          : null,
        look,
        dimensions,
        durationSeconds: job.sourceSeconds ?? 30,
        script: job.script ?? null,
        expiresAt: sourceToken.expiresAt.toISOString(),
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}
