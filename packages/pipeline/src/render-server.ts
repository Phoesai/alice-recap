import { execFile, spawn } from "node:child_process";
import { computeFreezeSyncPlan, type SyncMode } from "@alice/core/look";

export function buildFreezeSyncFilter(opts: {
  clipDuration: number;
  ttsDuration: number;
  syncMode?: SyncMode;
  maxFreezeSec?: number;
}): {
  videoFilter: string | null;
  audioFilter: string | null;
  freezeSec: number;
  atempo: number;
  videoSpeed: number;
} {
  const plan = computeFreezeSyncPlan(opts);
  const videoFilter =
    plan.freezeSec > 0
      ? `tpad=stop_mode=clone:stop_duration=${plan.freezeSec.toFixed(3)}`
      : plan.videoSpeed < 1.0
        ? `setpts=${(1 / plan.videoSpeed).toFixed(3)}*PTS`
        : null;
  const audioFilter =
    plan.atempo > 1.0 ? `atempo=${plan.atempo.toFixed(3)}` : null;
  return {
    videoFilter,
    audioFilter,
    freezeSec: plan.freezeSec,
    atempo: plan.atempo,
    videoSpeed: plan.videoSpeed,
  };
}
import { createHash } from "node:crypto";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { ApiError } from "@alice/core/errors";
import { normalizeBgmPreset, resolveLookSplitSeconds, type Look } from "@alice/core/look";
import type { RecapKeepRange, RecapSplitPart, TranscriptSegment } from "@alice/core/pipeline";
import {
  buildBgmLavfiSpec,
  buildClipExtractFfmpegArgs,
  buildFinalConcatFfmpegArgs,
  buildSegmentSplitFfmpegArgs,
  buildServerFfmpegFilter,
  resolveEffectiveRenderDimensions,
  resolveEncodeCrf,
  segmentsToAss,
  type BgmInputSpec,
} from "@alice/core/render";
import { detectMediaFormat } from "@alice/core/upload";
import { storage } from "./storage";

const execFileAsync = promisify(execFile);

function serverFfmpegEnabled(): boolean {
  return process.env.ENABLE_SERVER_FFMPEG?.trim().toLowerCase() !== "false";
}

function assertServerFfmpegEnabled(): void {
  if (!serverFfmpegEnabled()) {
    throw new ApiError("FORBIDDEN", "Server FFmpeg is disabled by ENABLE_SERVER_FFMPEG=false.");
  }
}

export type ExecFfmpegFn = (
  file: string,
  args: string[],
  opts?: { timeout?: number; signal?: AbortSignal },
) => Promise<{ stdout: string; stderr: string }>;

const defaultExec: ExecFfmpegFn = async (file, args, opts) => {
  if (file === "ffmpeg") assertServerFfmpegEnabled();
  const finalArgs =
    file === "ffmpeg" && !args.includes("-loglevel")
      ? ["-nostdin", "-loglevel", "error", ...args]
      : args;

  return new Promise((resolve, reject) => {
    const child = spawn(file, finalArgs, {
      stdio: ["ignore", "pipe", "pipe"],
    });

    const stdoutChunks: Buffer[] = [];
    let stdoutLen = 0;
    const MAX_STDOUT = 2 * 1024 * 1024;
    let stderrTail = "";
    const MAX_STDERR_TAIL = 8192;
    let settled = false;
    let timedOut = false;

    const finishError = (err: Error) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      opts?.signal?.removeEventListener("abort", onAbort);
      reject(err);
    };

    const onAbort = () => {
      child.kill("SIGKILL");
      finishError(new DOMException("Aborted", "AbortError") as unknown as Error);
    };

    if (opts?.signal?.aborted) {
      onAbort();
      return;
    }
    opts?.signal?.addEventListener("abort", onAbort, { once: true });

    const timer =
      opts?.timeout && opts.timeout > 0
        ? setTimeout(() => {
            timedOut = true;
            child.kill("SIGKILL");
          }, opts.timeout)
        : null;

    child.stdout?.on("data", (chunk: Buffer) => {
      if (stdoutLen < MAX_STDOUT) {
        stdoutChunks.push(chunk);
        stdoutLen += chunk.byteLength;
      }
    });

    child.stderr?.on("data", (chunk: Buffer) => {
      stderrTail += chunk.toString("utf8");
      if (stderrTail.length > MAX_STDERR_TAIL) {
        stderrTail = stderrTail.slice(-MAX_STDERR_TAIL);
      }
    });

    child.on("error", (err) => {
      finishError(err);
    });

    child.on("close", (code, signal) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      opts?.signal?.removeEventListener("abort", onAbort);

      const stdout = Buffer.concat(stdoutChunks).toString("utf8");
      const stderr = stderrTail.trim();
      if (code === 0 && !signal) {
        resolve({ stdout, stderr });
        return;
      }

      const reason = timedOut
        ? `Timed out after ${Math.round((opts?.timeout ?? 0) / 1000)}s`
        : signal
          ? `${file} killed by OS (${signal}${signal === "SIGKILL" ? " — likely out of memory" : ""})`
          : `${file} exited with code ${code}`;
      const detail = stderr ? `${reason}: ${stderr.slice(-400)}` : reason;
      const err = new Error(detail) as Error & { stderr?: string; exitSignal?: string | null };
      err.stderr = stderr;
      err.exitSignal = signal;
      reject(err);
    });
  });
};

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
  const hash = createHash("sha256");
  let bytes = 0;
  for await (const chunk of fsSync.createReadStream(absPath)) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    hash.update(buffer);
    bytes += buffer.byteLength;
  }
  return { sha256: hash.digest("hex"), bytes };
}

