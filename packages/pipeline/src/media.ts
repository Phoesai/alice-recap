import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { ApiError } from "@alice/core/errors";
import { detectMediaFormat, isAllowedSourceUrl } from "@alice/core/upload";

const execFileAsync = promisify(execFile);

export type ProbeResult = {
  durationSeconds: number;
  hasAudio: boolean;
  format: string;
};

export interface MediaTools {
  probe(opts: {
    absPath: string;
    sourceKind: "VIDEO" | "AUDIO";
    durationHintSec?: number | null;
    maxLenMin: number;
    aiMock: boolean;
    signal?: AbortSignal;
  }): Promise<ProbeResult>;
  downloadLink(opts: {
    url: string;
    outAbsPath: string;
    maxLenMin: number;
    aiMock: boolean;
    signal?: AbortSignal;
  }): Promise<ProbeResult>;
  extractAudio(opts: {
    sourceAbsPath: string;
    outAudioAbsPath: string;
    sourceKind: "VIDEO" | "AUDIO" | "LINK";
    aiMock: boolean;
    signal?: AbortSignal;
  }): Promise<void>;
}

function isEnoent(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: string }).code === "ENOENT"
  );
}

function buildSilentWavStub(durationSec = 10): Buffer {
  const sampleRate = 16_000;
  const numSamples = Math.min(16_000 * 5, Math.max(1600, Math.round(durationSec * 160)));
  const dataBytes = numSamples * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(dataBytes, 40);
  return buf;
}

