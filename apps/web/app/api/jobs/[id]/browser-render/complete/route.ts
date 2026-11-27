import fs from "node:fs/promises";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@alice/db";
import { ApiError } from "@alice/core/errors";
import { lookSchema } from "@alice/core/look";
import {
  renderThumbnailJpeg,
  resolveSafeStoragePath,
  settleJobSuccess,
  splitVideoIntoParts,
  verifyBrowserRenderedMp4,
  type JobScriptData,
} from "@alice/pipeline";
import { requireAuth, requireNotMaintenance } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { env } from "@/lib/env";
import { jsonError, parseJson } from "@/lib/http";
import { enqueuePipelineStart } from "@/lib/queue";
import { storage } from "@/lib/storage";

export const dynamic = "force-dynamic";

const completeSchema = z.object({
  bytes: z.number().int().positive(),
  sha256: z.string().regex(/^[0-9a-fA-F]{64}$/),
  engine: z.enum(["browser-hw", "browser-wasm"]).default("browser-hw"),
  durationSeconds: z.number().positive().max(36000).optional(),
  thumbBase64: z.string().max(2_800_000).optional(),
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
    const body = await parseJson(request, completeSchema);

    const job = await prisma.job.findUnique({ where: { id } });
    if (!job || job.userId !== ctx.user.id) {
      throw new ApiError("JOB_NOT_FOUND", "Job not found.");
    }
    if (job.status !== "AWAITING_BROWSER_RENDER") {
      throw new ApiError("JOB_NOT_READY", "Job is not awaiting browser render completion.");
    }

    const browserRel = `jobs/${job.id}/output.browser.mp4`;
    const browserAbs = resolveSafeStoragePath(browserRel);
    const aiMock = env().AI_MOCK;

    const verified = await verifyBrowserRenderedMp4({
      absPath: browserAbs,
      expectedBytes: body.bytes,
      expectedSha256: body.sha256,
      aiMock,
    });

    if (!verified.ok) {
      await fs.rm(browserAbs, { force: true }).catch(() => {});

      await prisma.jobEvent.create({
        data: {
          jobId: job.id,
          stage: "render",
          status: "RUNNING",
          level: "warn",
          message: `Browser render rejected (${verified.reason}) — auto-falling back to server render`,
          meta: { reason: verified.reason },
        },
      });

      await enqueuePipelineStart(job.id, "render");

      return NextResponse.json(
        {
          error: "Browser output failed server verification; switched to server render.",
          code: "RENDER_FAILED",
          reason: verified.reason,
          fallbackTriggered: true,
          renderPath: "server",
        },
        { status: 422, headers: { "Cache-Control": "no-store" } },
      );
    }

    const finalRel = `jobs/${job.id}/output.mp4`;
    const finalAbs = resolveSafeStoragePath(finalRel);
    await fs.rename(browserAbs, finalAbs);

    const thumbRel = `jobs/${job.id}/thumb.jpg`;
    const thumbAbs = resolveSafeStoragePath(thumbRel);
    const parsedLook = lookSchema.safeParse(job.look).data;
    const aiCoverRel =
      parsedLook?.layout === "fb_poster_bg" &&
      parsedLook.fbPoster.bgMode === "ai_cover" &&
      parsedLook.fbPoster.bgImagePath?.startsWith(`posters/${job.userId}/`) &&
      !parsedLook.fbPoster.bgImagePath.includes("..")
        ? parsedLook.fbPoster.bgImagePath
        : null;
    let wroteThumb = false;
    if (aiCoverRel) {
      await renderThumbnailJpeg({
        sourceAbsPath: job.sourcePath ? resolveSafeStoragePath(job.sourcePath) : null,
        outThumbAbsPath: thumbAbs,
        coverBgAbsPath: resolveSafeStoragePath(aiCoverRel),
        aiMock,
      });
      wroteThumb = true;
    }
    if (!wroteThumb && body.thumbBase64) {
      const cleaned = body.thumbBase64.replace(/^data:image\/jpeg;base64,/, "");
      const thumbBuf = Buffer.from(cleaned, "base64");
      if (thumbBuf.length >= 2 && thumbBuf[0] === 0xff && thumbBuf[1] === 0xd8) {
        await storage.writeFile(thumbRel, thumbBuf);
        wroteThumb = true;
      }
    }
    if (!wroteThumb) {
      const srcAbs = job.sourcePath ? resolveSafeStoragePath(job.sourcePath) : null;
      await renderThumbnailJpeg({
        sourceAbsPath: srcAbs,
        outThumbAbsPath: thumbAbs,
        aiMock,
      });
    }

    const engine = body.engine ?? "browser-hw";
    const renderPath = engine === "browser-wasm" ? "browser-wasm" : "browser-hw";
    const outDurationSec = body.durationSeconds ?? job.sourceSeconds ?? 30;
    const partsRelDir = `jobs/${job.id}/parts`;
    const splitParts = await splitVideoIntoParts({
      inputAbsPath: finalAbs,
      outDirAbsPath: resolveSafeStoragePath(partsRelDir),
      relDir: partsRelDir,
      durationSeconds: outDurationSec,
      segmentSeconds: 60,
      aiMock,
    });
    const nextScript: JobScriptData = {
      ...((job.script as JobScriptData | null) ?? {}),
      splitParts,
    };

    await settleJobSuccess(job.id, {
      outputPath: finalRel,
      outputBytes: BigInt(verified.bytes),
      outputSha256: verified.sha256,
      outputSeconds: outDurationSec,
      thumbPath: thumbRel,
      postKitPath: job.postKitPath ?? `jobs/${job.id}/postkit.txt`,
      srtPath: job.srtPath ?? `jobs/${job.id}/subtitles.srt`,
      renderPath,
      engine,
      script: nextScript,
      progress: 100,
      stage: "render",
    });

    return NextResponse.json(
      { ok: true, status: "DONE", renderPath, bytes: verified.bytes, sha256: verified.sha256 },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}
