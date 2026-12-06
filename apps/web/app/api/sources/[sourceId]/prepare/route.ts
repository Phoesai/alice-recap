import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { AI_ENGINE_PREFERENCES } from "@alice/core/ai-gateway";
import { ApiError } from "@alice/core/errors";
import { requireLocalSoloOrAuth, requireNotMaintenance } from "@/lib/auth";
import { localByokKeysSchema, toEphemeralUserKeys } from "@/lib/byok-local";
import { verifyCsrf } from "@/lib/csrf";
import { jsonError } from "@/lib/http";
import {
  readSourcePrep,
  readSourcePrepSrt,
  startSourcePrep,
  toPublicPrep,
} from "@/lib/source-prep";

export const dynamic = "force-dynamic";

function getPrepareStatus(status: "IDLE" | "RUNNING" | "READY" | "FAILED" | null): string {
  if (status === "RUNNING") return "preparing";
  if (status === "READY") return "ready";
  if (status === "FAILED") return "error";
  return "idle";
}

const prepareSchema = z.object({
  mode: z.enum(["MANUAL", "SUBTITLE", "AI", "PRO", "DUBBING"]),
  lang: z.enum(["my", "en"]).default("my"),
  aiProvider: z.enum(AI_ENGINE_PREFERENCES).optional(),
  movieTitle: z.string().trim().max(255).optional(),
  retry: z.boolean().optional(),
  localByokKeys: localByokKeysSchema.optional(),
});

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ sourceId: string }> },
) {
  try {
    const ctx = await requireLocalSoloOrAuth(request);
    const { sourceId } = await context.params;

    if (request.nextUrl.searchParams.get("download") === "srt") {
      const srt = await readSourcePrepSrt(ctx.user.id, sourceId);
      if (!srt) {
        throw new ApiError("NOT_FOUND", "Prepared subtitle file is not ready yet.");
      }
      const safeName = srt.fileName.replace(/["\r\n]/g, "_");
      return new NextResponse(srt.srtText, {
        status: 200,
        headers: {
          "Content-Type": "application/x-subrip; charset=utf-8",
          "Content-Disposition": `attachment; filename="${safeName}"`,
          "Cache-Control": "no-store",
        },
      });
    }

    const prep = await readSourcePrep(ctx.user.id, sourceId);
    return NextResponse.json(
      { status: getPrepareStatus(prep?.status ?? null), sourceId, prep: toPublicPrep(prep) },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ sourceId: string }> },
) {
  try {
    verifyCsrf(request);
    const ctx = await requireLocalSoloOrAuth(request);
    await requireNotMaintenance();
    const { sourceId } = await context.params;

    const parsed = prepareSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      throw new ApiError("VALIDATION_FAILED", "Invalid preparation parameters.");
    }

    const prep = await startSourcePrep({
      userId: ctx.user.id,
      sourceId,
      mode: parsed.data.mode,
      lang: parsed.data.lang,
      aiProvider: parsed.data.aiProvider,
      movieTitle: parsed.data.movieTitle,
      forceRetry: parsed.data.retry,
      ephemeralKeys:
        parsed.data.mode === "MANUAL"
          ? toEphemeralUserKeys(parsed.data.localByokKeys)
          : undefined,
    });

    return NextResponse.json(
      { status: getPrepareStatus(prep.status), sourceId, prep: toPublicPrep(prep) },
      {
        status: prep.status === "RUNNING" ? 202 : 200,
        headers: { "Cache-Control": "no-store" },
      },
    );
  } catch (err) {
    if (err instanceof ApiError && err.status === 429) {
      const res = jsonError(err);
      const retryAfter =
        typeof err.details?.retryAfterSeconds === "number"
          ? String(err.details.retryAfterSeconds)
          : undefined;
      if (retryAfter) {
        res.headers.set("Retry-After", retryAfter);
      }
      return res;
    }
    return jsonError(err);
  }
}