export const defaultMediaTools: MediaTools = {
  async probe({ absPath, sourceKind, durationHintSec, maxLenMin, aiMock, signal }) {
    const head = Buffer.alloc(64);
    const fh = await fs.open(absPath, "r").catch(() => null);
    if (!fh) {
      throw new ApiError("SOURCE_UNSUPPORTED", "Uploaded media file was not found.");
    }
    let bytesRead = 0;
    try {
      ({ bytesRead } = await fh.read(head, 0, 64, 0));
    } finally {
      await fh.close();
    }

    const detected = detectMediaFormat(head.subarray(0, bytesRead), sourceKind);
    if (!detected) {
      throw new ApiError(
        "SOURCE_UNSUPPORTED",
        "This file type is not supported. Use MP4, MOV, MKV or WebM.",
      );
    }

    if (aiMock) {
      const durationSeconds =
        typeof durationHintSec === "number" && durationHintSec > 0 ? durationHintSec : 120;
      if (durationSeconds > maxLenMin * 60) {
        throw new ApiError("SOURCE_TOO_LONG", `Video exceeds ${maxLenMin} minute limit.`, {
          max: maxLenMin,
        });
      }
      return {
        durationSeconds,
        hasAudio: true,
        format: detected,
      };
    }

    try {
      const { stdout } = await execFileAsync(
        "ffprobe",
        [
          "-v",
          "quiet",
          "-print_format",
          "json",
          "-show_format",
          "-show_streams",
          absPath,
        ],
        { timeout: 30_000, signal },
      );

      const parsed = JSON.parse(stdout) as {
        format?: { duration?: string; format_name?: string };
        streams?: Array<{ codec_type?: string }>;
      };
      const streams = parsed.streams ?? [];
      const hasAudio = streams.some((s) => s.codec_type === "audio");
      if (!hasAudio) {
        throw new ApiError("SOURCE_NO_AUDIO", "This video has no audio to transcribe.");
      }

      const rawDur = Number(parsed.format?.duration ?? durationHintSec ?? 30);
      const durationSeconds = Number.isFinite(rawDur) && rawDur > 0 ? rawDur : 30;
      if (durationSeconds > maxLenMin * 60) {
        throw new ApiError("SOURCE_TOO_LONG", `Video exceeds ${maxLenMin} minute limit.`, {
          max: maxLenMin,
        });
      }

      return {
        durationSeconds,
        hasAudio: true,
        format: parsed.format?.format_name ?? detected,
      };
    } catch (err) {
      if (err instanceof ApiError) throw err;
      if (err instanceof DOMException && err.name === "AbortError") throw err;

      if (aiMock || isEnoent(err)) {
        if (!aiMock && isEnoent(err)) {
          throw new ApiError("INTERNAL", "ffprobe is not installed on this server.");
        }
        const durationSeconds =
          typeof durationHintSec === "number" && durationHintSec > 0 ? durationHintSec : 120;
        if (durationSeconds > maxLenMin * 60) {
          throw new ApiError("SOURCE_TOO_LONG", `Video exceeds ${maxLenMin} minute limit.`, {
            max: maxLenMin,
          });
        }
        return {
          durationSeconds,
          hasAudio: true,
          format: detected,
        };
      }

      throw new ApiError("SOURCE_UNSUPPORTED", "Could not inspect media file.");
    }
  },

  async downloadLink({ url, outAbsPath, maxLenMin, aiMock, signal }) {
    if (!isAllowedSourceUrl(url)) {
      throw new ApiError("LINK_UNREACHABLE", "Could not read that link. Try uploading the file instead.");
    }

    await fs.mkdir(path.dirname(outAbsPath), { recursive: true });

    if (aiMock) {
      if (/ip-blocked|blocked\.test|forbidden/i.test(url)) {
        throw new ApiError(
          "LINK_IP_BLOCKED",
          "This site blocks our server from downloading it. Please upload the file.",
        );
      }
      const stub = buildSilentWavStub(60);
      await fs.writeFile(outAbsPath, stub);
      return { durationSeconds: 60, hasAudio: true, format: "wav" };
    }

    try {
      await execFileAsync(
        "yt-dlp",
        [
          "--no-playlist",
          "--max-filesize",
          "1G",
          "-f",
          "bestaudio/best",
          "-o",
          outAbsPath,
          "--",
          url,
        ],
        { timeout: 600_000, signal },
      );

      return await defaultMediaTools.probe({
        absPath: outAbsPath,
        sourceKind: "AUDIO",
        maxLenMin,
        aiMock,
        signal,
      });
    } catch (err) {
      if (err instanceof ApiError) throw err;
      if (err instanceof DOMException && err.name === "AbortError") throw err;

      const stderr =
        typeof err === "object" && err !== null && "stderr" in err
          ? String((err as { stderr?: string }).stderr ?? "")
          : "";

      if (/429|403|sign in to confirm|bot|blocked|captcha/i.test(stderr)) {
        throw new ApiError(
          "LINK_IP_BLOCKED",
          "This site blocks our server from downloading it. Please upload the file.",
        );
      }

      if (aiMock && isEnoent(err)) {
        if (/ip-blocked|blocked\.test|forbidden/i.test(url)) {
          throw new ApiError(
            "LINK_IP_BLOCKED",
            "This site blocks our server from downloading it. Please upload the file.",
          );
        }
        const stub = buildSilentWavStub(60);
        await fs.writeFile(outAbsPath, stub);
        return { durationSeconds: 60, hasAudio: true, format: "wav" };
      }

      throw new ApiError(
        "LINK_UNREACHABLE",
        "Could not read that link. Try uploading the file instead.",
      );
    }
  },

  async extractAudio({ sourceAbsPath, outAudioAbsPath, sourceKind, aiMock, signal }) {
    await fs.mkdir(path.dirname(outAudioAbsPath), { recursive: true });

    if (aiMock) {
      if (sourceKind === "AUDIO") {
        await fs.copyFile(sourceAbsPath, outAudioAbsPath);
        return;
      }
      await fs.writeFile(outAudioAbsPath, buildSilentWavStub(30));
      return;
    }

    try {
      await execFileAsync(
        "ffmpeg",
        [
          "-y",
          "-i",
          sourceAbsPath,
          "-vn",
          "-ac",
          "1",
          "-ar",
          "16000",
          "-c:a",
          "pcm_s16le",
          outAudioAbsPath,
        ],
        { timeout: 120_000, signal },
      );
      return;
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") throw err;

      if (sourceKind === "AUDIO") {
        await fs.copyFile(sourceAbsPath, outAudioAbsPath);
        return;
      }

      if (aiMock && isEnoent(err)) {
        await fs.writeFile(outAudioAbsPath, buildSilentWavStub(30));
        return;
      }

      if (aiMock) {
        // Synthetic test buffers without moov atom when AI_MOCK=true
        await fs.writeFile(outAudioAbsPath, buildSilentWavStub(30));
        return;
      }

      throw new ApiError("INTERNAL", "Audio extraction failed.");
    }
  },
};
