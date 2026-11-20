import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@alice/db";
import { ApiError } from "@alice/core/errors";
import { parseManualTranslatedSubmission } from "@alice/core/manual";
import { assertValidTransition, type TranscriptSegment } from "@alice/core/pipeline";
import { runStage, type JobScriptData } from "@alice/pipeline";
import { requireAuth, requireNotMaintenance } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { env } from "@/lib/env";
import { jsonError, parseJson } from "@/lib/http";
import { toPublicJob } from "@/lib/jobs";

export const dynamic = "force-dynamic";

const translationSchema = z
  .object({
    lines: z
      .array(
        z.object({
          start: z.number().min(0),
          end: z.number().min(0),
          text: z.string().trim().min(1).max(1000),
        }),
      )
      .min(1)
      .max(2000)
      .optional(),
    rawJson: z.string().trim().min(2).max(200_000).optional(),
    sourceLang: z.string().trim().min(2).max(16).optional(),
  })
  .refine((v) => Boolean(v.lines?.length || v.rawJson), {
    message: "Provide lines or pasted JSON output.",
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
    const body = await parseJson(request, translationSchema);

    const job = await prisma.job.findUnique({ where: { id } });
    if (!job || job.userId !== ctx.user.id) {
      throw new ApiError("JOB_NOT_FOUND", "Job not found.");
    }

    if (job.status !== "AWAITING_TRANSLATION") {
      throw new ApiError("JOB_NOT_READY", "Job is not waiting for manual translation.");
    }

    const currentScript = (job.script as JobScriptData | null) ?? {};
    let translatedSegments: TranscriptSegment[];
    try {
      translatedSegments = parseManualTranslatedSubmission({
        lines: body.lines,
        rawJson: body.rawJson,
        existingSegments: currentScript.segments ?? [],
      });
    } catch (err) {
      throw new ApiError(
        "VALIDATION_FAILED",
        err instanceof Error ? err.message : "Invalid translation payload.",
      );
    }

    const nextScript: JobScriptData = {
      ...currentScript,
      segments: translatedSegments,
    };

    assertValidTransition(job.status, "RUNNING");

    await prisma.$transaction(async (tx) => {
      await tx.job.update({
        where: { id: job.id },
        data: {
          status: "RUNNING",
          stage: "captions",
          sourceLang: body.sourceLang ?? job.sourceLang,
          script: nextScript as object,
        },
      });
      await tx.jobEvent.create({
        data: {
          jobId: job.id,
          stage: "translate",
          status: "RUNNING",
          level: "info",
          message: `Manual translation applied (${translatedSegments.length} lines)`,
          meta: { provider: "manual-paste", usedUserKey: true },
        },
      });
    });

    await runStage("captions", job.id, {
      deps: { db: prisma, aiMock: env().AI_MOCK },
    });

    const finished = await prisma.job.findUnique({ where: { id: job.id } });
    return NextResponse.json(
      { job: finished ? toPublicJob(finished) : toPublicJob(job) },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}
