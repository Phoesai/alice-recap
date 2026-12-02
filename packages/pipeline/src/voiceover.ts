import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { ApiError } from "@alice/core/errors";
import { buildNarrationMasteringFilter } from "@alice/core/render";

const execFileAsync = promisify(execFile);

type ParsedWav = { format: Buffer; data: Buffer };

function parsePcmWav(buffer: Buffer): ParsedWav | null {
  if (buffer.length < 44 || buffer.subarray(0, 4).toString("ascii") !== "RIFF" || buffer.subarray(8, 12).toString("ascii") !== "WAVE") {
    return null;
  }

  let offset = 12;
  let format: Buffer | null = null;
  let data: Buffer | null = null;
  while (offset + 8 <= buffer.length) {
    const chunkId = buffer.subarray(offset, offset + 4).toString("ascii");
    const chunkSize = buffer.readUInt32LE(offset + 4);
    const chunkStart = offset + 8;
    const chunkEnd = chunkStart + chunkSize;
    if (chunkEnd > buffer.length) return null;
    if (chunkId === "fmt ") format = buffer.subarray(chunkStart, chunkEnd);
    if (chunkId === "data") data = buffer.subarray(chunkStart, chunkEnd);
    offset = chunkEnd + (chunkSize % 2);
  }

  if (!format || format.length < 16 || !data) return null;
  // The fast path is intentionally restricted to uncompressed PCM with matching headers.
  if (format.readUInt16LE(0) !== 1) return null;
  return { format, data };
}

export function concatenatePcmWavChunks(chunks: readonly Buffer[]): Buffer | null {
  if (chunks.length === 0) return null;
  const parsed = chunks.map(parsePcmWav);
  if (parsed.some((item) => item === null)) return null;
  const valid = parsed as ParsedWav[];
  const referenceFormat = valid[0]!.format;
  if (valid.some((item) => !item.format.equals(referenceFormat))) return null;

  const dataLength = valid.reduce((total, item) => total + item.data.length, 0);
  const headerLength = 28 + referenceFormat.length;
  const output = Buffer.alloc(headerLength + dataLength);
  output.write("RIFF", 0, "ascii");
  output.writeUInt32LE(output.length - 8, 4);
  output.write("WAVE", 8, "ascii");
  output.write("fmt ", 12, "ascii");
  output.writeUInt32LE(referenceFormat.length, 16);
  referenceFormat.copy(output, 20);
  const dataHeaderOffset = 20 + referenceFormat.length;
  output.write("data", dataHeaderOffset, "ascii");
  output.writeUInt32LE(dataLength, dataHeaderOffset + 4);
  let writeOffset = dataHeaderOffset + 8;
  for (const item of valid) {
    item.data.copy(output, writeOffset);
    writeOffset += item.data.length;
  }
  return output;
}

function ffconcatPath(absPath: string): string {
  return absPath.replace(/'/g, "'\\''");
}

export type MasteredVoiceover = {
  audio: Buffer;
  contentType: "audio/mpeg" | "audio/wav";
  extension: "mp3" | "wav";
};

/** Joins speech chunks and applies the shared compressor/limiter chain for real output. */
export async function concatenateAndMasterVoiceover(opts: {
  chunks: readonly Buffer[];
  aiMock?: boolean;
  signal?: AbortSignal;
}): Promise<MasteredVoiceover> {
  if (opts.chunks.length === 0) {
    throw new ApiError("TTS_FAILED", "No voiceover audio chunks were produced.");
  }

  const isAllWav = opts.chunks.every((chunk) => parsePcmWav(chunk) !== null);
  if (opts.aiMock && isAllWav) {
    const audio = concatenatePcmWavChunks(opts.chunks);
    if (audio) return { audio, contentType: "audio/wav", extension: "wav" };
  }

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "alice-voiceover-"));
  try {
    const chunkPaths: string[] = [];
    for (let index = 0; index < opts.chunks.length; index += 1) {
      const chunk = opts.chunks[index]!;
      const ext = chunk.subarray(0, 4).toString("ascii") === "RIFF" ? "wav" : "mp3";
      const outPath = path.join(tmpDir, `chunk-${String(index).padStart(4, "0")}.${ext}`);
      await fs.writeFile(outPath, chunk);
      chunkPaths.push(outPath);
    }
    const concatListPath = path.join(tmpDir, "concat.txt");
    await fs.writeFile(
      concatListPath,
      `${chunkPaths.map((file) => `file '${ffconcatPath(file)}'`).join("\n")}\n`,
      "utf8",
    );
    const outPath = path.join(tmpDir, "voiceover.mp3");
    await execFileAsync(
      "ffmpeg",
      [
        "-y",
        "-v",
        "error",
        "-f",
        "concat",
        "-safe",
        "0",
        "-i",
        concatListPath,
        "-af",
        buildNarrationMasteringFilter(),
        "-c:a",
        "libmp3lame",
        "-b:a",
        "128k",
        "-ar",
        "44100",
        "-ac",
        "1",
        outPath,
      ],
      { timeout: 300_000, signal: opts.signal, maxBuffer: 2 * 1024 * 1024 },
    );
    const audio = await fs.readFile(outPath);
    if (audio.byteLength === 0) throw new Error("FFmpeg wrote an empty voiceover.");
    return { audio, contentType: "audio/mpeg", extension: "mp3" };
  } catch (err) {
    if (opts.signal?.aborted || (err instanceof DOMException && err.name === "AbortError")) {
      throw new DOMException("Aborted", "AbortError");
    }
    // AI_MOCK uses deterministic PCM WAV chunks, so local previews work without FFmpeg.
    if (opts.aiMock && isAllWav) {
      const audio = concatenatePcmWavChunks(opts.chunks);
      if (audio) return { audio, contentType: "audio/wav", extension: "wav" };
    }
    throw new ApiError(
      "TTS_FAILED",
      "Audio mastering failed. Confirm FFmpeg is installed and try again.",
    );
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}
