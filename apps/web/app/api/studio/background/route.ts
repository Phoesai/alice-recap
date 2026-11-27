import { NextResponse, type NextRequest } from "next/server";
import { ApiError } from "@alice/core/errors";
import { detectImageUploadFormat, MAX_PROOF_BYTES } from "@alice/core/payments";
import { storage } from "@alice/pipeline";
import { requireAuth, requireNotMaintenance } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { jsonError } from "@/lib/http";
import { randomToken } from "@/lib/session";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    verifyCsrf(request);
    const ctx = await requireAuth(request);
    await requireNotMaintenance();

    const form = await request.formData().catch(() => null);
    if (!form) {
      throw new ApiError("VALIDATION_FAILED", "Expected multipart/form-data.");
    }

    const file = form.get("file");
    if (!(file instanceof File)) {
      throw new ApiError("VALIDATION_FAILED", "Background image file is required.");
    }
    if (file.size <= 0 || file.size > MAX_PROOF_BYTES) {
      throw new ApiError("UPLOAD_SIZE_EXCEEDED", "Background image must be between 1 byte and 5 MB.");
    }

    const buf = Buffer.from(await file.arrayBuffer());
    const fmt = detectImageUploadFormat(buf);
    if (!fmt) {
      throw new ApiError(
        "SOURCE_UNSUPPORTED",
        "Background image must be a valid JPG, PNG, or WebP image.",
      );
    }

    const relPath = `posters/${ctx.user.id}/bg_${randomToken(10)}.${fmt}`;
    await storage.writeFile(relPath, buf);

    return NextResponse.json(
      {
        bgImagePath: relPath,
        previewUrl: `/api/look/poster?path=${encodeURIComponent(relPath)}`,
        format: fmt,
      },
      { status: 201, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}
