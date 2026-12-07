import { randomUUID } from "node:crypto";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { analyzeVideoWithFailover, createAiRegistry } from "@alice/ai";
import { ApiError } from "@alice/core/errors";
import { canonicalizeMediaUrl, detectMediaFormat, isAllowedSourceUrl } from "@alice/core/upload";
import { defaultMediaTools, extractVideoAnalyzerAssets } from "@alice/pipeline";
import { requireLocalSoloOrAuth } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { env } from "@/lib/env";
import { jsonError } from "@/lib/http";
import {
  listVideoAnalyzerProjects,
  readVideoAnalyzerProject,
  toPublicVideoAnalyzerProject,
  writeVideoAnalyzerProject,
  type VideoAnalyzerProject,
} from "@/lib/video-analyzer-store";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const MAX_ANALYZER_UPLOAD_BYTES_LOCAL = 200 * 1024 * 1024;
const MAX_ANALYZER_UPLOAD_BYTES_CLOUD = 32 * 1024 * 1024;

function getAnalyzerMaxUploadBytes(): number {
  const isLowMem = Boolean(process.env.RENDER) || os.totalmem() <= 768 * 1024 * 1024;
  return isLowMem ? MAX_ANALYZER_UPLOAD_BYTES_CLOUD : MAX_ANALYZER_UPLOAD_BYTES_LOCAL;
}
const jsonRequestSchema = z.object({
  url: z.string().trim().url().max(2_048),
  title: z.string().trim().max(160).optional(),
}).strict();

async function parseAnalysisSource(request: NextRequest): Promise<{
  file: File | null;
  url: string | null;
  title: string;
}> {
  const contentType = request.headers.get("content-type")?.toLowerCase() ?? "";
  if (contentType.includes("multipart/form-data")) {
    const form = await request.formData();
    const fileValue = form.get("file");
    const file = fileValue && typeof fileValue !== "string" && "arrayBuffer" in fileValue
      ? fileValue as File
      : null;
    const urlValue = form.get("url");
    const titleValue = form.get("title");
    const url = typeof urlValue === "string" && urlValue.trim() ? urlValue.trim() : null;
    const title = typeof titleValue === "string" ? titleValue.trim().slice(0, 160) : "";
    if (file && url) throw new ApiError("VALIDATION_FAILED", "Choose either a video file or a video link, not both.");
    return { file, url, title };
  }

  const body = jsonRequestSchema.parse(await request.json().catch(() => null));
  return { file: null, url: body.url, title: body.title ?? "" };
}

function mockVideoFileBytes(): Buffer {
  const bytes = Buffer.alloc(64);
  bytes.writeUInt32BE(24, 0);
  bytes.write("ftyp", 4, "ascii");
  bytes.write("isom", 8, "ascii");
  bytes.write("isomiso2", 16, "ascii");
  return bytes;
}

function titleFromSource(title: string, fileName: string, sourceUrl: string | null): string {
  const safeTitle = title.trim().replace(/[\r\n\t]+/g, " ").slice(0, 160);
  if (safeTitle) return safeTitle;
  if (fileName) return path.basename(fileName, path.extname(fileName)).slice(0, 160) || "Uploaded video";
  if (sourceUrl) {
    try {
      return new URL(sourceUrl).hostname.replace(/^www\./, "").slice(0, 160);
    } catch {
      // Fall through to the generic title.
    }
  }
  return "Video analysis";
}

