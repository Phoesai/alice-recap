import path from "node:path";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@alice/db";
import { ApiError } from "@alice/core/errors";
import { lookSchema, resolveLookSplitSeconds } from "@alice/core/look";
import {
  renderThumbnailJpeg,
  resolveSafeStoragePath,
  settleJobSuccess,
  splitVideoIntoParts,
  verifyBrowserRenderedMp4,
  type JobScriptData,
} from "@alice/pipeline";
import { requireActiveLicense, requireNotMaintenance } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { env, isServerFfmpegEnabled } from "@/lib/env";
import { jsonError, parseJson } from "@/lib/http";
import { enqueuePipelineStart } from "@/lib/queue";
import {
  createScopedTempDir,
  ensureLocalInputFile,
  storage,
} from "@/lib/storage";

export const dynamic = "force-dynamic";

const completeSchema = z.object({
  bytes: z.number().int().positive(),
  sha256: z.string().regex(/^[0-9a-fA-F]{64}$/),
  objectKey: z.string().trim().min(1).max(512).optional(),
  engine: z.enum(["browser-hw", "browser-wasm"]).default("browser-hw"),
  durationSeconds: z.number().positive().max(36000).optional(),
  thumbBase64: z.string().max(2_800_000).optional(),
});

async function maybeMaterialize(relPath: string | null | undefined): Promise<string | null> {
  if (!relPath) return null;
  if (storage.driver !== "r2") return resolveSafeStoragePath(relPath);
  const exists = await storage.stat(relPath).catch(() => null);
  if (!exists) return null;
  return ensureLocalInputFile(relPath).catch(() => null);
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    verifyCsrf(request);
    const ctx = await requireActiveLicense(request);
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

    if (body.objectKey) {
      const expectedObjectKey = `jobs/${job.id}/output.mp4`;
      if (storage.driver !== "r2" || body.objectKey !== expectedObjectKey) {
        throw new ApiError("VALIDATION_FAILED", "Invalid direct browser-render object key.");
      }
      const uploadedObject = await storage.stat(expectedObjectKey);
      if (!uploadedObject || uploadedObject.size !== body.bytes) {
        throw new ApiError("UPLOAD_INCOMPLETE", "The direct browser-render upload is missing or has an unexpected size.");
      }

      // Reuse the existing verification and post-render pipeline (thumbnail, splitting,
      // and metadata) after materializing the canonical R2 object in the legacy temp key.
      await storage.copy(expectedObjectKey, `jobs/${job.id}/output.browser.mp4`);
    }

    const browserRel = `jobs/${job.id}/output.browser.mp4`;
    const browserLocalPath =
      storage.driver === "r2"
        ? (await ensureLocalInputFile(browserRel).catch(() => null)) ??
          resolveSafeStoragePath(browserRel)
        : resolveSafeStoragePath(browserRel);
    const aiMock = env().AI_MOCK;

    const verified = await verifyBrowserRenderedMp4({
      absPath: browserLocalPath,
      expectedBytes: body.bytes,
      expectedSha256: body.sha256,
      aiMock,
    });

    if (!verified.ok) {
      await storage.remove(browserRel).catch(() => {});
      if (!isServerFfmpegEnabled()) {
        throw new ApiError(
          "RENDER_UNSUPPORTED_BROWSER",
          "Browser render verification failed and server FFmpeg fallback is disabled. Enable ENABLE_SERVER_FFMPEG=true to allow server rendering.",
        );
      }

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
    const isR2 = storage.driver === "r2";
    const work = isR2 ? await createScopedTempDir("alice-brc-") : null;

    let splitParts;
    const thumbRel = `jobs/${job.id}/thumb.jpg`;
    const partsRelDir = `jobs/${job.id}/parts`;
    const engine = body.engine ?? "browser-hw";
    const renderPath = engine === "browser-wasm" ? "browser-wasm" : "browser-hw";
    const outDurationSec = body.durationSeconds ?? job.sourceSeconds ?? 30;

    try {
      await storage.copy(browserRel, finalRel);
      await storage.remove(browserRel).catch(() => {});

      const parsedLook = lookSchema.safeParse(job.look).data;
      const aiCoverRel =
        parsedLook?.layout === "fb_poster_bg" &&
        parsedLook.fbPoster.bgMode === "ai_cover" &&
        parsedLook.fbPoster.bgImagePath?.startsWith(`posters/${job.userId}/`) &&
        !parsedLook.fbPoster.bgImagePath.includes("..")
          ? parsedLook.fbPoster.bgImagePath
          : null;

      const srcAbs = await maybeMaterialize(job.sourcePath);
      const thumbAbs = work ? path.join(work.dir, "thumb.jpg") : resolveSafeStoragePath(thumbRel);

      let wroteThumb = false;
      if (aiCoverRel) {
        const coverAbs = await maybeMaterialize(aiCoverRel);
        await renderThumbnailJpeg({
          sourceAbsPath: srcAbs,
          outThumbAbsPath: thumbAbs,
          coverBgAbsPath: coverAbs,
          aiMock,
        });
        if (work) {
          await storage.writeFileFromPath(thumbRel, thumbAbs, { contentType: "image/jpeg" });
        }
        wroteThumb = true;
      }

      if (!wroteThumb && body.thumbBase64) {
        const cleaned = body.thumbBase64.replace(/^data:image\/jpeg;base64,/, "");
        const thumbBuf = Buffer.from(cleaned, "base64");
        if (thumbBuf.length >= 2 && thumbBuf[0] === 0xff && thumbBuf[1] === 0xd8) {
          await storage.writeFile(thumbRel, thumbBuf, { contentType: "image/jpeg" });
          wroteThumb = true;
        }
      }

      if (!wroteThumb) {
        await renderThumbnailJpeg({
          sourceAbsPath: srcAbs,
          outThumbAbsPath: thumbAbs,
          aiMock,
        });
        if (work) {
          await storage.writeFileFromPath(thumbRel, thumbAbs, { contentType: "image/jpeg" });
        }
      }

      const splitInputAbs = isR2
        ? await ensureLocalInputFile(finalRel)
        : resolveSafeStoragePath(finalRel);
      const partsDirAbs = work
        ? path.join(work.dir, "parts")
        : resolveSafeStoragePath(partsRelDir);

      splitParts = await splitVideoIntoParts({
        inputAbsPath: splitInputAbs,
        outDirAbsPath: partsDirAbs,
        relDir: partsRelDir,
        durationSeconds: outDurationSec,
        segmentSeconds: resolveLookSplitSeconds(parsedLook),
        aiMock,
      });

      if (work) {
        await storage.removePrefix(`${partsRelDir}/`).catch(() => 0);
        for (const part of splitParts) {
          await storage.writeFileFromPath(
            part.path,
            path.join(partsDirAbs, path.posix.basename(part.path)),
            { contentType: "video/mp4" },
          );
        }
      }
    } finally {
      await work?.cleanup();
    }

    const nextScript: JobScriptData = {
      ...((job.script as JobScriptData | null) ?? {}),
      splitParts: splitParts.length > 0 ? splitParts : undefined,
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
    }, undefined, nextScript.activeRunToken);

    return NextResponse.json(
      { ok: true, status: "DONE", renderPath, bytes: verified.bytes, sha256: verified.sha256 },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}
