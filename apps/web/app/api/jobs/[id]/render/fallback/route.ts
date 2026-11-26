import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@alice/db";
import { ApiError } from "@alice/core/errors";
import { requireAuth, requireNotMaintenance } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { jsonError, parseJson } from "@/lib/http";
import { enqueuePipelineStart } from "@/lib/queue";

export const dynamic = "force-dynamic";

const fallbackSchema = z.object({
  reason: z.string().min(1).max(200),
  failedPath: z.enum(["browser-hw", "browser-wasm", "unknown"]).optional(),
});

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    verifyCsrf(request);
    const ctx = await requireAuth(request);
    await requireNotMaintenance();
    const { id } = await context.params;
    const body = await parseJson(request, fallbackSchema);

    const job = await prisma.job.findUnique({ where: { id } });
    if (!job || job.userId !== ctx.user.id) {
      throw new ApiError("JOB_NOT_FOUND", "Job not found.");
    }

    if (job.status === "DONE" || job.status === "CANCELLED" || job.status === "FAILED") {
      throw new ApiError("JOB_NOT_READY", "Job has already finished.");
    }

    if (job.status !== "AWAITING_BROWSER_RENDER" && job.status !== "RUNNING") {
      throw new ApiError("JOB_NOT_READY", "Job is not ready for server render fallback.");
    }

    const isDirectServerRoute =
      body.reason === "SERVER_FFMPEG_DEFAULT_V1" || body.reason === "USER_SELECTED_SERVER";

    await prisma.jobEvent.create({
      data: {
        jobId: job.id,
        stage: "render",
        status: "RUNNING",
        level: isDirectServerRoute ? "info" : "warn",
        message: isDirectServerRoute
          ? "Queued server FFmpeg render"
          : `Client render fallback (${body.reason}) — queued server render`,
        meta: { reason: body.reason, failedPath: body.failedPath ?? "unknown" },
      },
    });

    await prisma.job.update({
      where: { id: job.id },
      data: { renderPath: "server", stage: "render" },
    });

    const { driver } = await enqueuePipelineStart(job.id, "render");

    return NextResponse.json(
      { ok: true, status: "QUEUED_SERVER_RENDER", renderPath: "server", driver },
      { status: 202, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}
