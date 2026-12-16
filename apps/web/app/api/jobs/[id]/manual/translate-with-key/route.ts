import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@alice/db";
import { ApiError } from "@alice/core/errors";
import { sanitizeKeepNamesList } from "@alice/core/glossary";
import { buildManualGeminiPrompt } from "@alice/core/manual";
import { assertValidTransition } from "@alice/core/pipeline";
import { createAiRegistry } from "@alice/ai";
import { runJobPipeline, runStage, type JobScriptData } from "@alice/pipeline";
import { requireActiveLicense, requireNotMaintenance } from "@/lib/auth";
import { localByokKeysSchema, toEphemeralUserKeys } from "@/lib/byok-local";
import { verifyCsrf } from "@/lib/csrf";
import { env } from "@/lib/env";
import { jsonError } from "@/lib/http";
import { toPublicJob } from "@/lib/jobs";
import { getDecryptedUserKeys } from "@/lib/keys";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  runWithSavedKey: z.boolean().optional(),
  runWithLocalKey: z.boolean().optional(),
  localByokKeys: localByokKeysSchema.optional(),
  keepNames: z.array(z.string().trim().min(1).max(120)).max(100).optional(),
  style: z.enum(["recap", "literal"]).optional(),
  lang: z.enum(["my", "en"]).optional(),
  voiceId: z.string().trim().min(1).max(64).optional(),
  renderVideo: z.boolean().optional(),
  async: z.boolean().optional(),
});

type ManualTranslateUserKeys = Awaited<ReturnType<typeof getDecryptedUserKeys>> & {
  groq?: string;
  openai?: string;
  openaiBaseUrl?: string;
};

