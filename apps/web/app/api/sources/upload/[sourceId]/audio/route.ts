import { NextResponse, type NextRequest } from "next/server";
import { ApiError } from "@alice/core/errors";
import { requireLocalSoloOrAuth } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { jsonError } from "@/lib/http";
import { readLinkSource, sourceAudioRelPath } from "@/lib/link-sources";
import { storage } from "@/lib/storage";

export const dynamic = "force-dynamic";
const MAX_EXTRACTED_AUDIO_BYTES = 80 * 1024 * 1024;

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ sourceId: string }> },
) {
  try {
    verifyCsrf(request);
    const ctx = await requireLocalSoloOrAuth(request);
    const { sourceId } = await context.params;
    const source = await readLinkSource(ctx.user.id, sourceId);
    if (source.kind !== "UPLOAD" || source.sourceKind !== "VIDEO" || source.status !== "READY") {
      throw new ApiError("JOB_NOT_READY", "Browser audio can only be attached to a ready video upload.");
    }
    const bytes = Buffer.from(await request.arrayBuffer());
    if (bytes.length < 44 || bytes.length > MAX_EXTRACTED_AUDIO_BYTES) {
      throw new ApiError("UPLOAD_SIZE_EXCEEDED", "The extracted audio track has an invalid size.");
    }
    if (bytes.toString("ascii", 0, 4) !== "RIFF" || bytes.toString("ascii", 8, 12) !== "WAVE") {
      throw new ApiError("SOURCE_UNSUPPORTED", "The browser audio track must be PCM WAV.");
    }
    await storage.writeFile(sourceAudioRelPath(ctx.user.id, sourceId), bytes, {
      contentType: "audio/wav",
    });
    return NextResponse.json({ ok: true, bytes: bytes.length });
  } catch (error) {
    return jsonError(error);
  }
}
