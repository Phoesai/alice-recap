import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@alice/db";
import { ApiError } from "@alice/core/errors";
import type { RecapSplitPart } from "@alice/core/pipeline";
import { isPrismaConnectivityError, requireLocalSoloOrAuth } from "@/lib/auth";
import { createDownloadToken, type DownloadKind } from "@/lib/download-token";
import { isLocalSoloModeEnabled } from "@/lib/env";
import { jsonError } from "@/lib/http";
import { isLocalSoloJobId, readLocalSoloJob } from "@/lib/local-solo-jobs";
import { storage } from "@/lib/storage";

export const dynamic = "force-dynamic";

const ALLOWED_KINDS = new Set<string>(["srt", "video", "thumb", "postkit", "part", "narration", "script"]);

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const ctx = await requireLocalSoloOrAuth(request);
    const { id } = await context.params;
    const kindRaw = (request.nextUrl.searchParams.get("kind") ?? "srt") as DownloadKind;
    const partParam = request.nextUrl.searchParams.get("part");

    if (!ALLOWED_KINDS.has(kindRaw)) {
      throw new ApiError("VALIDATION_FAILED", "Invalid download kind.");
    }

    let job:
      | {
          id: string;
          userId: string;
          status: string;
          sourceName: string | null;
          script: unknown;
          srtPath: string | null;
          outputPath: string | null;
          thumbPath: string | null;
          postKitPath: string | null;
        }
      | null = null;

    if (isLocalSoloJobId(id)) {
      const local = await readLocalSoloJob(ctx.user.id, id);
      if (local) {
        job = {
          id: local.id,
          userId: local.userId,
          status: local.status,
          sourceName: local.sourceName,
          script: local.script,
          srtPath: local.srtPath,
          outputPath: local.videoPath,
          thumbPath: local.thumbPath,
          postKitPath: local.postKitPath,
        };
      }
    } else {
      try {
        job = await prisma.job.findUnique({ where: { id } });
      } catch (err) {
        if (
          (isLocalSoloModeEnabled() || process.env.NODE_ENV !== "production") &&
          isPrismaConnectivityError(err)
        ) {
          const local = await readLocalSoloJob(ctx.user.id, id);
          if (local) {
            job = {
              id: local.id,
              userId: local.userId,
              status: local.status,
              sourceName: local.sourceName,
              script: local.script,
              srtPath: local.srtPath,
              outputPath: local.videoPath,
              thumbPath: local.thumbPath,
              postKitPath: local.postKitPath,
            };
          }
        } else {
          throw err;
        }
      }
    }

    if (!job || job.userId !== ctx.user.id) {
      throw new ApiError("JOB_NOT_FOUND", "Job not found.");
    }

    if (job.status === "EXPIRED") {
      throw new ApiError("JOB_EXPIRED", "This job has expired.");
    }

    let partNum: number | undefined;
    let artifactRel: string | null = null;
    let artifactSuffix = "";
    if (kindRaw === "part") {
      const parsedPart = Number.parseInt(partParam ?? "", 10);
      if (!Number.isInteger(parsedPart) || parsedPart < 1) {
        throw new ApiError("VALIDATION_FAILED", "Invalid part number.");
      }
      const script = (job.script as { splitParts?: RecapSplitPart[] } | null) ?? null;
      const found = script?.splitParts?.find((p) => p.index === parsedPart);
      if (!found) {
        throw new ApiError("JOB_NOT_READY", "Requested split part is not ready.");
      }
      partNum = parsedPart;
      artifactRel = found.path;
      artifactSuffix = `.part${parsedPart}`;
    } else {
      const pathByKind: Partial<Record<DownloadKind, string | null>> = {
        narration: `jobs/${job.id}/narration.wav`,
        script: `jobs/${job.id}/script.txt`,
        srt: job.srtPath,
        video: job.outputPath,
        thumb: job.thumbPath,
        postkit: job.postKitPath,
      };
      artifactRel = pathByKind[kindRaw] ?? null;
      if ((kindRaw === "narration" || kindRaw === "script") && artifactRel && !(await storage.stat(artifactRel).catch(() => null))) {
        artifactRel = null;
      }
      if (!artifactRel) {
        throw new ApiError("JOB_NOT_READY", "Requested artifact is not ready yet.");
      }
    }

    const { token, expiresAt } = createDownloadToken({
      jobId: job.id,
      userId: ctx.user.id,
      kind: kindRaw,
      part: partNum,
      ttlSeconds: 30 * 60,
    });

    const url =
      kindRaw === "part" && partNum
        ? `/api/jobs/${encodeURIComponent(job.id)}/download?kind=part&part=${partNum}&token=${encodeURIComponent(token)}`
        : `/api/jobs/${encodeURIComponent(job.id)}/download?kind=${kindRaw}&token=${encodeURIComponent(token)}`;

    const extByKind: Record<string, string> = {
      srt: "srt",
      video: "mp4",
      thumb: "jpg",
      postkit: "txt",
      part: "mp4",
      narration: "wav",
      script: "txt",
    };
    const baseName = (job.sourceName ?? job.id).replace(/[^a-zA-Z0-9._-]/g, "_");
    const signedUrl = artifactRel
      ? await storage
          .getSignedDownloadUrl(artifactRel, {
            expiresInSeconds: 30 * 60,
            filename: `${baseName}${artifactSuffix}.${extByKind[kindRaw] ?? "bin"}`,
          })
          .catch(() => null)
      : null;

    return NextResponse.json(
      {
        url,
        expiresAt: expiresAt.toISOString(),
        ...(signedUrl ? { signedUrl } : {}),
        storageDriver: storage.driver,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}
