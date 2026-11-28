import fs from "node:fs/promises";
import path from "node:path";
import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@alice/db";
import { ApiError } from "@alice/core/errors";
import { detectMediaFormat } from "@alice/core/upload";
import { requireAuth, requireNotMaintenance } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { jsonError } from "@/lib/http";
import { maxUploadBytes } from "@/lib/jobs";
import { resolveSafeStoragePath } from "@/lib/storage";

export const dynamic = "force-dynamic";

/**
 * Last-resort emergency video upload when an AUDIO-only Cloud-First job fails
 * both Tier 1 (WebCodecs) and Tier 2 (ffmpeg.wasm) in the browser and needs
 * Tier 3 (server FFmpeg) fallback.
 */
async function handleFallbackSourceVideo(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    verifyCsrf(request);
    const ctx = await requireAuth(request);
    await requireNotMaintenance();
    const { id } = await context.params;

    const job = await prisma.job.findUnique({ where: { id } });
    if (!job || job.userId !== ctx.user.id) {
      throw new ApiError("JOB_NOT_FOUND", "Job not found.");
    }
    if (job.status !== "AWAITING_BROWSER_RENDER" && job.status !== "RUNNING") {
      throw new ApiError(
        "JOB_NOT_READY",
        "Job is not in a renderable state for fallback source upload.",
      );
    }

    const contentType = request.headers.get("content-type") ?? "";
    let buf: Buffer;
    if (contentType.includes("multipart/form-data")) {
      const form = await request.formData();
      const file = form.get("file");
      if (!(file instanceof File)) {
        throw new ApiError("VALIDATION_FAILED", "Missing fallback video file.");
      }
      buf = Buffer.from(await file.arrayBuffer());
    } else {
      buf = Buffer.from(await request.arrayBuffer());
    }

    if (buf.byteLength === 0) {
      throw new ApiError("UPLOAD_EMPTY_CHUNK", "Fallback video payload is empty.");
    }
    if (buf.byteLength > maxUploadBytes()) {
      throw new ApiError("UPLOAD_SIZE_EXCEEDED", "Fallback video exceeds plan upload limit.");
    }

    const fmt = detectMediaFormat(buf.subarray(0, 64), "VIDEO");
    if (!fmt) {
      throw new ApiError("SOURCE_UNSUPPORTED", "Unsupported video format.");
    }

    const sourceRel = `jobs/${job.id}/source.bin`;
    const absPath = resolveSafeStoragePath(sourceRel);
    await fs.mkdir(path.dirname(absPath), { recursive: true });
    await fs.writeFile(absPath, buf);

    await prisma.job.update({
      where: { id: job.id },
      data: {
        sourceKind: "VIDEO",
        sourcePath: sourceRel,
        sourceSize: BigInt(buf.byteLength),
        sourceReceived: BigInt(buf.byteLength),
      },
    });

    await prisma.jobEvent.create({
      data: {
        jobId: job.id,
        stage: "render",
        status: job.status,
        level: "info",
        message: "Uploaded local video for Tier 3 server render fallback",
      },
    });

    return NextResponse.json(
      { ok: true, bytes: buf.byteLength, sourceKind: "VIDEO" },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  return handleFallbackSourceVideo(request, context);
}

export async function PUT(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  return handleFallbackSourceVideo(request, context);
}