function escapeFilterPath(p: string): string {
  return p.replace(/\\/g, "/").replace(/:/g, "\\:").replace(/'/g, "\\'");
}

function resolveBundledFontsDir(): string | null {
  const candidates: string[] = [];
  const envDir = process.env.ALICE_FONTS_DIR?.trim();
  if (envDir) candidates.push(envDir);
  try {
    const here = path.dirname(fileURLToPath(import.meta.url));
    candidates.push(path.resolve(here, "../../core/assets/fonts"));
  } catch {
    // ignore
  }
  candidates.push(
    path.resolve(process.cwd(), "packages/core/assets/fonts"),
    path.resolve(process.cwd(), "../../packages/core/assets/fonts"),
  );
  for (const dir of candidates) {
    if (fsSync.existsSync(dir)) {
      return dir;
    }
  }
  return null;
}

function escapeConcatFilePath(p: string): string {
  return p.replace(/\\/g, "/").replace(/'/g, "'\\''");
}

async function inspectStreams(
  absPath: string,
  execFn: ExecFfmpegFn,
  signal?: AbortSignal,
): Promise<{ hasVideo: boolean; hasAudio: boolean }> {
  try {
    const { stdout } = await execFn(
      "ffprobe",
      ["-v", "quiet", "-threads", "1", "-print_format", "json", "-show_streams", absPath],
      { timeout: 15_000, signal },
    );
    const parsed = JSON.parse(stdout) as { streams?: Array<{ codec_type?: string }> };
    const streams = parsed.streams ?? [];
    return {
      hasVideo: streams.some((s) => s.codec_type === "video"),
      hasAudio: streams.some((s) => s.codec_type === "audio"),
    };
  } catch {
    return { hasVideo: true, hasAudio: true };
  }
}

async function probeDurationSeconds(
  absPath: string,
  fallbackSec: number,
  execFn: ExecFfmpegFn,
  signal?: AbortSignal,
): Promise<number> {
  try {
    const { stdout } = await execFn(
      "ffprobe",
      ["-v", "quiet", "-threads", "1", "-print_format", "json", "-show_format", absPath],
      { timeout: 15_000, signal },
    );
    const parsed = JSON.parse(stdout) as { format?: { duration?: string } };
    const dur = Number.parseFloat(parsed.format?.duration ?? "");
    if (Number.isFinite(dur) && dur > 0) return Number(dur.toFixed(2));
  } catch {
    // ignore ffprobe errors
  }
  return fallbackSec;
}

export async function resolveBgmInputSpec(
  preset: Look["bgm"]["preset"],
  volume: number,
  durationSeconds: number,
): Promise<BgmInputSpec | null> {
  if (preset === "none" || volume <= 0) return null;
  const normalized = normalizeBgmPreset(preset);
  const candidateNames = preset === normalized ? [preset] : [preset, normalized];

  const searchDirs: string[] = [];
  const bgmDir = process.env.BGM_DIR?.trim();
  if (bgmDir) searchDirs.push(bgmDir);
  try {
    const here = path.dirname(fileURLToPath(import.meta.url));
    searchDirs.push(path.resolve(here, "../assets/bgm"));
  } catch {
    // ignore
  }
  searchDirs.push(
    path.resolve(process.cwd(), "packages/pipeline/assets/bgm"),
    path.resolve(process.cwd(), "../../packages/pipeline/assets/bgm"),
  );

  for (const dir of searchDirs) {
    for (const name of candidateNames) {
      if (name === "none") continue;
      for (const ext of [".mp3", ".wav", ".m4a", ".ogg"]) {
        const candidate = path.resolve(dir, `${name}${ext}`);
        const exists = await fs.stat(candidate).catch(() => null);
        if (exists?.isFile() && exists.size > 0) {
          return { type: "file", path: candidate };
        }
      }
    }
  }
  const expr = buildBgmLavfiSpec(preset, durationSeconds);
  return expr ? { type: "lavfi", expr } : null;
}

let renderQueueTail: Promise<unknown> = Promise.resolve();

/**
 * Serializes real server-side FFmpeg encodes so two concurrent AI/PRO jobs do not
 * exhaust 512MB container RAM with parallel x264 processes.
 */
function withServerRenderLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = renderQueueTail.then(fn, fn);
  renderQueueTail = next.catch(() => {});
  return next;
}

export async function cutAndConcatClips(params: {
  clips: readonly RecapKeepRange[];
  sourceAbsPath: string;
  narrationAbsPath: string | null;
  assAbsPath: string;
  fontsDirEscaped?: string | null;
  outVideoAbsPath: string;
  look: Look;
  dims: { width: number; height: number };
  posterBgAbsPath?: string | null;
  collageTopAbsPath?: string | null;
  collageBottomAbsPath?: string | null;
  hasVideo: boolean;
  hasAudio: boolean;
  preset: string;
  bgmInputSpec: BgmInputSpec | null;
  computedClipDuration: number;
  forceLowMem?: boolean;
  applyLowMemArgs?: (rawArgs: string[], forceLowMem: boolean) => string[];
  signal?: AbortSignal;
  execFn?: ExecFfmpegFn;
}): Promise<{ bytes: number; sha256: string; seconds: number; clipCount: number }> {
  const execFn = params.execFn ?? defaultExec;
  const applyArgs = params.applyLowMemArgs ?? ((raw: string[]) => raw);
  const forceLowMem = Boolean(params.forceLowMem);
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "alice-recap-clips-"));

  try {
    const includeSourceAudio = params.hasAudio && params.look.originalAudio !== "mute";
    const clipFiles: string[] = [];

    for (let i = 0; i < params.clips.length; i += 1) {
      if (params.signal?.aborted) throw new DOMException("Aborted", "AbortError");
      const clip = params.clips[i]!;
      const clipPath = path.join(tmpDir, `clip_${String(i).padStart(3, "0")}.mp4`);
      const clipArgs = applyArgs(
        buildClipExtractFfmpegArgs({
          sourceAbsPath: params.sourceAbsPath,
          outClipAbsPath: clipPath,
          startSec: clip.start,
          endSec: clip.end,
          targetSeconds: clip.targetSeconds,
          look: params.look,
          dims: params.dims,
          includeSourceAudio,
          hasSourceVideo: params.hasVideo,
        }),
        forceLowMem,
      );
      await execFn("ffmpeg", clipArgs, { timeout: 300_000, signal: params.signal });
      clipFiles.push(clipPath);
    }

    const concatListPath = path.join(tmpDir, "concat.txt");
    const concatContent = clipFiles.map((f) => `file '${escapeConcatFilePath(f)}'`).join("\n");
    await fs.writeFile(concatListPath, concatContent, "utf8");

    const finalArgs = applyArgs(
      buildFinalConcatFfmpegArgs({
        concatListAbsPath: concatListPath,
        narrationAbsPath: params.narrationAbsPath,
        assPathEscaped: escapeFilterPath(params.assAbsPath),
        fontsDirEscaped: params.fontsDirEscaped ?? null,
        outVideoAbsPath: params.outVideoAbsPath,
        look: params.look,
        dims: params.dims,
        posterBgAbsPath: params.posterBgAbsPath ?? null,
        collageTopAbsPath: params.collageTopAbsPath ?? null,
        collageBottomAbsPath: params.collageBottomAbsPath ?? null,
        hasConcatAudio: includeSourceAudio,
        preset: params.preset,
        skipSpeedScale: true,
        bgmInputSpec: params.bgmInputSpec,
        enableKeyframeSplit: true,
        splitSegmentSeconds: resolveLookSplitSeconds(params.look),
        targetDurationSec: params.computedClipDuration,
      }),
      forceLowMem,
    );

    await execFn("ffmpeg", finalArgs, { timeout: 1_800_000, signal: params.signal });
    const { sha256, bytes } = await sha256File(params.outVideoAbsPath);
    return {
      sha256,
      bytes,
      seconds: params.computedClipDuration,
      clipCount: params.clips.length,
    };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function renderServerVideo(opts: {
  sourceAbsPath: string;
  narrationAbsPath: string | null;
  assAbsPath: string;
  userId: string;
  assSegments?: readonly TranscriptSegment[];
  lang?: string;
  outVideoAbsPath: string;
  look: Look;
  dims: { width: number; height: number };
  durationSeconds: number;
  sourceVideoSeconds?: number;
  narrationSeconds?: number;
  recapClips?: RecapKeepRange[] | null;
  posterBgAbsPath?: string | null;
  collageTopAbsPath?: string | null;
  collageBottomAbsPath?: string | null;
  sourceDuckVolume?: string;
  renderPreset?: string;
  aiMock: boolean;
  signal?: AbortSignal;
  execFn?: ExecFfmpegFn;
}): Promise<{
  bytes: number;
  sha256: string;
  seconds: number;
  clipCount?: number;
  clipCutFallback?: boolean;
}> {
  await fs.mkdir(path.dirname(opts.outVideoAbsPath), { recursive: true });
  const execFn = opts.execFn ?? defaultExec;
  const clips = opts.recapClips && opts.recapClips.length > 0 ? opts.recapClips : null;
  const validPosterPath =
    opts.look.layout === "fb_poster_bg" &&
    (opts.look.fbPoster.bgMode === "poster_image" || opts.look.fbPoster.bgMode === "ai_cover") &&
    opts.posterBgAbsPath &&
    (await fs.stat(opts.posterBgAbsPath).catch(() => null))?.isFile()
      ? opts.posterBgAbsPath
      : null;
  const validCollageTopPath = opts.look.layout === "collage_3stack" && opts.look.fbPoster.topFill === "upload" && opts.collageTopAbsPath && (await fs.stat(opts.collageTopAbsPath).catch(() => null))?.isFile() ? opts.collageTopAbsPath : null;
  const validCollageBottomPath = opts.look.layout === "collage_3stack" && opts.look.fbPoster.bottomFill === "upload" && opts.collageBottomAbsPath && (await fs.stat(opts.collageBottomAbsPath).catch(() => null))?.isFile() ? opts.collageBottomAbsPath : null;
  const computedClipDuration = clips
    ? Number(
        clips
          .reduce(
            (sum, c) =>
              sum +
              Math.max(
                0.5,
                c.targetSeconds && c.targetSeconds > 0 ? c.targetSeconds : c.end - c.start,
              ),
            0,
          )
          .toFixed(2),
      )
    : opts.durationSeconds;

  if (opts.aiMock) {
    const mockTag = clips
      ? `${opts.dims.width}x${opts.dims.height}:clips=${clips.length}`
      : `${opts.dims.width}x${opts.dims.height}`;
    const mockBytes = buildMockMp4Bytes(mockTag);
    await fs.writeFile(opts.outVideoAbsPath, mockBytes);
    const { sha256, bytes } = await sha256File(opts.outVideoAbsPath);
    return {
      sha256,
      bytes,
      seconds: computedClipDuration,
      ...(clips ? { clipCount: clips.length } : {}),
    };
  }

  return withServerRenderLock(async () => {
    if (opts.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const isLowMem = Boolean(process.env.RENDER) || os.totalmem() <= 1.5 * 1024 * 1024 * 1024;
    const preset =
      opts.renderPreset ?? process.env.RENDER_PRESET ?? (isLowMem ? "ultrafast" : "veryfast");
    const safePreset = ["ultrafast", "superfast", "veryfast", "faster", "fast", "medium"].includes(
      preset,
    )
      ? preset
      : "ultrafast";
    let uploadedFontDir: string | null = null;
    const fontRef = opts.look.customFontAssetPath;
    const fontMatch = fontRef ? /^fonts\/([A-Za-z0-9_-]+)\/([A-Za-z0-9_-]+\.(?:ttf|otf))$/i.exec(fontRef) : null;
    if (fontMatch && fontMatch[1] === opts.userId) {
      try {
        const fontBytes = await storage.readFile(fontRef!);
        if (fontBytes.length > 0 && fontBytes.length <= 8 * 1024 * 1024) {
          uploadedFontDir = await fs.mkdtemp(path.join(os.tmpdir(), "alice-custom-font-"));
          await fs.writeFile(path.join(uploadedFontDir, fontMatch[2]!), fontBytes);
        }
      } catch {
        uploadedFontDir = null;
      }
    }

    const hasNarration = Boolean(opts.narrationAbsPath);
    const { hasVideo, hasAudio } = await inspectStreams(opts.sourceAbsPath, execFn, opts.signal);
    const bgmInputSpec = await resolveBgmInputSpec(
      opts.look.bgm.preset,
      opts.look.bgm.volume,
      computedClipDuration,
    );

    const applyLowMemArgs = (rawArgs: string[], _forceLowMem: boolean): string[] => {
      if (rawArgs.length < 2) return rawArgs;
      const out = [...rawArgs];
      const outFile = out.pop()!;
      const tIdx = out.indexOf("-threads");
      if (tIdx >= 0 && tIdx + 1 < out.length) out[tIdx + 1] = "1";
      const filterThreadsIdx = out.indexOf("-filter_complex_threads");
      if (filterThreadsIdx >= 0 && filterThreadsIdx + 1 < out.length) {
        out[filterThreadsIdx + 1] = "1";
      } else {
        out.push("-filter_complex_threads", "1");
      }
      const pIdx = out.indexOf("-preset");
      if (pIdx >= 0 && pIdx + 1 < out.length) out[pIdx + 1] = "ultrafast";
      if (!out.includes("-x264-params")) {
        out.push("-x264-params", "rc-lookahead=8:sync-lookahead=0:threads=1");
      }
      const crfIdx = out.indexOf("-crf");
      if (crfIdx >= 0 && crfIdx + 1 < out.length) out[crfIdx + 1] = "26";
      const maxQueueIdx = out.indexOf("-max_muxing_queue_size");
      if (maxQueueIdx >= 0 && maxQueueIdx + 1 < out.length) {
        out[maxQueueIdx + 1] = "512";
      } else {
        out.push("-max_muxing_queue_size", "512");
      }
      out.push(outFile);
      return out;
    };

    const runPass = async (pass: {
      look: Look;
      dims: { width: number; height: number };
      assAbsPath: string;
      preset: string;
      forceLowMem: boolean;
    }): Promise<{
      bytes: number;
      sha256: string;
      seconds: number;
      clipCount?: number;
      clipCutFallback?: boolean;
    }> => {
      await fs.rm(opts.outVideoAbsPath, { force: true }).catch(() => {});

      const fontsDir = uploadedFontDir ?? resolveBundledFontsDir();
      const fontsDirEscaped = fontsDir ? escapeFilterPath(fontsDir) : null;
      let clipCutFallback = false;

      // Path A: True Recap Clip Cutting + Concatenation (PRO mode)
      if (clips) {
        try {
          return await cutAndConcatClips({
            clips,
            sourceAbsPath: opts.sourceAbsPath,
            narrationAbsPath: opts.narrationAbsPath,
            assAbsPath: pass.assAbsPath,
            fontsDirEscaped,
            outVideoAbsPath: opts.outVideoAbsPath,
            look: pass.look,
            dims: pass.dims,
            posterBgAbsPath: validPosterPath,
            collageTopAbsPath: validCollageTopPath,
            collageBottomAbsPath: validCollageBottomPath,
            hasVideo,
            hasAudio,
            preset: pass.preset,
            bgmInputSpec,
            computedClipDuration,
            forceLowMem: pass.forceLowMem,
            applyLowMemArgs,
            signal: opts.signal,
            execFn,
          });
        } catch (clipErr) {
          if (clipErr instanceof DOMException && clipErr.name === "AbortError") throw clipErr;
          if (isEnoent(clipErr)) throw clipErr;
          // Fall back to full timeline ONLY if clip extraction/concatenation fails
          clipCutFallback = true;
          await fs.rm(opts.outVideoAbsPath, { force: true }).catch(() => {});
        }
      }

      // Path B: Single-pass full-video render (AI / SUBTITLE / DUBBING / MANUAL, or PRO clip fallback)
      let nextSingleIdx = 1;
      if (opts.narrationAbsPath) nextSingleIdx += 1;
      const bgmInputIndex = bgmInputSpec ? nextSingleIdx++ : null;
      const posterInputIndex = validPosterPath ? nextSingleIdx++ : null;
      const collageTopInputIndex = validCollageTopPath ? nextSingleIdx++ : null;
      const collageBottomInputIndex = validCollageBottomPath ? nextSingleIdx++ : null;

      let extendSlowFactor: number | undefined;
      let extendPadSec: number | undefined;
      if (
        hasVideo &&
        hasNarration &&
        pass.look.durationFitMode === "extend_video" &&
        opts.sourceVideoSeconds &&
        opts.narrationSeconds
      ) {
        const basePlayDur = opts.sourceVideoSeconds / Math.max(0.5, pass.look.speed);
        if (opts.narrationSeconds > basePlayDur + 0.1) {
          extendSlowFactor = Math.min(1.25, opts.narrationSeconds / basePlayDur);
          const slowedDur = basePlayDur * extendSlowFactor;
          const remaining = opts.narrationSeconds - slowedDur;
          if (remaining > 0.05) {
            extendPadSec = remaining;
          }
        }
      }

      const { videoFilter, audioFilter } = buildServerFfmpegFilter({
        look: pass.look,
        dims: pass.dims,
        assPathEscaped: escapeFilterPath(pass.assAbsPath),
        fontsDirEscaped,
        hasNarration,
        hasSourceAudio: hasVideo && hasAudio,
        bgmInputIndex,
        posterInputIndex,
        collageTopInputIndex,
        collageBottomInputIndex,
        extendSlowFactor,
        extendPadSec,
        sourceDuckVolume: opts.sourceDuckVolume,
      });

      const args: string[] = ["-y"];
      if (hasVideo) {
        args.push("-i", opts.sourceAbsPath);
      } else {
        args.push(
          "-f",
          "lavfi",
          "-i",
          `color=c=#0b0f19:s=${pass.dims.width}x${pass.dims.height}:r=30:d=${Math.max(2, opts.durationSeconds).toFixed(2)}`,
        );
      }
      if (opts.narrationAbsPath) {
        args.push("-i", opts.narrationAbsPath);
      }
      if (bgmInputSpec) {
        if (bgmInputSpec.type === "file") {
          args.push("-stream_loop", "-1", "-i", bgmInputSpec.path);
        } else {
          args.push("-f", "lavfi", "-i", bgmInputSpec.expr);
        }
      }
      if (validPosterPath) {
        args.push("-loop", "1", "-i", validPosterPath);
      }
      if (validCollageTopPath) args.push("-loop", "1", "-i", validCollageTopPath);
      if (validCollageBottomPath) args.push("-loop", "1", "-i", validCollageBottomPath);
      const audioFallbackIdx = !hasVideo && !hasNarration && hasAudio ? nextSingleIdx++ : null;
      if (audioFallbackIdx !== null) {
        args.push("-i", opts.sourceAbsPath);
      }

      const audioOnlyAssExpr = fontsDirEscaped
        ? `ass='${escapeFilterPath(pass.assAbsPath)}':fontsdir='${fontsDirEscaped}'`
        : `ass='${escapeFilterPath(pass.assAbsPath)}'`;
      const resolvedVideoFilter = hasVideo
        ? videoFilter
        : `[0:v]${audioOnlyAssExpr},fps=30[vo]`;
      const resolvedAudioFilter =
        !hasVideo && hasNarration && !bgmInputSpec ? `[1:a]aresample=44100[ao]` : audioFilter;
      const filterComplex = resolvedAudioFilter
        ? `${resolvedVideoFilter};${resolvedAudioFilter}`
        : resolvedVideoFilter;

      args.push("-filter_complex", filterComplex, "-map", "[vo]");
      if (resolvedAudioFilter) {
        args.push("-map", "[ao]");
      } else if (hasVideo && hasAudio) {
        args.push("-map", "0:a?");
      } else if (audioFallbackIdx !== null) {
        args.push("-map", `${audioFallbackIdx}:a?`);
      } else {
        args.push("-an");
      }
      const splitSec = resolveLookSplitSeconds(pass.look);
      args.push(
        "-threads",
        isLowMem || pass.forceLowMem ? "1" : "2",
        "-c:v",
        "libx264",
        "-preset",
        pass.preset,
        "-crf",
        resolveEncodeCrf(pass.look.quality, isLowMem || pass.forceLowMem),
        ...(splitSec > 0 ? ["-force_key_frames", `expr:gte(t,n_forced*${splitSec})`] : []),
        "-c:a",
        "aac",
        "-b:a",
        "128k",
        "-movflags",
        "+faststart",
        ...(extendSlowFactor || extendPadSec
          ? ["-t", Math.max(opts.durationSeconds, opts.narrationSeconds ?? 0).toFixed(2)]
          : ["-shortest"]),
        opts.outVideoAbsPath,
      );

      await execFn("ffmpeg", applyLowMemArgs(args, pass.forceLowMem), {
        timeout: 1_800_000,
        signal: opts.signal,
      });
      const { sha256, bytes } = await sha256File(opts.outVideoAbsPath);
      const renderedSec =
        extendSlowFactor || extendPadSec
          ? Math.max(opts.durationSeconds, opts.narrationSeconds ?? 0)
          : opts.durationSeconds;
      return {
        sha256,
        bytes,
        seconds: renderedSec,
        ...(clipCutFallback ? { clipCutFallback: true } : {}),
      };
    };

    try {
      return await runPass({
        look: opts.look,
        dims: opts.dims,
        assAbsPath: opts.assAbsPath,
        preset: safePreset,
        forceLowMem: false,
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") throw err;
      if (isEnoent(err)) {
        throw new ApiError("RENDER_FAILED", "FFmpeg is not installed on this server.");
      }

      const canRescueTo720p = Math.max(opts.dims.width, opts.dims.height) > 1280;
      if (canRescueTo720p) {
        const rescueLook: Look = { ...opts.look, quality: "720p" };
        const rescueDims = resolveEffectiveRenderDimensions(rescueLook);
        let tempAssPath: string | null = null;
        try {
          let rescueAssPath = opts.assAbsPath;
          if (opts.assSegments && opts.assSegments.length > 0) {
            tempAssPath = path.join(os.tmpdir(), `alice-rescue-720p-${Date.now()}.ass`);
            const rescueAss = segmentsToAss(
              opts.assSegments,
              rescueLook,
              opts.lang ?? "my",
              rescueDims,
              computedClipDuration,
            );
            await fs.writeFile(tempAssPath, rescueAss, "utf8");
            rescueAssPath = tempAssPath;
          }
          return await runPass({
            look: rescueLook,
            dims: rescueDims,
            assAbsPath: rescueAssPath,
            preset: "ultrafast",
            forceLowMem: true,
          });
        } catch (rescueErr) {
          if (rescueErr instanceof DOMException && rescueErr.name === "AbortError") throw rescueErr;
          throw new ApiError(
            "RENDER_FAILED",
            rescueErr instanceof Error
              ? `Server FFmpeg render failed (including 720p fallback): ${rescueErr.message}`
              : "Render failed",
          );
        } finally {
          if (tempAssPath) {
            await fs.rm(tempAssPath, { force: true }).catch(() => {});
          }
        }
      }

      throw new ApiError(
        "RENDER_FAILED",
        err instanceof Error ? `Server FFmpeg render failed: ${err.message}` : "Render failed",
      );
    } finally {
      if (uploadedFontDir) await fs.rm(uploadedFontDir, { recursive: true, force: true }).catch(() => {});
    }
  });
}

export async function renderThumbnailJpeg(opts: {
  sourceAbsPath: string | null;
  outThumbAbsPath: string;
  seekSeconds?: number;
  coverBgAbsPath?: string | null;
  aiMock: boolean;
  signal?: AbortSignal;
}): Promise<{ bytes: number }> {
  await fs.mkdir(path.dirname(opts.outThumbAbsPath), { recursive: true });
  const seekAt =
    typeof opts.seekSeconds === "number" && Number.isFinite(opts.seekSeconds) && opts.seekSeconds >= 0
      ? opts.seekSeconds.toFixed(2)
      : "0.5";

  if (opts.coverBgAbsPath) {
    const coverStat = await fs.stat(opts.coverBgAbsPath).catch(() => null);
    if (coverStat?.isFile() && coverStat.size > 0) {
      if (!opts.aiMock && serverFfmpegEnabled()) {
        try {
          await execFileAsync(
            "ffmpeg",
            [
              "-y",
              "-i",
              opts.coverBgAbsPath,
              "-frames:v",
              "1",
              "-vf",
              "scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920",
              "-q:v",
              "2",
              opts.outThumbAbsPath,
            ],
            { timeout: 30_000, signal: opts.signal },
          );
          const st = await fs.stat(opts.outThumbAbsPath);
          if (st.size > 0) return { bytes: st.size };
        } catch (err) {
          if (err instanceof DOMException && err.name === "AbortError") throw err;
        }
      }
      await fs.copyFile(opts.coverBgAbsPath, opts.outThumbAbsPath);
      return { bytes: coverStat.size };
    }
  }

  if (!opts.aiMock && serverFfmpegEnabled() && opts.sourceAbsPath) {
    try {
      await execFileAsync(
        "ffmpeg",
        [
          "-y",
          "-ss",
          seekAt,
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
        ["-v", "quiet", "-threads", "1", "-print_format", "json", "-show_streams", opts.absPath],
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

/**
 * Splits a finished recap MP4 into optional multi-minute parts (`part_001.mp4`, `part_002.mp4`, ...)
 * via `ffmpeg -f segment -segment_time <N> -c copy` whenever `segmentSeconds > 0` and
 * duration exceeds `segmentSeconds`. Defaults to disabled (`0` -> `[]`).
 */
export async function splitVideoIntoParts(opts: {
  inputAbsPath: string;
  outDirAbsPath: string;
  relDir: string;
  durationSeconds: number;
  segmentSeconds?: number;
  aiMock: boolean;
  signal?: AbortSignal;
  execFn?: ExecFfmpegFn;
}): Promise<RecapSplitPart[]> {
  const rawSeg = opts.segmentSeconds ?? 0;
  const execFn = opts.execFn ?? defaultExec;

  // Remove stale split parts from any previous render
  await fs.rm(opts.outDirAbsPath, { recursive: true, force: true }).catch(() => {});

  if (!Number.isFinite(rawSeg) || rawSeg <= 0) {
    return [];
  }

  const segSec = Math.max(10, Math.round(rawSeg));
  if (!Number.isFinite(opts.durationSeconds) || opts.durationSeconds <= segSec) {
    return [];
  }

  await fs.mkdir(opts.outDirAbsPath, { recursive: true });

  if (opts.aiMock) {
    const count = Math.max(2, Math.ceil(opts.durationSeconds / segSec));
    const parts: RecapSplitPart[] = [];
    for (let i = 1; i <= count; i += 1) {
      const filename = `part_${String(i).padStart(3, "0")}.mp4`;
      const absPart = path.join(opts.outDirAbsPath, filename);
      const mockBytes = buildMockMp4Bytes(`part-${i}`);
      await fs.writeFile(absPart, mockBytes);
      const remaining = opts.durationSeconds - (i - 1) * segSec;
      const partDur = Number(Math.max(0.5, Math.min(segSec, remaining)).toFixed(2));
      parts.push({
        index: i,
        path: `${opts.relDir}/${filename}`,
        bytes: mockBytes.byteLength,
        seconds: partDur,
      });
    }
    return parts;
  }

  const pattern = path.join(opts.outDirAbsPath, "part_%03d.mp4");
  const args = buildSegmentSplitFfmpegArgs({
    inputAbsPath: opts.inputAbsPath,
    outputPatternAbsPath: pattern,
    segmentSeconds: segSec,
  });

  try {
    await execFn("ffmpeg", args, { timeout: 600_000, signal: opts.signal });
    const entries = (await fs.readdir(opts.outDirAbsPath))
      .filter((f) => /^part_\d+\.mp4$/i.test(f))
      .sort();

    const parts: RecapSplitPart[] = [];
    for (let idx = 0; idx < entries.length; idx += 1) {
      const filename = entries[idx]!;
      const absPart = path.join(opts.outDirAbsPath, filename);
      const st = await fs.stat(absPart).catch(() => null);
      if (!st || st.size <= 0) continue;
      const fallbackDur = Math.max(
        1,
        Math.min(segSec, opts.durationSeconds - idx * segSec),
      );
      const seconds = await probeDurationSeconds(absPart, fallbackDur, execFn, opts.signal);
      parts.push({
        index: idx + 1,
        path: `${opts.relDir}/${filename}`,
        bytes: st.size,
        seconds,
      });
    }
    return parts;
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    // Non-fatal fallback: never fail the main completed render if optional segment split hits a snag
    return [];
  }
}
