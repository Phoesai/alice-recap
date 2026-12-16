import { createHash } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@alice/db";
import { ApiError } from "@alice/core/errors";
import { requireActiveLicense, requireNotMaintenance } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { jsonError } from "@/lib/http";
import { storage } from "@/lib/storage";

export const dynamic = "force-dynamic";

const MAX_BROWSER_OUTPUT_BYTES = 512 * 1024 * 1024;

async function handleUpload(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    verifyCsrf(request);
    const ctx = await requireActiveLicense(request);
    await requireNotMaintenance();
    const { id } = await context.params;

    const job = await prisma.job.findUnique({ where: { id } });
    if (!job || job.userId !== ctx.user.id) {
      throw new ApiError("JOB_NOT_FOUND", "Job not found.");
    }
    if (job.status !== "AWAITING_BROWSER_RENDER") {
      throw new ApiError(
        "JOB_NOT_READY",
        "Job is not awaiting a browser-rendered upload.",
      );
    }

    const contentType = request.headers.get("content-type") ?? "";
    let bytesBuf: Buffer;

    if (contentType.includes("multipart/form-data")) {
      const form = await request.formData();
      const file = form.get("file");
      if (!(file instanceof File)) {
        throw new ApiError("VALIDATION_FAILED", "Missing rendered MP4 file.");
      }
      bytesBuf = Buffer.from(await file.arrayBuffer());
    } else {
      bytesBuf = Buffer.from(await request.arrayBuffer());
    }

    if (bytesBuf.byteLength === 0) {
      throw new ApiError("UPLOAD_EMPTY_CHUNK", "Uploaded rendered output is empty.");
    }
    if (bytesBuf.byteLength > MAX_BROWSER_OUTPUT_BYTES) {
      throw new ApiError("UPLOAD_SIZE_EXCEEDED", "Rendered output exceeds 512 MB cap.");
    }

    const relPath = `jobs/${job.id}/output.browser.mp4`;
    await storage.writeFile(relPath, bytesBuf);
    const sha256 = createHash("sha256").update(bytesBuf).digest("hex");

    return NextResponse.json(
      { ok: true, bytes: bytesBuf.byteLength, sha256 },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  return handleUpload(request, context);
}

export async function PUT(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  return handleUpload(request, context);
}
