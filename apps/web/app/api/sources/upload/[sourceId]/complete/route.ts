import { NextResponse, type NextRequest } from "next/server";
import { requireLocalSoloOrAuth, requireNotMaintenance } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { jsonError } from "@/lib/http";
import { maxUploadBytes } from "@/lib/jobs";
import { completeDirectUploadSource, toPublicSourceRecord } from "@/lib/link-sources";

export const dynamic = "force-dynamic";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ sourceId: string }> },
) {
  try {
    verifyCsrf(request);
    const ctx = await requireLocalSoloOrAuth(request);
    await requireNotMaintenance();
    const { sourceId } = await context.params;

    const record = await completeDirectUploadSource({
      userId: ctx.user.id,
      sourceId,
      maxUploadBytes: maxUploadBytes(),
    });

    return NextResponse.json(
      { source: toPublicSourceRecord(record) },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}