async function runSavedKeyTranslationJob(params: {
  jobId: string;
  userKeys: ManualTranslateUserKeys;
  fromLang: string;
  toLang: string;
  style: "recap" | "literal";
  keepNames?: string[];
  aiMock: boolean;
  wantsRender: boolean;
}) {
  const { jobId, userKeys, fromLang, toLang, style, keepNames, aiMock, wantsRender } = params;
  const fresh = await prisma.job.findUnique({ where: { id: jobId } });
  if (!fresh) return;
  const freshScript = (fresh.script as JobScriptData | null) ?? {};
  const freshSegments = freshScript.segments ?? [];
  const effectiveKeepNames = sanitizeKeepNamesList(keepNames ?? freshScript.keepNames);
  const ai = createAiRegistry({ aiMock });

  const trRes = await ai.translate(
    {
      segments: freshSegments,
      from: fromLang,
      to: toLang,
      style,
      ...(effectiveKeepNames.length > 0 ? { keepNames: effectiveKeepNames } : {}),
    },
    { mode: "MANUAL", userKeys, providerPreference: freshScript.aiProvider },
  );

  await prisma.$transaction(async (tx) => {
    await tx.job.update({
      where: { id: jobId },
      data: {
        status: "RUNNING",
        stage: "captions",
        progress: 68,
        script: {
          ...freshScript,
          segments: trRes.segments,
          manualAutoRender: wantsRender,
        } as object,
      },
    });
    await tx.jobEvent.create({
      data: {
        jobId,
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

  if (wantsRender) {
    await runJobPipeline(jobId, { startStage: "captions", deps: { db: prisma, aiMock } });
  } else {
    await runStage("captions", jobId, { deps: { db: prisma, aiMock } });
  }

  return trRes.provider;
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    verifyCsrf(request);
    const ctx = await requireActiveLicense(request);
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
    const targetLang = body.lang ?? job.lang;
    const wantsRender = Boolean(body.renderVideo);
    const nextVoiceId =
      body.voiceId === "none" ? null : body.voiceId !== undefined ? body.voiceId : job.voiceId;

    if (body.runWithSavedKey || body.runWithLocalKey) {
      await requireNotMaintenance();
      if (job.status !== "AWAITING_TRANSLATION") {
        throw new ApiError("JOB_NOT_READY", "Job is not waiting for translation.");
      }

      const aiMock = env().AI_MOCK;
      const ephemeral = toEphemeralUserKeys(body.localByokKeys);
      const dbKeys = await getDecryptedUserKeys(ctx.user.id);
      const userKeys: ManualTranslateUserKeys = { ...dbKeys, ...(ephemeral ?? {}) };
      const effectiveKeepNames = sanitizeKeepNamesList(body.keepNames ?? script.keepNames);
      if (
        !userKeys.gemini &&
        !userKeys.openrouter &&
        !userKeys.groq &&
        !userKeys.openai &&
        !userKeys.openaiBaseUrl
      ) {
        throw new ApiError(
          "GEMINI_KEY_NEEDED",
          "Add your Gemini or fallback API key in the BYOK setup drawer on this browser.",
        );
      }

      const fromLang = job.sourceLang ?? script.sourceLanguage ?? "en";

      if (body.async) {
        assertValidTransition(job.status, "RUNNING");
        const runningJob = await prisma.$transaction(async (tx) => {
          const row = await tx.job.update({
            where: { id: job.id },
            data: {
              status: "RUNNING",
              stage: "translate",
              progress: 45,
              lang: targetLang,
              voiceId: nextVoiceId,
              script: {
                ...script,
                manualAutoRender: wantsRender,
                ...(effectiveKeepNames.length > 0 ? { keepNames: effectiveKeepNames } : {}),
              } as object,
            },
          });
          await tx.jobEvent.create({
            data: {
              jobId: job.id,
              stage: "translate",
              status: "RUNNING",
              level: "info",
              message: `Translating ${segments.length} segments with your saved API key...`,
              meta: { usedUserKey: true, async: true },
            },
          });
          return row;
        });

        setImmediate(() => {
          void runSavedKeyTranslationJob({
            jobId: job.id,
            userKeys,
            fromLang,
            toLang: targetLang,
            style,
            keepNames: effectiveKeepNames,
            aiMock,
            wantsRender,
          }).catch(async (err) => {
            const msg = err instanceof Error ? err.message : "Translation failed";
            await prisma.job
              .update({
                where: { id: job.id },
                data: { status: "AWAITING_TRANSLATION", stage: "translate", errorMessage: msg },
              })
              .catch(() => {});
            await prisma.jobEvent
              .create({
                data: {
                  jobId: job.id,
                  stage: "translate",
                  status: "AWAITING_TRANSLATION",
                  level: "error",
                  message: `Saved-key translation failed (${msg}). You can retry or paste JSON/SRT manually.`,
                },
              })
              .catch(() => {});
          });
        });

        return NextResponse.json(
          {
            job: toPublicJob(runningJob),
            usedUserKey: true,
            async: true,
          },
          { status: 202, headers: { "Cache-Control": "no-store" } },
        );
      }

      // Synchronous path (keeps tests & non-async API callers returning 200 DONE directly)
      assertValidTransition(job.status, "RUNNING");
      await prisma.job.update({
        where: { id: job.id },
        data: {
          status: "RUNNING",
          stage: "translate",
          lang: targetLang,
          voiceId: nextVoiceId,
        },
      });

      const provider = await runSavedKeyTranslationJob({
        jobId: job.id,
        userKeys,
        fromLang,
        toLang: targetLang,
        style,
        keepNames: effectiveKeepNames,
        aiMock,
        wantsRender,
      });

      const finished = await prisma.job.findUnique({ where: { id: job.id } });
      return NextResponse.json(
        {
          job: finished ? toPublicJob(finished) : toPublicJob(job),
          usedUserKey: true,
          provider: provider ?? "gemini",
        },
        { status: 200, headers: { "Cache-Control": "no-store" } },
      );
    }

    const pkg = buildManualGeminiPrompt({
      segments,
      targetLang,
      style,
      keepNames: sanitizeKeepNamesList(body.keepNames ?? script.keepNames),
    });

    return NextResponse.json(
      {
        jobId: job.id,
        targetLang,
        ...pkg,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}
