import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@alice/db";
import { ApiError } from "@alice/core/errors";
import { requireActiveLicense, requireNotMaintenance } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { jsonError } from "@/lib/http";
import { storage } from "@/lib/storage";

export const dynamic = "force-dynamic";

export async function POST(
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
      throw new ApiError("JOB_NOT_READY", "Job is not awaiting a browser-rendered upload.");
    }

    const objectKey = `jobs/${job.id}/output.mp4`;
    const uploadUrl = await storage.getSignedUploadUrl(objectKey, { expiresInSeconds: 1800 });
    if (!uploadUrl) {
      return NextResponse.json(
        {
          directUpload: false,
          fallbackUploadUrl: `/api/jobs/${encodeURIComponent(job.id)}/browser-render/upload`,
        },
        { status: 200, headers: { "Cache-Control": "no-store" } },
      );
    }

    return NextResponse.json(
      {
        directUpload: true,
        uploadUrl,
        objectKey,
        headers: { "Content-Type": "video/mp4" },
        expiresInSeconds: 1800,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}
