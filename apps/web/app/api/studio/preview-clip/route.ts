import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { ApiError } from "@alice/core/errors";
import { lookSchema } from "@alice/core/look";
import { requireLocalSoloOrAuth } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { jsonError } from "@/lib/http";
import { getLinkSourceMediaAbsPath, readLinkSource } from "@/lib/link-sources";
import { storage } from "@/lib/storage";

function isCloudflareWorkers(): boolean {
  return (
    typeof (globalThis as typeof globalThis & { WebSocketPair?: unknown }).WebSocketPair !== "undefined" ||
    (typeof navigator !== "undefined" && navigator.userAgent === "Cloudflare-Workers") ||
    process.env.CF_PAGES === "1" ||
    process.env.CLOUDFLARE === "1"
  );
}

function isEnoent(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error &&
    (error as { code?: string }).code === "ENOENT";
}

export const dynamic = "force-dynamic";

const previewRequestSchema = z.object({
  sourceId: z.string().min(1).max(128),
  startSec: z.number().min(0).max(36000).default(0),
  look: lookSchema.optional(),
});

export async function POST(request: NextRequest) {
  try {
    verifyCsrf(request);
    const ctx = await requireLocalSoloOrAuth(request);
    const body = previewRequestSchema.parse(await request.json().catch(() => null));
    const record = await readLinkSource(ctx.user.id, body.sourceId);
    if (record.status !== "READY") {
      throw new ApiError("NOT_FOUND", "Staged source video not found.");
    }
    const { mediaRel } = getLinkSourceMediaAbsPath(ctx.user.id, body.sourceId);
    if (isCloudflareWorkers()) {
      return NextResponse.json(
        { mode: "client-preview", reason: "SERVER_FFMPEG_UNAVAILABLE" },
        { status: 200, headers: { "Cache-Control": "private, no-store" } },
      );
    }

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "alice-preview-8s-"));
    const inputPath = path.join(tmpDir, "input.mp4");
    const outputPath = path.join(tmpDir, "preview-8s.mp4");

    try {
      const data = await storage.readFile(mediaRel);
      await fs.writeFile(inputPath, data, { mode: 0o600 });

      const maxHeight = process.env.RENDER ? 480 : 720;
      const vf = `scale=-2:'min(${maxHeight},ih)'`;

      const { execFile } = await import("node:child_process");
      try {
        await promisify(execFile)(
          "ffmpeg",
        [
          "-y",
          "-ss",
          String(body.startSec),
          "-t",
          "8",
          "-i",
          inputPath,
          "-vf",
          vf,
          "-c:v",
          "libx264",
          "-preset",
          "ultrafast",
          "-crf",
          "28",
          "-c:a",
          "aac",
          "-b:a",
          "96k",
          "-movflags",
          "+faststart",
          outputPath,
        ],
          { timeout: 20_000 },
        );
      } catch (error) {
        if (isEnoent(error)) {
          return NextResponse.json(
            { mode: "client-preview", reason: "SERVER_FFMPEG_UNAVAILABLE" },
            { status: 200, headers: { "Cache-Control": "private, no-store" } },
          );
        }
        throw error;
      }

      const outBytes = await fs.readFile(outputPath);
      return new NextResponse(new Uint8Array(outBytes), {
        status: 200,
        headers: {
          "Content-Type": "video/mp4",
          "Cache-Control": "private, no-store",
        },
      });
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  } catch (err) {
    return jsonError(err);
  }
}
