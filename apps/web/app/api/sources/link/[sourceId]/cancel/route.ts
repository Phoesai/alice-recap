import { NextResponse, type NextRequest } from "next/server";
import { requireLocalSoloOrAuth } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { jsonError } from "@/lib/http";
import { cancelLinkSourceDownload, toPublicSourceRecord } from "@/lib/link-sources";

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
    const pub = toPublicSourceRecord(record);
    return NextResponse.json(
      {
        cancelled: true,
        sourceId: pub.sourceId,
        status: pub.status,
        logs: pub.logs,
        source: {
          ...pub,
          resolvedUrl: pub.url,
        },
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}
