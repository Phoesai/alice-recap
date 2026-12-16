import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@alice/db";
import { ApiError } from "@alice/core/errors";
import { parseManualTranslatedSubmission } from "@alice/core/manual";
import { assertValidTransition, type TranscriptSegment } from "@alice/core/pipeline";
import { runStage, type JobScriptData } from "@alice/pipeline";
import { requireActiveLicense, requireNotMaintenance } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { env } from "@/lib/env";
import { jsonError, parseJson } from "@/lib/http";
import { toPublicJob } from "@/lib/jobs";
import { enqueuePipelineStart } from "@/lib/queue";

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
      .max(5000)
      .optional(),
    rawJson: z.string().trim().min(2).max(2_000_000).optional(),
    sourceLang: z.string().trim().min(2).max(16).optional(),
    lang: z.enum(["my", "en"]).optional(),
    voiceId: z.string().trim().min(1).max(64).optional(),
    renderVideo: z.boolean().optional(),
    async: z.boolean().optional(),
  })
  .refine((v) => Boolean(v.lines?.length || v.rawJson), {
    message: "Provide lines or pasted JSON / SRT output.",
  });

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    verifyCsrf(request);
    const ctx = await requireActiveLicense(request);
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

    const wantsRender = Boolean(body.renderVideo);
    const nextVoiceId =
      body.voiceId === "none" ? null : body.voiceId !== undefined ? body.voiceId : job.voiceId;

    const nextScript: JobScriptData = {
      ...currentScript,
      segments: translatedSegments,
      manualAutoRender: wantsRender,
    };

    assertValidTransition(job.status, "RUNNING");

    const updated = await prisma.$transaction(async (tx) => {
      const row = await tx.job.update({
        where: { id: job.id },
        data: {
          status: "RUNNING",
          stage: "captions",
          sourceLang: body.sourceLang ?? job.sourceLang,
          lang: body.lang ?? job.lang,
          voiceId: nextVoiceId,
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
      return row;
    });

    if (wantsRender || body.async) {
      await enqueuePipelineStart(job.id, "captions", { syncInTest: true });
      const current = await prisma.job.findUnique({ where: { id: job.id } });
      return NextResponse.json(
        { job: current ? toPublicJob(current) : toPublicJob(updated), async: true },
        { status: wantsRender ? 202 : 200, headers: { "Cache-Control": "no-store" } },
      );
    }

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
