import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@alice/db";
import { ApiError } from "@alice/core/errors";
import { lookSchema } from "@alice/core/look";
import { canRerenderJob } from "@alice/core/manual";
import { rerenderJobWithLook } from "@alice/pipeline";
import { requireActiveLicense, requireNotMaintenance } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { env } from "@/lib/env";
import { jsonError, parseJson } from "@/lib/http";
import { toPublicJob } from "@/lib/jobs";

export const dynamic = "force-dynamic";

const rerenderSchema = z.object({
  look: lookSchema,
  voiceId: z.string().trim().max(64).optional(),
  lang: z.enum(["my", "en"]).optional(),
  browserRerender: z.boolean().optional(),
  async: z.boolean().optional(),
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
    const body = await parseJson(request, rerenderSchema);

    const job = await prisma.job.findUnique({ where: { id } });
    if (!job || job.userId !== ctx.user.id) {
      throw new ApiError("JOB_NOT_FOUND", "Job not found.");
    }

    const parsedLook = lookSchema.parse(body.look);

    if (body.async) {
      const check = canRerenderJob(job);
      if (!check.ok) {
        throw new ApiError("RERENDER_UNAVAILABLE", check.reason);
      }

      const running = await prisma.$transaction(async (tx) => {
        const row = await tx.job.update({
          where: { id: job.id },
          data: {
            status: "RUNNING",
            stage: "render",
            progress: 82,
            look: parsedLook as object,
            ...(body.lang ? { lang: body.lang } : {}),
            ...(body.voiceId ? { voiceId: body.voiceId === "none" ? null : body.voiceId } : {}),
          },
        });
        await tx.jobEvent.create({
          data: {
            jobId: job.id,
            stage: "render",
            status: "RUNNING",
            level: "info",
            message: "Rendering updated Look & subtitles in background...",
          },
        });
        return row;
      });

      setImmediate(() => {
        void (async () => {
          // Restore DONE temporarily before calling rerenderJobWithLook's check
          await prisma.job.update({
            where: { id: job.id },
            data: { status: "DONE" },
          });
          await rerenderJobWithLook(job.id, {
            look: parsedLook,
            voiceId: body.voiceId === "none" ? undefined : body.voiceId,
            lang: body.lang,
            browserRerender: body.browserRerender,
            deps: {
              db: prisma,
              aiMock: env().AI_MOCK,
            },
          });
        })().catch(async (err) => {
          const msg = err instanceof Error ? err.message : "Re-render failed";
          await prisma.job
            .update({
              where: { id: job.id },
              data: { status: "DONE", errorMessage: msg },
            })
            .catch(() => {});
          await prisma.jobEvent
            .create({
              data: {
                jobId: job.id,
                stage: "render",
                status: "DONE",
                level: "error",
                message: `Re-render failed: ${msg}`,
              },
            })
            .catch(() => {});
        });
      });

      return NextResponse.json(
        { job: toPublicJob(running), async: true },
        { status: 202, headers: { "Cache-Control": "no-store" } },
      );
    }

    const updated = await rerenderJobWithLook(job.id, {
      look: parsedLook,
      voiceId: body.voiceId,
      lang: body.lang,
      browserRerender: body.browserRerender,
      deps: {
        db: prisma,
        aiMock: env().AI_MOCK,
      },
    });

    return NextResponse.json(
      { job: toPublicJob(updated) },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}
