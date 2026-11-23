import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { ApiError } from "@alice/core/errors";
import { detectMediaFormat, isAllowedSourceUrl } from "@alice/core/upload";

const execFileAsync = promisify(execFile);

export type ProbeResult = {
  durationSeconds: number;
  hasAudio: boolean;
  hasVideo?: boolean;
  format: string;
};

export type ExtractedKeyframe = {
  timestampSec: number;
  mimeType: "image/jpeg";
  dataBase64: string;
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
    includeVideo?: boolean;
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
  extractKeyframes?(opts: {
    sourceAbsPath: string;
    durationSeconds: number;
    maxFrames?: number;
    aiMock: boolean;
    signal?: AbortSignal;
  }): Promise<ExtractedKeyframe[]>;
  syncBeatAudioClips?(opts: {
    beats: Array<{ audio: Buffer; minDurationSec: number; estimatedSec: number }>;
    outWavAbsPath: string;
    aiMock: boolean;
    signal?: AbortSignal;
  }): Promise<{ beatDurationsSec: number[]; totalSeconds: number }>;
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

async function probeMediaDurationSeconds(
  absPath: string,
  fallbackSec: number,
  signal?: AbortSignal,
): Promise<number> {
  try {
    const { stdout } = await execFileAsync(
      "ffprobe",
      ["-v", "quiet", "-print_format", "json", "-show_format", absPath],
      { timeout: 15_000, signal },
    );
    const parsed = JSON.parse(stdout) as { format?: { duration?: string } };
    const dur = Number(parsed.format?.duration);
    return Number.isFinite(dur) && dur > 0 ? dur : fallbackSec;
  } catch {
    return fallbackSec;
  }
}

export const defaultMediaTools: MediaTools = {
  async probe({ absPath, sourceKind, durationHintSec, maxLenMin, aiMock, signal }) {
    const head = Buffer.alloc(64);
    const fh = await fs.open(absPath, "r").catch(() => null);
    if (!fh) {
      throw new ApiError(
        "UPLOAD_INCOMPLETE",
        "Uploaded media file was not found on server — please re-upload.",
      );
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
        hasVideo: sourceKind === "VIDEO",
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
      const hasVideo = streams.some((s) => s.codec_type === "video");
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
        hasVideo,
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
          hasVideo: sourceKind === "VIDEO",
          format: detected,
        };
      }

      throw new ApiError("SOURCE_UNSUPPORTED", "Could not inspect media file.");
    }
  },

  async downloadLink({ url, outAbsPath, maxLenMin, includeVideo, aiMock, signal }) {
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
      return { durationSeconds: 60, hasAudio: true, hasVideo: Boolean(includeVideo), format: "wav" };
    }

    const ytArgs = includeVideo
      ? [
          "--no-playlist",
          "--max-filesize",
          "1G",
          "-f",
          "bv*[height<=1080][ext=mp4]+ba[ext=m4a]/b[height<=1080]/best",
          "--merge-output-format",
          "mp4",
          "-o",
          outAbsPath,
          "--",
          url,
        ]
      : [
          "--no-playlist",
          "--max-filesize",
          "1G",
          "-f",
          "bestaudio/best",
          "-o",
          outAbsPath,
          "--",
          url,
        ];

    try {
      await execFileAsync("yt-dlp", ytArgs, { timeout: 600_000, signal });

      // If yt-dlp appended .mp4 when merging, rename cleanly to outAbsPath if needed
      const existsDirect = await fs.stat(outAbsPath).catch(() => null);
      if (!existsDirect) {
        const withMp4 = `${outAbsPath}.mp4`;
        if (await fs.stat(withMp4).catch(() => null)) {
          await fs.rename(withMp4, outAbsPath);
        }
      }

      return await defaultMediaTools.probe({
        absPath: outAbsPath,
        sourceKind: includeVideo ? "VIDEO" : "AUDIO",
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
        return { durationSeconds: 60, hasAudio: true, hasVideo: Boolean(includeVideo), format: "wav" };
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
      // Compact 16 kHz mono MP3 (32 kbps) keeps 15-min movies ~3.6 MB (well under Groq 25MB & Gemini 15MB inline caps)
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
          "libmp3lame",
          "-b:a",
          "32k",
          "-f",
          "mp3",
          outAudioAbsPath,
        ],
        { timeout: 120_000, signal },
      ).catch(async () => {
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
      });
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
        await fs.writeFile(outAudioAbsPath, buildSilentWavStub(30));
        return;
      }

      throw new ApiError("INTERNAL", "Audio extraction failed.");
    }
  },

  async extractKeyframes({ sourceAbsPath, durationSeconds, maxFrames = 14, aiMock, signal }) {
    if (aiMock || !sourceAbsPath || durationSeconds <= 0) {
      return [];
    }

    const count = Math.max(4, Math.min(maxFrames, Math.floor(durationSeconds / 2) || 4));
    const timestamps: number[] = [];
    for (let i = 0; i < count; i += 1) {
      const ratio = (i + 0.5) / count;
      const ts = Math.max(0.2, Math.min(durationSeconds - 0.2, ratio * durationSeconds));
      timestamps.push(Number(ts.toFixed(2)));
    }

    const frames: ExtractedKeyframe[] = [];
    const batchSize = 4;

    for (let i = 0; i < timestamps.length; i += batchSize) {
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      const batch = timestamps.slice(i, i + batchSize);
      const results = await Promise.all(
        batch.map(async (ts): Promise<ExtractedKeyframe | null> => {
          try {
            const { stdout } = await execFileAsync(
              "ffmpeg",
              [
                "-v",
                "error",
                "-ss",
                String(ts),
                "-i",
                sourceAbsPath,
                "-frames:v",
                "1",
                "-vf",
                "scale=512:-2",
                "-q:v",
                "6",
                "-f",
                "image2pipe",
                "-vcodec",
                "mjpeg",
                "pipe:1",
              ],
              {
                timeout: 15_000,
                maxBuffer: 2 * 1024 * 1024,
                encoding: "buffer",
                signal,
              },
            );
            const buf = Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout);
            if (buf.byteLength < 500) return null;
            return {
              timestampSec: ts,
              mimeType: "image/jpeg",
              dataBase64: buf.toString("base64"),
            };
          } catch (err) {
            if (err instanceof DOMException && err.name === "AbortError") throw err;
            return null;
          }
        }),
      );
      for (const item of results) {
        if (item) frames.push(item);
      }
    }

    return frames;
  },

  async syncBeatAudioClips({ beats, outWavAbsPath, aiMock, signal }) {
    if (beats.length === 0) {
      return { beatDurationsSec: [], totalSeconds: 0 };
    }

    await fs.mkdir(path.dirname(outWavAbsPath), { recursive: true });

    if (aiMock) {
      const durations = beats.map((b) =>
        Number(Math.max(b.minDurationSec, b.estimatedSec + 0.35).toFixed(2)),
      );
      await fs.writeFile(outWavAbsPath, beats[0]!.audio);
      return {
        beatDurationsSec: durations,
        totalSeconds: Number(durations.reduce((a, b) => a + b, 0).toFixed(2)),
      };
    }

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "alice-beats-"));
    try {
      const filePaths: string[] = [];
      const rawDurations: number[] = [];

      for (let i = 0; i < beats.length; i += 1) {
        const p = path.join(tmpDir, `beat_${String(i).padStart(3, "0")}.bin`);
        await fs.writeFile(p, beats[i]!.audio);
        filePaths.push(p);
        const dur = await probeMediaDurationSeconds(p, beats[i]!.estimatedSec, signal);
        rawDurations.push(dur);
      }

      const targetDurations = beats.map((b, i) =>
        Number(Math.max(b.minDurationSec, rawDurations[i]! + 0.35).toFixed(2)),
      );

      const inputs: string[] = ["-y"];
      const filterParts: string[] = [];
      const concatRefs: string[] = [];

      for (let i = 0; i < filePaths.length; i += 1) {
        inputs.push("-i", filePaths[i]!);
        const targetDur = targetDurations[i]!;
        filterParts.push(
          `[${i}:a]aresample=44100,aformat=sample_fmts=s16:channel_layouts=mono,apad=whole_dur=${targetDur.toFixed(3)},atrim=0:${targetDur.toFixed(3)}[a${i}]`,
        );
        concatRefs.push(`[a${i}]`);
      }

      const filterComplex = `${filterParts.join(";")};${concatRefs.join("")}concat=n=${filePaths.length}:v=0:a=1[ao]`;
      await execFileAsync(
        "ffmpeg",
        [
          ...inputs,
          "-filter_complex",
          filterComplex,
          "-map",
          "[ao]",
          "-c:a",
          "pcm_s16le",
          "-ar",
          "44100",
          "-ac",
          "1",
          outWavAbsPath,
        ],
        { timeout: 180_000, signal },
      );

      return {
        beatDurationsSec: targetDurations,
        totalSeconds: Number(targetDurations.reduce((a, b) => a + b, 0).toFixed(2)),
      };
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  },
};