export async function GET(request: NextRequest) {
  try {
    const ctx = await requireLocalSoloOrAuth(request);
    const projectId = request.nextUrl.searchParams.get("id");
    if (projectId) {
      const project = await readVideoAnalyzerProject(ctx.user.id, projectId);
      const publicProject = toPublicVideoAnalyzerProject(project);
      if (request.nextUrl.searchParams.get("download") === "1") {
        return NextResponse.json(publicProject, {
          status: 200,
          headers: {
            "Cache-Control": "private, no-store",
            "Content-Disposition": `attachment; filename="alice-analyzer-${projectId}.json"`,
          },
        });
      }
      return NextResponse.json({ project: publicProject }, { status: 200, headers: { "Cache-Control": "no-store" } });
    }
    const recentProjects = await listVideoAnalyzerProjects(ctx.user.id);
    return NextResponse.json({ recentProjects }, { status: 200, headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    verifyCsrf(request);
    const ctx = await requireLocalSoloOrAuth(request);
    const { file, url: rawUrl, title: titleHint } = await parseAnalysisSource(request);
    if (!file && !rawUrl) {
      throw new ApiError("VALIDATION_FAILED", "Upload a video or paste a supported video link.");
    }
    const runtime = env();
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "alice-video-analyzer-"));
    try {
      let sourceAbsPath = path.join(tmpDir, "analysis-source.mp4");
      let sourceName = "Video link";
      let sourceUrl: string | undefined;
      let durationHintSec: number | undefined;

      if (file) {
        const maxBytes = getAnalyzerMaxUploadBytes();
        const maxMb = Math.round(maxBytes / (1024 * 1024));
        if (file.size <= 0 || file.size > maxBytes) {
          throw new ApiError(
            "VALIDATION_FAILED",
            `Video file must be between 1 byte and ${maxMb} MB.`,
          );
        }
        const headerSlice = Buffer.from(await file.slice(0, 64).arrayBuffer());
        const detectedFormat = detectMediaFormat(headerSlice, "VIDEO");
        if (!detectedFormat) {
          throw new ApiError("SOURCE_UNSUPPORTED", "Use a supported MP4, MOV, MKV, AVI, FLV or WebM video.");
        }
        sourceName = path.basename(file.name || `uploaded-video.${detectedFormat}`).slice(0, 180);
        sourceAbsPath = path.join(tmpDir, `upload.${detectedFormat}`);

        const reader = file.stream().getReader();
        const out = fsSync.createWriteStream(sourceAbsPath, { mode: 0o600 });
        let written = 0;
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value) continue;
            written += value.byteLength;
            if (written > maxBytes) {
              throw new ApiError(
                "VALIDATION_FAILED",
                `Video file must be between 1 byte and ${maxMb} MB.`,
              );
            }
            await new Promise<void>((resolve, reject) => {
              out.write(Buffer.from(value), (err) => (err ? reject(err) : resolve()));
            });
          }
        } finally {
          await new Promise<void>((resolve) => out.end(() => resolve()));
          reader.releaseLock();
        }
      } else if (rawUrl) {
        if (!isAllowedSourceUrl(rawUrl)) {
          throw new ApiError("LINK_UNREACHABLE", "Use a supported YouTube, TikTok, Instagram, Facebook, Bilibili or RedNote link.");
        }
        sourceUrl = canonicalizeMediaUrl(rawUrl);
        sourceName = sourceUrl;
        if (runtime.AI_MOCK) {
          // Keyless local mode avoids external downloads but still exercises the media pipeline.
          await fs.writeFile(sourceAbsPath, mockVideoFileBytes(), { mode: 0o600 });
          durationHintSec = 60;
        } else {
          await defaultMediaTools.downloadLink({
            url: sourceUrl,
            outAbsPath: sourceAbsPath,
            maxLenMin: runtime.MAX_VIDEO_MINUTES,
            includeVideo: true,
            aiMock: false,
            signal: request.signal,
          });
        }
      }

      const assets = await extractVideoAnalyzerAssets({
        sourceAbsPath,
        workDir: tmpDir,
        durationHintSec,
        maxLenMin: runtime.MAX_VIDEO_MINUTES,
        aiMock: runtime.AI_MOCK,
        signal: request.signal,
        maxFrames: 6,
      });

      const ai = createAiRegistry({ aiMock: runtime.AI_MOCK });
      let transcriptSegments: Array<{ start: number; end: number; text: string }> = [];
      let transcriptLanguage = "unknown";
      let transcriptProvider = "unavailable";
      let transcriptStatus: "success" | "failed" = "failed";
      let transcriptError: string | undefined;
      try {
        const transcription = await ai.transcribe(
          {
            audio: assets.audio,
            durationHintSec: assets.probe.durationSeconds,
          },
          { signal: request.signal },
        );
        transcriptSegments = transcription.segments.map((segment) => ({
          start: segment.start,
          end: segment.end,
          text: segment.text,
        }));
        transcriptLanguage = transcription.language;
        transcriptProvider = transcription.provider;
        transcriptStatus = "success";
      } catch (err) {
        if (request.signal.aborted || (err instanceof DOMException && err.name === "AbortError")) {
          throw new DOMException("Aborted", "AbortError");
        }
        transcriptSegments = [];
        transcriptError = "Transcription failed. Analysis completed without a transcript.";
      }

      const transcript = transcriptSegments.map((segment) => segment.text).join(" ").slice(0, 40_000);
      const title = titleFromSource(titleHint, file?.name ?? "", sourceUrl ?? null);
      const analysis = await analyzeVideoWithFailover({
        title,
        durationSeconds: assets.probe.durationSeconds,
        transcript,
        transcriptLanguage,
        transcriptSegments,
        keyframes: assets.keyframes.map((frame) => ({
          timestampSec: frame.timestampSec,
          mimeType: frame.mimeType,
          dataBase64: frame.dataBase64,
        })),
        aiMock: runtime.AI_MOCK,
        signal: request.signal,
      });

      const id = `va_${randomUUID().replace(/-/g, "")}`;
      const createdAt = new Date().toISOString();
      const project: VideoAnalyzerProject = {
        ...analysis,
        id,
        userId: ctx.user.id,
        sourceName,
        ...(sourceUrl ? { sourceUrl } : {}),
        createdAt,
        updatedAt: createdAt,
        transcriptionProvider: transcriptProvider,
        transcriptStatus,
        ...(transcriptError ? { transcriptError } : {}),
      };
      await writeVideoAnalyzerProject(project);
      return NextResponse.json({ project: toPublicVideoAnalyzerProject(project) }, { status: 201, headers: { "Cache-Control": "no-store" } });
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  } catch (err) {
    return jsonError(err);
  }
}
