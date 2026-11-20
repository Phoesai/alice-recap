import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@alice/db";
import { ApiError } from "@alice/core/errors";
import { buildManualGeminiPrompt } from "@alice/core/manual";
import { assertValidTransition } from "@alice/core/pipeline";
import { createAiRegistry } from "@alice/ai";
import { runStage, type JobScriptData } from "@alice/pipeline";
import { requireAuth, requireNotMaintenance } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { env } from "@/lib/env";
import { jsonError, parseJson } from "@/lib/http";
import { toPublicJob } from "@/lib/jobs";
import { getDecryptedUserKeys } from "@/lib/keys";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  runWithSavedKey: z.boolean().optional(),
  style: z.enum(["recap", "literal"]).optional(),
});

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    verifyCsrf(request);
    const ctx = await requireAuth(request);
    const { id } = await context.params;
    const raw = await request.text();
    const body = raw.trim() ? bodySchema.parse(JSON.parse(raw)) : {};

    const job = await prisma.job.findUnique({ where: { id } });
    if (!job || job.userId !== ctx.user.id) {
      throw new ApiError("JOB_NOT_FOUND", "Job not found.");
    }

    const script = (job.script as JobScriptData | null) ?? {};
    const segments = script.segments ?? [];
    if (segments.length === 0) {
      throw new ApiError("JOB_NOT_READY", "Transcript segments are not ready yet.");
    }

    const style = body.style ?? "literal";

    if (body.runWithSavedKey) {
      await requireNotMaintenance();
      if (job.status !== "AWAITING_TRANSLATION") {
        throw new ApiError("JOB_NOT_READY", "Job is not waiting for translation.");
      }

      const aiMock = env().AI_MOCK;
      const userKeys = await getDecryptedUserKeys(ctx.user.id);
      if (!userKeys.gemini && !userKeys.openrouter) {
        throw new ApiError("GEMINI_KEY_NEEDED", "Add your Gemini key in Settings → My API keys.");
      }

      const ai = createAiRegistry({ aiMock });
      const trRes = await ai.translate(
        {
          segments,
          from: job.sourceLang ?? script.sourceLanguage ?? "en",
          to: job.lang,
          style,
        },
        { mode: "MANUAL", userKeys },
      );

      assertValidTransition(job.status, "RUNNING");
      await prisma.$transaction(async (tx) => {
        await tx.job.update({
          where: { id: job.id },
          data: {
            status: "RUNNING",
            stage: "captions",
            script: { ...script, segments: trRes.segments } as object,
          },
        });
        await tx.jobEvent.create({
          data: {
            jobId: job.id,
            stage: "translate",
            status: "RUNNING",
            level: "info",
            message: `Translated ${trRes.segments.length} segments using ${trRes.provider}`,
            meta: {
              provider: trRes.provider,
              usedUserKey: true,
              cacheHits: trRes.cacheHits,
            },
          },
        });
      });

      await runStage("captions", job.id, {
        deps: { db: prisma, aiMock },
      });

      const finished = await prisma.job.findUnique({ where: { id: job.id } });
      return NextResponse.json(
        {
          job: finished ? toPublicJob(finished) : toPublicJob(job),
          usedUserKey: true,
          provider: trRes.provider,
        },
        { status: 200, headers: { "Cache-Control": "no-store" } },
      );
    }

    const pkg = buildManualGeminiPrompt({
      segments,
      targetLang: job.lang,
      style,
    });

    return NextResponse.json(
      {
        jobId: job.id,
        targetLang: job.lang,
        ...pkg,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}
