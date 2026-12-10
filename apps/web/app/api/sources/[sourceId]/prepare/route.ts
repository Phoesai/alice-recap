import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { AI_ENGINE_PREFERENCES } from "@alice/core/ai-gateway";
import { ApiError } from "@alice/core/errors";
import { requireLocalSoloOrAuth, requireNotMaintenance } from "@/lib/auth";
import { localByokKeysSchema, toEphemeralUserKeys } from "@/lib/byok-local";
import { verifyCsrf } from "@/lib/csrf";
import { jsonError } from "@/lib/http";
import { readLinkSource } from "@/lib/link-sources";
import {
  readSourcePrep,
  readSourcePrepSrt,
  startSourcePrep,
  toPublicPrep,
} from "@/lib/source-prep";

export const dynamic = "force-dynamic";

const prepareSchema = z.object({
  mode: z.enum(["MANUAL", "SUBTITLE", "AI", "PRO", "DUBBING"]),
  lang: z.enum(["my", "en"]).default("my"),
  aiProvider: z.enum(AI_ENGINE_PREFERENCES).optional(),
  narrativePov: z.enum(["third_person", "first_person", "multi_character"]).optional(),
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
      { prep: toPublicPrep(prep) },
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

    const source = await readLinkSource(ctx.user.id, sourceId);
    if (
      source.status === "READY" &&
      typeof source.bytes === "number" && source.bytes > 0 &&
      typeof source.durationSeconds === "number" && Number.isFinite(source.durationSeconds) && source.durationSeconds > 0
    ) {
      // Metadata from upload/download already includes a valid duration. Kick optional
      // preview preparation in the background, but never make Start Processing wait.
      const prep = await startSourcePrep({
        userId: ctx.user.id,
        sourceId,
        mode: parsed.data.mode,
        lang: parsed.data.lang,
        aiProvider: parsed.data.aiProvider,
        narrativePov: parsed.data.narrativePov,
        movieTitle: parsed.data.movieTitle,
        forceRetry: parsed.data.retry,
        ephemeralKeys: toEphemeralUserKeys(parsed.data.localByokKeys),
      }).catch((err) => {
        console.warn("[source-prep:background-start]", sourceId, err instanceof Error ? err.message : err);
      });
      return NextResponse.json(
        { prep, sourceReady: true },
        { status: 200, headers: { "Cache-Control": "no-store" } },
      );
    }

    const prep = await startSourcePrep({
      userId: ctx.user.id,
      sourceId,
      mode: parsed.data.mode,
      lang: parsed.data.lang,
      aiProvider: parsed.data.aiProvider,
      narrativePov: parsed.data.narrativePov,
      movieTitle: parsed.data.movieTitle,
      forceRetry: parsed.data.retry,
      ephemeralKeys: toEphemeralUserKeys(parsed.data.localByokKeys),
    });

    return NextResponse.json(
      { prep: toPublicPrep(prep) },
      { status: prep.status === "READY" ? 200 : 202, headers: { "Cache-Control": "no-store" } },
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
