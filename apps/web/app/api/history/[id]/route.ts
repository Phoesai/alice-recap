import { NextResponse, type NextRequest } from "next/server";
import { ApiError } from "@alice/core/errors";
import { requireLocalSoloOrAuth } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { jsonError } from "@/lib/http";
import { storage } from "@/lib/storage";
import { readVideoAnalyzerProject, videoAnalyzerProjectRelPath } from "@/lib/video-analyzer-store";
import { DELETE as deleteJob } from "@/app/api/jobs/[id]/route";

export const dynamic = "force-dynamic";

function safeOwnerId(userId: string): string {
  return userId.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64) || "local";
}

export async function DELETE(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    verifyCsrf(request);
    const ctx = await requireLocalSoloOrAuth(request);
    const { id } = await context.params;
    if (/^vo_[A-Za-z0-9_-]{8,64}$/.test(id)) {
      const prefix = `voiceovers/${safeOwnerId(ctx.user.id)}/`;
      const metaPath = `${prefix}${id}.json`;
      const metaBytes = await storage.readFile(metaPath).catch(() => null);
      if (!metaBytes) throw new ApiError("NOT_FOUND", "Voiceover not found.");
      let meta: { id?: string; userId?: string; extension?: string };
      try { meta = JSON.parse(metaBytes.toString("utf8")) as typeof meta; }
      catch { throw new ApiError("NOT_FOUND", "Voiceover not found."); }
      if (meta.id !== id || meta.userId !== ctx.user.id) throw new ApiError("NOT_FOUND", "Voiceover not found.");
      await storage.remove(`${prefix}${id}.${meta.extension === "wav" ? "wav" : "mp3"}`);
      await storage.remove(metaPath);
      return NextResponse.json({ ok: true }, { status: 200, headers: { "Cache-Control": "no-store" } });
    }
    if (/^va_[A-Za-z0-9_-]{8,64}$/.test(id)) {
      await readVideoAnalyzerProject(ctx.user.id, id);
      await storage.remove(videoAnalyzerProjectRelPath(ctx.user.id, id));
      return NextResponse.json({ ok: true }, { status: 200, headers: { "Cache-Control": "no-store" } });
    }
    return deleteJob(request, { params: Promise.resolve({ id }) });
  } catch (err) {
    return jsonError(err);
  }
}
