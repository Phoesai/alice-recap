import path from "node:path";
import { promisify } from "node:util";
import { ApiError } from "@alice/core/errors";
import { buildNarrationMasteringFilter } from "@alice/core/render";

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
  // The fast path is intentionally restricted to uncompressed 16-bit PCM with matching headers.
  if (format.readUInt16LE(0) !== 1 || format.readUInt16LE(14) !== 16) return null;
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

function stripMp3Tags(chunk: Buffer): Buffer | null {
  let start = 0;
  let end = chunk.length;
  if (chunk.length >= 10 && chunk.subarray(0, 3).toString("ascii") === "ID3") {
    const size =
      ((chunk[6]! & 0x7f) << 21) |
      ((chunk[7]! & 0x7f) << 14) |
      ((chunk[8]! & 0x7f) << 7) |
      (chunk[9]! & 0x7f);
    start = 10 + size + ((chunk[5]! & 0x10) !== 0 ? 10 : 0);
  }
  if (end >= 128 && chunk.subarray(end - 128, end - 125).toString("ascii") === "TAG") {
    end -= 128;
  }
  if (start >= end) return null;
  const audio = chunk.subarray(start, end);
  // Reject non-MP3 payloads rather than silently creating a corrupt output file.
  let hasFrameSync = false;
  for (let i = 0; i + 1 < Math.min(audio.length, 4096); i += 1) {
    if (audio[i] === 0xff && (audio[i + 1]! & 0xe0) === 0xe0) {
      hasFrameSync = true;
      break;
    }
  }
  return hasFrameSync ? audio : null;
}

export function concatenateMp3Frames(chunks: readonly Buffer[]): Buffer | null {
  if (chunks.length === 0) return null;
  const frames = chunks.map(stripMp3Tags);
  if (frames.some((frame) => frame === null)) return null;
  return Buffer.concat(frames as Buffer[]);
}

function isCloudflareWorkerRuntime(): boolean {
  return (
    typeof (globalThis as typeof globalThis & { WebSocketPair?: unknown }).WebSocketPair !== "undefined" ||
    (typeof navigator !== "undefined" && navigator.userAgent === "Cloudflare-Workers") ||
    process.env.CF_PAGES === "1" ||
    process.env.CLOUDFLARE === "1"
  );
}

function isEnoent(err: unknown): boolean {
  return typeof err === "object" && err !== null && "code" in err && (err as { code?: string }).code === "ENOENT";
}

async function hasFfmpegBinary(): Promise<boolean> {
  if (process.env.ENABLE_SERVER_FFMPEG?.trim().toLowerCase() === "false") return false;
  if (isCloudflareWorkerRuntime()) return false;
  try {
    const { execFile } = await import("node:child_process");
    await promisify(execFile)("ffmpeg", ["-version"], { timeout: 5_000 });
    return true;
  } catch (err) {
    return !isEnoent(err);
  }
}

function concatenateNativeAudio(chunks: readonly Buffer[]): MasteredVoiceover | null {
  const wav = concatenatePcmWavChunks(chunks);
  if (wav) return { audio: wav, contentType: "audio/wav", extension: "wav" };
  const mp3 = concatenateMp3Frames(chunks);
  if (mp3) return { audio: mp3, contentType: "audio/mpeg", extension: "mp3" };
  return null;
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

  const nativeFallback = concatenateNativeAudio(opts.chunks);
  if (opts.aiMock && nativeFallback) return nativeFallback;

  if (!(await hasFfmpegBinary())) {
    if (nativeFallback) return nativeFallback;
    throw new ApiError(
      "TTS_FAILED",
      "FFmpeg is unavailable and these audio chunks cannot be concatenated without conversion.",
    );
  }

  const [{ default: fs }, os] = await Promise.all([
    import("node:fs/promises"),
    import("node:os"),
  ]);
  const { execFile } = await import("node:child_process");
  const execFileAsync = promisify(execFile);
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
        "-y", "-v", "error", "-f", "concat", "-safe", "0", "-i", concatListPath,
        "-af", buildNarrationMasteringFilter(), "-c:a", "libmp3lame", "-b:a", "128k",
        "-ar", "44100", "-ac", "1", outPath,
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
    if (nativeFallback && isEnoent(err)) return nativeFallback;
    throw new ApiError(
      "TTS_FAILED",
      "Audio mastering failed. Confirm FFmpeg is installed and try again.",
    );
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}
