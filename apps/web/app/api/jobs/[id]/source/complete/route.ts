import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@alice/db";
import { ApiError } from "@alice/core/errors";
import { registerEphemeralJobKeys } from "@alice/pipeline";
import { requireActiveLicense } from "@/lib/auth";
import { localByokKeysSchema, toEphemeralUserKeys } from "@/lib/byok-local";
import { verifyCsrf } from "@/lib/csrf";
import { jsonError, parseJson } from "@/lib/http";
import { toPublicJob } from "@/lib/jobs";
import { assertByokQueueConfiguration, enqueuePipelineStart } from "@/lib/queue";
import { storage } from "@/lib/storage";

const completeSchema = z.object({
  size: z.number().int().positive(),
  sha256: z.string().trim().max(128).optional(),
  localByokKeys: localByokKeysSchema.optional(),
});

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    verifyCsrf(request);
    const ctx = await requireActiveLicense(request);
    const { id } = await context.params;

    const job = await prisma.job.findUnique({ where: { id } });
    if (!job || job.userId !== ctx.user.id) {
      throw new ApiError("JOB_NOT_FOUND", "Job not found.");
    }

    if (job.status !== "AWAITING_VIDEO" || !job.sourcePath) {
      throw new ApiError("JOB_NOT_READY", "This job is not waiting for upload completion.");
    }

    const body = await parseJson(request, completeSchema);
    const ephemeralKeys = toEphemeralUserKeys(body.localByokKeys);
    assertByokQueueConfiguration(ephemeralKeys);
    const received = Number(job.sourceReceived);
    if (received !== body.size) {
      return NextResponse.json(
        {
          error: "The upload did not finish. Please retry.",
          code: "UPLOAD_INCOMPLETE",
          received,
          size: body.size,
          details: { received, size: body.size },
        },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }

    const st = await storage.stat(job.sourcePath);
    if (!st || st.size !== body.size) {
      return NextResponse.json(
        {
          error: "The upload did not finish. Please retry.",
          code: "UPLOAD_INCOMPLETE",
          received: st?.size ?? 0,
          size: body.size,
          details: { received: st?.size ?? 0, size: body.size },
        },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }

    const updated = await prisma.$transaction(async (tx) => {
      const next = await tx.job.update({
        where: { id: job.id },
        data: {
          status: "QUEUED",
          stage: "probe",
          sourceSize: BigInt(body.size),
        },
      });

      await tx.jobEvent.create({
        data: {
          jobId: job.id,
          stage: "upload",
          status: "QUEUED",
          level: "info",
          message: "Upload complete, queued for processing",
        },
      });

      return next;
    });

    if (updated.mode === "MANUAL" && body.localByokKeys) {
      const ephemeral = toEphemeralUserKeys(body.localByokKeys);
      if (ephemeral) registerEphemeralJobKeys(job.id, ephemeral);
    }

    await enqueuePipelineStart(job.id, "probe", { ephemeralKeys });

    return NextResponse.json(
      { status: "QUEUED", job: toPublicJob(updated) },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}
