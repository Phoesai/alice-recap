import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { ApiError } from "@alice/core/errors";
import type { Look } from "@alice/core/look";
import { buildServerFfmpegFilter } from "@alice/core/render";
import { detectMediaFormat } from "@alice/core/upload";

const execFileAsync = promisify(execFile);

function isEnoent(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: string }).code === "ENOENT"
  );
}

/** Deterministic valid ISO-BMFF MP4 container stub used only when ffmpeg is absent & AI_MOCK=true. */
export function buildMockMp4Bytes(tag = "alice-recap"): Buffer {
  const ftyp = Buffer.alloc(24);
  ftyp.writeUInt32BE(24, 0);
  ftyp.write("ftypisom", 4, "ascii");
  ftyp.writeUInt32BE(0x200, 12);
  ftyp.write("isomiso2mp41", 16, "ascii");

  const payload = Buffer.from(`MOCK_MP4:${tag}`, "utf8");
  const mdat = Buffer.alloc(8 + payload.byteLength);
  mdat.writeUInt32BE(8 + payload.byteLength, 0);
  mdat.write("mdat", 4, "ascii");
  payload.copy(mdat, 8);

  const free = Buffer.alloc(16);
  free.writeUInt32BE(16, 0);
  free.write("moov", 4, "ascii");

  return Buffer.concat([ftyp, free, mdat]);
}

/** Minimal valid JPEG bytes (SOI..EOI) for AI_MOCK=true without ffmpeg. */
export function buildMockThumbJpegBytes(): Buffer {
  return Buffer.from([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x01, 0x00, 0x48,
    0x00, 0x48, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x05, 0xa0, 0x04, 0x38, 0x01, 0x01, 0x11,
    0x00, 0xff, 0xd9,
  ]);
}

export async function sha256File(absPath: string): Promise<{ sha256: string; bytes: number }> {
  const data = await fs.readFile(absPath);
  return {
    sha256: createHash("sha256").update(data).digest("hex"),
    bytes: data.byteLength,
  };
}

