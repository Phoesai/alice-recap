import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@alice/db";
import { ApiError } from "@alice/core/errors";
import { sanitizeKeepNamesList } from "@alice/core/glossary";
import { buildManualGeminiPrompt } from "@alice/core/manual";
import type { JobScriptData } from "@alice/pipeline";
import { requireAuth } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { jsonError, parseJson } from "@/lib/http";

export const dynamic = "force-dynamic";

const reqSchema = z.object({
  jobId: z.string().trim().min(1).optional(),
  targetLang: z.enum(["my", "en"]).default("my"),
  style: z.enum(["recap", "literal"]).default("literal"),
  keepNames: z.array(z.string().trim().min(1).max(120)).max(100).optional(),
  segments: z
    .array(
      z.object({
        start: z.number().min(0),
        end: z.number().min(0),
        text: z.string().trim().min(1),
      }),
    )
    .optional(),
});

export async function POST(request: NextRequest) {
  try {
    verifyCsrf(request);
    const ctx = await requireAuth(request);
    const body = await parseJson(request, reqSchema);

    let segments: Array<{ start: number; end: number; text: string; translated?: string }> =
      (body.segments ?? []).map((s) => ({
        start: s.start ?? 0,
        end: s.end ?? 0,
        text: s.text ?? "",
      }));
    let targetLang: string = body.targetLang ?? "my";
    let keepNames = sanitizeKeepNamesList(body.keepNames);

    if (body.jobId) {
      const job = await prisma.job.findUnique({ where: { id: body.jobId } });
      if (!job || job.userId !== ctx.user.id) {
        throw new ApiError("JOB_NOT_FOUND", "Job not found.");
      }
      const script = (job.script as JobScriptData | null) ?? {};
      segments = script.segments ?? [];
      targetLang = job.lang || targetLang;
      if (keepNames.length === 0 && Array.isArray(script.keepNames)) {
        keepNames = sanitizeKeepNamesList(script.keepNames);
      }
    }

    if (segments.length === 0) {
      throw new ApiError("JOB_NOT_READY", "No transcript segments available to build prompt.");
    }

    const pkg = buildManualGeminiPrompt({
      segments,
      targetLang,
      style: body.style,
      keepNames,
    });

    return NextResponse.json(pkg, { status: 200, headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return jsonError(err);
  }
}
