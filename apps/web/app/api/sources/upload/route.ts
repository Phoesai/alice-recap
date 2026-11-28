import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { ADMIN_UNLIMITED_MAX_LEN_MIN, isUnlimitedAdmin } from "@alice/core/credit";
import { ApiError } from "@alice/core/errors";
import { FAST_UPLOAD_CHUNK_SIZE } from "@alice/core/upload";
import { requireAuth, requireNotMaintenance } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { jsonError } from "@/lib/http";
import { maxUploadBytes } from "@/lib/jobs";
import { initUploadSource, listUserSources, type LinkSourceRecord } from "@/lib/link-sources";

export const dynamic = "force-dynamic";

const initUploadSchema = z.object({
  fileName: z.string().trim().min(1).max(255),
  size: z.number().int().positive(),
  lastModified: z.number().nonnegative().optional(),
  sourceKind: z.enum(["VIDEO", "AUDIO"]).default("VIDEO"),
  durationSeconds: z.number().positive().max(86_400).optional(),
});

function toPublicSource(s: LinkSourceRecord) {
  return {
    sourceId: s.sourceId,
    kind: s.kind ?? "LINK",
    sourceKind: s.sourceKind ?? "VIDEO",
    status: s.status,
    platform: s.platform,
    title: s.title,
    url: s.url,
    durationSeconds: s.durationSeconds,
    bytes: s.bytes,
    totalBytes: s.totalBytes ?? s.bytes,
    receivedBytes: s.receivedBytes ?? s.bytes ?? 0,
    uploadedRanges: s.uploadedRanges ?? [],
    format: s.format,
    errorCode: s.errorCode,
    errorReason: s.errorReason ?? null,
    errorMessage: s.errorMessage,
    logs: s.logs ?? [],
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
  };
}

export async function GET(request: NextRequest) {
  try {
    const ctx = await requireAuth(request);
    const items = await listUserSources(ctx.user.id);
    return NextResponse.json(
      { sources: items.map(toPublicSource) },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    verifyCsrf(request);
    const ctx = await requireAuth(request);
    await requireNotMaintenance();

    const parsed = initUploadSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      throw new ApiError("VALIDATION_FAILED", "Invalid upload metadata.");
    }

    const { fileName, size, lastModified, sourceKind, durationSeconds } = parsed.data;
    if (size > maxUploadBytes()) {
      throw new ApiError("UPLOAD_SIZE_EXCEEDED", "The file is larger than the limit.");
    }

    const maxLenMin = isUnlimitedAdmin(ctx.user)
      ? Math.max(ctx.wallet.maxLenMin, ADMIN_UNLIMITED_MAX_LEN_MIN)
      : ctx.wallet.maxLenMin;
    if (durationSeconds && durationSeconds > maxLenMin * 60) {
      throw new ApiError("PLAN_LIMIT_VIDEO_LENGTH", `Video exceeds ${maxLenMin} minute limit.`, {
        max: maxLenMin,
      });
    }

    const record = await initUploadSource({
      userId: ctx.user.id,
      fileName,
      size,
      lastModified: lastModified ?? null,
      sourceKind,
      durationSeconds: durationSeconds ?? null,
    });

    return NextResponse.json(
      {
        source: toPublicSource(record),
        chunkSize: FAST_UPLOAD_CHUNK_SIZE,
      },
      { status: 201, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}
