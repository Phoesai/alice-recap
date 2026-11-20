import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@alice/db";
import { ApiError } from "@alice/core/errors";
import { lookSchema } from "@alice/core/look";
import { rerenderJobWithLook } from "@alice/pipeline";
import { requireAuth, requireNotMaintenance } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { env } from "@/lib/env";
import { jsonError, parseJson } from "@/lib/http";
import { toPublicJob } from "@/lib/jobs";

export const dynamic = "force-dynamic";

const rerenderSchema = z.object({
  look: lookSchema,
  voiceId: z.string().trim().max(64).optional(),
  lang: z.enum(["my", "th", "en"]).optional(),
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
    const body = await parseJson(request, rerenderSchema);

    const job = await prisma.job.findUnique({ where: { id } });
    if (!job || job.userId !== ctx.user.id) {
      throw new ApiError("JOB_NOT_FOUND", "Job not found.");
    }

    const updated = await rerenderJobWithLook(job.id, {
      look: lookSchema.parse(body.look),
      voiceId: body.voiceId,
      lang: body.lang,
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
