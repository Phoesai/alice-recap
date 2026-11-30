import { NextResponse, type NextRequest } from "next/server";
import { requireLocalSoloOrAuth } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { jsonError } from "@/lib/http";
import { cancelLinkSourceDownload } from "@/lib/link-sources";

export const dynamic = "force-dynamic";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ sourceId: string }> },
) {
  try {
    verifyCsrf(request);
    const ctx = await requireLocalSoloOrAuth(request);
    const { sourceId } = await context.params;
    const record = await cancelLinkSourceDownload(ctx.user.id, sourceId);
    return NextResponse.json(
      {
        cancelled: true,
        sourceId: record.sourceId,
        status: record.status,
        logs: record.logs ?? [],
        source: {
          sourceId: record.sourceId,
          status: record.status,
          platform: record.platform,
          title: record.title,
          url: record.url,
          resolvedUrl: record.url,
          durationSeconds: record.durationSeconds,
          bytes: record.bytes,
          format: record.format,
          errorCode: record.errorCode,
          errorReason: record.errorReason ?? null,
          errorMessage: record.errorMessage,
          logs: record.logs ?? [],
        },
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}
