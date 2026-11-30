import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@alice/db";
import { ApiError } from "@alice/core/errors";
import { registerEphemeralJobKeys } from "@alice/pipeline";
import { isPrismaConnectivityError, requireLocalSoloOrAuth, requireNotMaintenance } from "@/lib/auth";
import { localByokKeysSchema, toEphemeralUserKeys } from "@/lib/byok-local";
import { verifyCsrf } from "@/lib/csrf";
import { isLocalSoloModeEnabled } from "@/lib/env";
import { jsonError } from "@/lib/http";
import {
  isLocalSoloJobId,
  readLocalSoloJob,
  startLocalSoloPipeline,
} from "@/lib/local-solo-jobs";
import { enqueuePipelineStart } from "@/lib/queue";

export const dynamic = "force-dynamic";

const processSchema = z.object({
  localByokKeys: localByokKeysSchema.optional(),
});

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    verifyCsrf(request);
    const ctx = await requireLocalSoloOrAuth(request);
    await requireNotMaintenance();
    const { id } = await context.params;

    const rawBody = await request.text().catch(() => "");
    let localByokKeys: z.infer<typeof localByokKeysSchema> | undefined;
    if (rawBody.trim()) {
      const parsed = processSchema.safeParse(JSON.parse(rawBody));
      if (parsed.success) {
        localByokKeys = parsed.data.localByokKeys;
      }
    }

    const handleLocalSoloProcess = async () => {
      const local = await readLocalSoloJob(ctx.user.id, id);
      if (!local) throw new ApiError("JOB_NOT_FOUND", "Job not found.");
      if (local.status !== "QUEUED") {
        throw new ApiError("JOB_NOT_READY", "Job must be queued before processing.");
      }
      if (local.mode === "MANUAL" && localByokKeys) {
        const ephemeral = toEphemeralUserKeys(localByokKeys);
        if (ephemeral) registerEphemeralJobKeys(local.id, ephemeral);
      }
      startLocalSoloPipeline(ctx.user.id, local.id);
      return NextResponse.json(
        { status: local.status, driver: "local-solo", offlineDbFallback: true },
        { status: 200, headers: { "Cache-Control": "no-store" } },
      );
    };

    if (isLocalSoloJobId(id)) {
      return await handleLocalSoloProcess();
    }

    let job;
    try {
      job = await prisma.job.findUnique({ where: { id } });
    } catch (err) {
      if (
        (isLocalSoloModeEnabled() || process.env.NODE_ENV !== "production") &&
        isPrismaConnectivityError(err)
      ) {
        return await handleLocalSoloProcess();
      }
      throw err;
    }

    if (!job || job.userId !== ctx.user.id) {
      const local = await readLocalSoloJob(ctx.user.id, id);
      if (local) return await handleLocalSoloProcess();
      throw new ApiError("JOB_NOT_FOUND", "Job not found.");
    }

    if (job.status !== "QUEUED") {
      throw new ApiError("JOB_NOT_READY", "Job must be queued before processing.");
    }

    if (job.mode === "MANUAL" && localByokKeys) {
      const ephemeral = toEphemeralUserKeys(localByokKeys);
      if (ephemeral) registerEphemeralJobKeys(job.id, ephemeral);
    }

    const { driver } = await enqueuePipelineStart(job.id, "probe");

    return NextResponse.json(
      { status: job.status, driver },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}
