import fs from "node:fs/promises";
import { NextResponse, type NextRequest } from "next/server";
import { ApiError } from "@alice/core/errors";
import { detectImageUploadFormat, MAX_PROOF_BYTES } from "@alice/core/payments";
import { resolveSafeStoragePath, storage } from "@alice/pipeline";
import { requireAuth } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { jsonError } from "@/lib/http";
import { randomToken } from "@/lib/session";

export const dynamic = "force-dynamic";

const POSTER_PATH_RE = /^posters\/([A-Za-z0-9_-]+)\/([A-Za-z0-9_-]+\.(jpg|png|webp))$/;

export async function GET(request: NextRequest) {
  try {
    const ctx = await requireAuth(request);
    const rel = request.nextUrl.searchParams.get("path")?.trim() ?? "";
    const match = POSTER_PATH_RE.exec(rel);
    if (!match) {
      throw new ApiError("NOT_FOUND", "Poster image not found.");
    }
    const ownerId = match[1]!;
    if (ownerId !== ctx.user.id && ctx.user.role !== "ADMIN") {
      throw new ApiError("NOT_FOUND", "Poster image not found.");
    }

    const absPath = resolveSafeStoragePath(rel);
    const bytes = await fs.readFile(absPath).catch(() => null);
    if (!bytes) {
      throw new ApiError("NOT_FOUND", "Poster image not found.");
    }

    const contentType = rel.endsWith(".png")
      ? "image/png"
      : rel.endsWith(".webp")
        ? "image/webp"
        : "image/jpeg";
    return new NextResponse(new Uint8Array(bytes), {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Cache-Control": "private, max-age=3600",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    verifyCsrf(request);
    const ctx = await requireAuth(request);

    const form = await request.formData().catch(() => null);
    if (!form) {
      throw new ApiError("VALIDATION_FAILED", "Expected multipart/form-data.");
    }

    const file = form.get("file");
    if (!(file instanceof File)) {
      throw new ApiError("VALIDATION_FAILED", "Poster image file is required.");
    }
    if (file.size <= 0 || file.size > MAX_PROOF_BYTES) {
      throw new ApiError("UPLOAD_SIZE_EXCEEDED", "Poster image must be between 1 byte and 5 MB.");
    }

    const buf = Buffer.from(await file.arrayBuffer());
    const fmt = detectImageUploadFormat(buf);
    if (!fmt) {
      throw new ApiError("SOURCE_UNSUPPORTED", "Poster must be a valid JPG, PNG, or WebP image.");
    }

    const relPath = `posters/${ctx.user.id}/${randomToken(10)}.${fmt}`;
    await storage.writeFile(relPath, buf);

    return NextResponse.json(
      { bgImagePath: relPath },
      { status: 201, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}
