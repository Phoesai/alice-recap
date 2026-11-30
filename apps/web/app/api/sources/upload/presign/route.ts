import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { ADMIN_UNLIMITED_MAX_LEN_MIN, isUnlimitedAdmin } from "@alice/core/credit";
import { ApiError } from "@alice/core/errors";
import { requireLocalSoloOrAuth, requireNotMaintenance } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { jsonError } from "@/lib/http";
import { maxUploadBytes } from "@/lib/jobs";
import {
  getLinkSourceMediaAbsPath,
  initUploadSource,
  toPublicSourceRecord,
} from "@/lib/link-sources";
import { getActiveStorageDriver, storage } from "@/lib/storage";

export const dynamic = "force-dynamic";

const ALLOWED_VIDEO_MIMES = new Set([
  "video/mp4",
  "video/quicktime",
  "video/webm",
  "video/x-matroska",
  "video/matroska",
  "video/avi",
  "video/x-msvideo",
  "video/msvideo",
  "video/x-flv",
]);

const ALLOWED_AUDIO_MIMES = new Set([
  "audio/wav",
  "audio/x-wav",
  "audio/wave",
  "audio/vnd.wave",
  "audio/mpeg",
  "audio/mp3",
  "audio/mp4",
  "audio/x-m4a",
  "audio/ogg",
  "audio/aac",
  "audio/webm",
]);

const VIDEO_EXT_TO_MIME: Record<string, string> = {
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".mov": "video/quicktime",
  ".mkv": "video/x-matroska",
  ".webm": "video/webm",
  ".avi": "video/x-msvideo",
  ".flv": "video/x-flv",
};

const AUDIO_EXT_TO_MIME: Record<string, string> = {
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".ogg": "audio/ogg",
  ".aac": "audio/aac",
};

const presignSchema = z.object({
  fileName: z.string().trim().min(1).max(255),
  size: z.number().int().positive(),
  contentType: z.string().trim().max(128).optional().default(""),
  lastModified: z.number().nonnegative().optional(),
  sourceKind: z.enum(["VIDEO", "AUDIO"]).default("VIDEO"),
  durationSeconds: z.number().positive().max(86_400).optional(),
});

function validateAndNormalizeMime(
  fileName: string,
  rawContentType: string,
  sourceKind: "VIDEO" | "AUDIO",
): string {
  const baseMime = (rawContentType.split(";")[0] ?? "").trim().toLowerCase();
  const dotIdx = fileName.lastIndexOf(".");
  const ext = dotIdx >= 0 ? fileName.slice(dotIdx).toLowerCase() : "";

  if (sourceKind === "VIDEO") {
    if (ALLOWED_VIDEO_MIMES.has(baseMime)) {
      return baseMime;
    }
    if (!baseMime || baseMime === "application/octet-stream") {
      const mapped = VIDEO_EXT_TO_MIME[ext];
      if (mapped) return mapped;
    }
    throw new ApiError(
      "SOURCE_UNSUPPORTED",
      "This file type is not supported. Use MP4, MOV, MKV or WebM.",
    );
  }

  if (ALLOWED_AUDIO_MIMES.has(baseMime)) {
    return baseMime;
  }
  if (!baseMime || baseMime === "application/octet-stream") {
    if (AUDIO_EXT_TO_MIME[ext]) return AUDIO_EXT_TO_MIME[ext];
    // Browser audio-only extraction keeps the original video filename while uploading 16 kHz WAV
    if (VIDEO_EXT_TO_MIME[ext]) return "audio/wav";
  }
  throw new ApiError(
    "SOURCE_UNSUPPORTED",
    "This audio file type is not supported. Use WAV, MP3, OGG or AAC.",
  );
}

export async function POST(request: NextRequest) {
  try {
    verifyCsrf(request);
    const ctx = await requireLocalSoloOrAuth(request);
    await requireNotMaintenance();

    const parsed = presignSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      throw new ApiError("VALIDATION_FAILED", "Invalid upload presign metadata.");
    }

    const { fileName, size, contentType, lastModified, sourceKind, durationSeconds } = parsed.data;

    if (size > maxUploadBytes()) {
      throw new ApiError("UPLOAD_SIZE_EXCEEDED", "The file is larger than the limit.");
    }

    const resolvedMime = validateAndNormalizeMime(fileName, contentType, sourceKind);

    const maxLenMin = isUnlimitedAdmin(ctx.user)
      ? Math.max(ctx.wallet.maxLenMin, ADMIN_UNLIMITED_MAX_LEN_MIN)
      : ctx.wallet.maxLenMin;
    if (durationSeconds && durationSeconds > maxLenMin * 60) {
      throw new ApiError("PLAN_LIMIT_VIDEO_LENGTH", `Video exceeds ${maxLenMin} minute limit.`, {
        max: maxLenMin,
      });
    }

    if (getActiveStorageDriver() !== "r2") {
      return NextResponse.json(
        {
          directUpload: false,
          storageDriver: "local",
          fallbackUrl: "/api/sources/upload",
        },
        { status: 200, headers: { "Cache-Control": "no-store" } },
      );
    }

    const source = await initUploadSource({
      userId: ctx.user.id,
      fileName,
      size,
      lastModified: lastModified ?? null,
      sourceKind,
      durationSeconds: durationSeconds ?? null,
    });

    const completeUrl = `/api/sources/upload/${encodeURIComponent(source.sourceId)}/complete`;

    if (source.status === "READY") {
      return NextResponse.json(
        {
          directUpload: true,
          alreadyReady: true,
          storageDriver: "r2",
          source: toPublicSourceRecord(source),
          uploadUrl: null,
          method: "PUT",
          headers: { "Content-Type": resolvedMime },
          expiresInSeconds: 1800,
          completeUrl,
        },
        { status: 200, headers: { "Cache-Control": "no-store" } },
      );
    }

    const { mediaRel } = getLinkSourceMediaAbsPath(ctx.user.id, source.sourceId);
    const uploadUrl = await storage.getSignedUploadUrl(mediaRel, {
      expiresInSeconds: 1800,
    });

    if (!uploadUrl) {
      return NextResponse.json(
        {
          directUpload: false,
          storageDriver: "local",
          fallbackUrl: "/api/sources/upload",
        },
        { status: 200, headers: { "Cache-Control": "no-store" } },
      );
    }

    return NextResponse.json(
      {
        directUpload: true,
        alreadyReady: false,
        storageDriver: "r2",
        source: toPublicSourceRecord(source),
        uploadUrl,
        method: "PUT",
        headers: { "Content-Type": resolvedMime },
        objectKey: mediaRel,
        expiresInSeconds: 1800,
        completeUrl,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}