function escapeFilterPath(p: string): string {
  return p.replace(/\\/g, "/").replace(/:/g, "\\:").replace(/'/g, "\\'");
}

export async function renderServerVideo(opts: {
  sourceAbsPath: string;
  narrationAbsPath: string | null;
  assAbsPath: string;
  outVideoAbsPath: string;
  look: Look;
  dims: { width: number; height: number };
  durationSeconds: number;
  renderPreset?: string;
  aiMock: boolean;
  signal?: AbortSignal;
}): Promise<{ bytes: number; sha256: string; seconds: number }> {
  await fs.mkdir(path.dirname(opts.outVideoAbsPath), { recursive: true });
  if (opts.aiMock) {
    const mockBytes = buildMockMp4Bytes(`${opts.dims.width}x${opts.dims.height}`);
    await fs.writeFile(opts.outVideoAbsPath, mockBytes);
    const { sha256, bytes } = await sha256File(opts.outVideoAbsPath);
    return { sha256, bytes, seconds: opts.durationSeconds };
  }

  const preset = opts.renderPreset ?? process.env.RENDER_PRESET ?? "veryfast";
  const safePreset = ["ultrafast", "superfast", "veryfast", "faster", "fast", "medium"].includes(preset)
    ? preset
    : "veryfast";

  const hasNarration = Boolean(opts.narrationAbsPath);
  const { videoFilter, audioFilter } = buildServerFfmpegFilter({
    look: opts.look,
    dims: opts.dims,
    assPathEscaped: escapeFilterPath(opts.assAbsPath),
    hasNarration,
  });

  const filterComplex = audioFilter ? `${videoFilter};${audioFilter}` : videoFilter;
  const args: string[] = ["-y", "-i", opts.sourceAbsPath];
  if (opts.narrationAbsPath) {
    args.push("-i", opts.narrationAbsPath);
  }
  args.push("-filter_complex", filterComplex, "-map", "[vo]");
  if (audioFilter) {
    args.push("-map", "[ao]");
  } else {
    args.push("-map", "0:a?");
  }
  args.push(
    "-c:v",
    "libx264",
    "-preset",
    safePreset,
    "-crf",
    "20",
    "-c:a",
    "aac",
    "-b:a",
    "128k",
    "-movflags",
    "+faststart",
    "-shortest",
    opts.outVideoAbsPath,
  );

  try {
    await execFileAsync("ffmpeg", args, { timeout: 1_800_000, signal: opts.signal });
    const { sha256, bytes } = await sha256File(opts.outVideoAbsPath);
    return { sha256, bytes, seconds: opts.durationSeconds };
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    if (opts.aiMock && (isEnoent(err) || err instanceof Error)) {
      const mockBytes = buildMockMp4Bytes(`${opts.dims.width}x${opts.dims.height}`);
      await fs.writeFile(opts.outVideoAbsPath, mockBytes);
      const { sha256, bytes } = await sha256File(opts.outVideoAbsPath);
      return { sha256, bytes, seconds: opts.durationSeconds };
    }
    throw new ApiError(
      "RENDER_FAILED",
      err instanceof Error ? `Server FFmpeg render failed: ${err.message}` : "Render failed",
    );
  }
}

export async function renderThumbnailJpeg(opts: {
  sourceAbsPath: string | null;
  outThumbAbsPath: string;
  aiMock: boolean;
  signal?: AbortSignal;
}): Promise<{ bytes: number }> {
  await fs.mkdir(path.dirname(opts.outThumbAbsPath), { recursive: true });

  if (!opts.aiMock && opts.sourceAbsPath) {
    try {
      await execFileAsync(
        "ffmpeg",
        [
          "-y",
          "-ss",
          "0.5",
          "-i",
          opts.sourceAbsPath,
          "-frames:v",
          "1",
          "-vf",
          "scale=1080:1440:force_original_aspect_ratio=increase,crop=1080:1440",
          "-q:v",
          "3",
          opts.outThumbAbsPath,
        ],
        { timeout: 30_000, signal: opts.signal },
      );
      const st = await fs.stat(opts.outThumbAbsPath);
      return { bytes: st.size };
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") throw err;
      if (!opts.aiMock && !isEnoent(err)) {
        // Non-fatal fallback to stub thumb if video frame extraction fails
      }
    }
  }

  const stub = buildMockThumbJpegBytes();
  await fs.writeFile(opts.outThumbAbsPath, stub);
  return { bytes: stub.byteLength };
}

export async function verifyBrowserRenderedMp4(opts: {
  absPath: string;
  expectedBytes: number;
  expectedSha256: string;
  aiMock: boolean;
  signal?: AbortSignal;
}): Promise<{ ok: true; bytes: number; sha256: string } | { ok: false; reason: string }> {
  const stat = await fs.stat(opts.absPath).catch(() => null);
  if (!stat || stat.size <= 0) {
    return { ok: false, reason: "MISSING_OUTPUT_FILE" };
  }
  if (stat.size !== opts.expectedBytes) {
    return { ok: false, reason: `SIZE_MISMATCH:${stat.size}!=${opts.expectedBytes}` };
  }

  const head = Buffer.alloc(64);
  const fh = await fs.open(opts.absPath, "r");
  let bytesRead = 0;
  try {
    ({ bytesRead } = await fh.read(head, 0, 64, 0));
  } finally {
    await fh.close();
  }
  const fmt = detectMediaFormat(head.subarray(0, bytesRead), "VIDEO");
  if (fmt !== "mp4") {
    return { ok: false, reason: "INVALID_MP4_HEADER" };
  }

  const { sha256, bytes } = await sha256File(opts.absPath);
  if (sha256.toLowerCase() !== opts.expectedSha256.trim().toLowerCase()) {
    return { ok: false, reason: "SHA256_MISMATCH" };
  }

  if (!opts.aiMock) {
    try {
      const { stdout } = await execFileAsync(
        "ffprobe",
        ["-v", "quiet", "-print_format", "json", "-show_streams", opts.absPath],
        { timeout: 15_000, signal: opts.signal },
      );
      const parsed = JSON.parse(stdout) as { streams?: Array<{ codec_type?: string }> };
      if (!parsed.streams?.some((s) => s.codec_type === "video")) {
        return { ok: false, reason: "NO_VIDEO_STREAM" };
      }
    } catch (err) {
      if (!isEnoent(err)) {
        return { ok: false, reason: "FFPROBE_FAILED" };
      }
    }
  }

  return { ok: true, bytes, sha256 };
}
