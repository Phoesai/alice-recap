import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@alice/db";
import { ApiError } from "@alice/core/errors";
import { registerEphemeralJobKeys } from "@alice/pipeline";
import { requireAuth, requireNotMaintenance } from "@/lib/auth";
import { localByokKeysSchema, toEphemeralUserKeys } from "@/lib/byok-local";
import { verifyCsrf } from "@/lib/csrf";
import { jsonError } from "@/lib/http";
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
    const ctx = await requireAuth(request);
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

    const job = await prisma.job.findUnique({ where: { id } });
    if (!job || job.userId !== ctx.user.id) {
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
