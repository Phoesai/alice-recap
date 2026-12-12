import { NextResponse, type NextRequest } from "next/server";
import { isAllowedSourceUrl } from "@alice/core/upload";
import { enqueuePipelineStart } from "@/lib/queue";
import { isServerFfmpegEnabled, runtimeEnv } from "@/lib/env";
import { jsonError } from "@/lib/http";
import { startLinkSourceDownload } from "@/lib/link-sources";
import { getActiveStorageDriver } from "@/lib/storage";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  try {
    const rawEnv = runtimeEnv();
    const secret = rawEnv.RENDER_WORKER_SECRET?.trim() || rawEnv.WORKER_SHARED_SECRET?.trim();
    const authorization = request.headers.get("authorization") ?? "";
    if (!secret || authorization !== `Bearer ${secret}`) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const body = await request.json() as Record<string, unknown>;

    if (body.task === "render") {
      if (!isServerFfmpegEnabled(rawEnv)) {
        return NextResponse.json({ error: "Server FFmpeg fallback is disabled" }, { status: 503 });
      }
      if (typeof body.jobId !== "string" || !/^[A-Za-z0-9_-]{8,80}$/.test(body.jobId)) {
        return NextResponse.json({ error: "Invalid job id" }, { status: 400 });
      }
      const queued = await enqueuePipelineStart(body.jobId, "render");
      return NextResponse.json({ ok: true, driver: queued.driver }, { status: 202 });
    }

    if (body.task === "link") {
      const { userId, url, maxLenMin, cookiesText, aiMock } = body;
      if (typeof userId !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(userId) ||
          typeof url !== "string" || !isAllowedSourceUrl(url) ||
          typeof maxLenMin !== "number" || !Number.isFinite(maxLenMin) || maxLenMin <= 0 ||
          (cookiesText !== null && cookiesText !== undefined && typeof cookiesText !== "string")) {
        return NextResponse.json({ error: "Invalid link worker request" }, { status: 400 });
      }
      // Link records/media must be visible to the Cloudflare app's polling APIs.
      if (getActiveStorageDriver() !== "r2") {
        return NextResponse.json({ error: "Shared R2 storage is required for Render link delegation" }, { status: 503 });
      }
      const record = await startLinkSourceDownload({
        userId, url, maxLenMin, cookiesText: typeof cookiesText === "string" ? cookiesText : null,
        aiMock: aiMock === true,
      });
      return NextResponse.json(record, { status: 202, headers: { "Cache-Control": "no-store" } });
    }

    return NextResponse.json({ error: "Unsupported worker task" }, { status: 400 });
  } catch (error) {
    return jsonError(error);
  }
}
