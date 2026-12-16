import { ApiError } from "@alice/core/errors";
import type { Look } from "@alice/core/look";
import {
  buildBrowserFfmpegWasmArgs,
  resolveRecapTimelinePlan,
  segmentsToAss,
} from "@alice/core/render";
import type { SubtitleCue } from "@alice/core/subtitle-split";
import type { BrowserRenderInput, BrowserRenderResult } from "./types";

export type AliceFfmpegWasmBridge = {
  render?: (input: BrowserRenderInput) => Promise<BrowserRenderResult>;
  extractAudio?: (file: File, signal?: AbortSignal) => Promise<Blob | null>;
  exec?: (
    args: string[],
    files: Record<string, Uint8Array>,
    onMessage?: (message: string) => void,
  ) => Promise<{ output?: Uint8Array; files?: Record<string, Uint8Array> }>;
};

declare global {
  interface Window {
    __ALICE_FFMPEG_WASM__?: AliceFfmpegWasmBridge;
    createFFmpegCore?: (opts?: Record<string, unknown>) => Promise<{
      FS: {
        writeFile: (path: string, data: Uint8Array) => void;
        readFile: (path: string) => Uint8Array;
        unlink: (path: string) => void;
      };
      callMain?: (args: string[]) => number;
      exec?: (...args: string[]) => Promise<number> | number;
    }>;
    exports?: { createFFmpegCore?: Window["createFFmpegCore"] };
    module?: { exports?: Window["createFFmpegCore"] | { createFFmpegCore?: Window["createFFmpegCore"] } };
  }
}

type FfmpegCoreAssetUrls = { js: string; wasm: string };

const VENDOR_CORE_DIR = "/vendor/ffmpeg";
const VENDOR_CORE_JS = `${VENDOR_CORE_DIR}/ffmpeg-core.js`;
const VENDOR_CORE_WASM = `${VENDOR_CORE_DIR}/ffmpeg-core.wasm`;
const CDN_CORE_JS = "https://unpkg.com/@ffmpeg/core@0.12.10/dist/umd/ffmpeg-core.js";
const CDN_CORE_WASM = "https://unpkg.com/@ffmpeg/core@0.12.10/dist/umd/ffmpeg-core.wasm";

/** @ffmpeg/core 0.12.10 UMD is single-threaded and ships only these JS/WASM runtime files. */
export function resolveFfmpegCoreAssetCandidates(): FfmpegCoreAssetUrls[] {
  return [
    { js: VENDOR_CORE_JS, wasm: VENDOR_CORE_WASM },
    { js: CDN_CORE_JS, wasm: CDN_CORE_WASM },
  ];
}

export function resolveFfmpegCoreFileUrl(file: string, assets: FfmpegCoreAssetUrls): string {
  const filename = file.split(/[?#]/, 1)[0]?.split("/").pop() ?? file;
  if (filename === "ffmpeg-core.wasm") return assets.wasm;
  if (filename === "ffmpeg-core.js") return assets.js;
  // @ffmpeg/core 0.12.10 does not request a worker; keep unexpected companion
  // assets relative to the selected JS pair rather than incorrectly mapping them to JS.
  return `${assets.js.slice(0, assets.js.lastIndexOf("/") + 1)}${filename}`;
}
const BURMESE_FONT_URL = "/vendor/fonts/PT16_Burmese-Bold.ttf";
const MAX_WASM_SOURCE_BYTES = 1024 * 1024 * 1024;
const MAX_WASM_SOURCE_SECONDS = 60 * 60;

function oversizedSourceError(): ApiError {
  return new ApiError(
    "RENDER_UNSUPPORTED_BROWSER",
    "Source exceeds browser WASM size or duration limits — switching to server render",
  );
}

async function readVideoResponseBounded(response: Response): Promise<Uint8Array> {
  const contentLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > MAX_WASM_SOURCE_BYTES) {
    throw oversizedSourceError();
  }

  if (!response.body) {
    throw new ApiError(
      "RENDER_UNSUPPORTED_BROWSER",
      "Source exceeds browser WASM size or duration limits — video response cannot be streamed safely in browser WASM",
    );
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_WASM_SOURCE_BYTES) {
        await reader.cancel().catch(() => {});
        throw oversizedSourceError();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

function isMissingAudioStreamError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /(?:stream map .*0:a(?::\d+)?['\"]? matches no streams|does not contain any stream|matches no streams)/i.test(message);
}

function resolveCoreFactory(): NonNullable<Window["createFFmpegCore"]> | undefined {
  const moduleExport = window.module?.exports;
  return (
    window.createFFmpegCore ??
    window.exports?.createFFmpegCore ??
    (typeof moduleExport === "function" ? moduleExport : moduleExport?.createFFmpegCore)
  );
}

let coreAvailablePromise: Promise<boolean> | null = null;
let coreAssetCandidatesPromise: Promise<FfmpegCoreAssetUrls[]> | null = null;
let loadedCorePromise: Promise<{
  exec: (args: string[], files: Record<string, Uint8Array>, outputName: string, onMessage?: (message: string) => void) => Promise<Uint8Array>;
} | null> | null = null;

export function resetFfmpegWasmProbeCacheForTests(): void {
  coreAvailablePromise = null;
  coreAssetCandidatesPromise = null;
  loadedCorePromise = null;
}

async function getFfmpegCoreAssetCandidates(): Promise<FfmpegCoreAssetUrls[]> {
  if (!coreAssetCandidatesPromise) {
    // The build script copies exactly these two @ffmpeg/core UMD files into
    // public/vendor/ffmpeg. Core 0.12.10 is single-threaded, so it has no
    // companion worker asset; locateFile below maps its WASM request explicitly.
    // Attempt the same-origin pair first, then the pinned CDN pair if either
    // local file is absent or the runtime fails to initialize.
    coreAssetCandidatesPromise = Promise.resolve(resolveFfmpegCoreAssetCandidates());
  }
  return coreAssetCandidatesPromise;
}

export async function isSelfHostedFfmpegCorePresent(): Promise<boolean> {
  if (typeof window === "undefined") return false;
  if (window.__ALICE_FFMPEG_WASM__) return true;
  if (typeof window.createFFmpegCore === "function") return true;

  if (!coreAvailablePromise) {
    coreAvailablePromise = (async () => {
      // If either local runtime file was omitted from the deployment, the pinned
      // CDN pair remains the browser-WASM fallback. Load errors are handled by the
      // caller and cleanly continue to the next render path.
      await getFfmpegCoreAssetCandidates();
      return true;
    })();
  }
  return coreAvailablePromise;
}

async function loadScriptOnce(src: string): Promise<void> {
  if (typeof document === "undefined") throw new Error("No document");
  const existing = document.querySelector(`script[data-alice-ffmpeg="${src}"]`);
  if (existing) return;

  await new Promise<void>((resolve, reject) => {
    const s = document.createElement("script");
    s.src = src;
    s.async = true;
    if (src.startsWith("https://")) s.crossOrigin = "anonymous";
    s.dataset.aliceFfmpeg = src;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error(`Failed to load ${src}`));
    document.head.appendChild(s);
  });
}

async function getSelfHostedCoreRunner(): Promise<{
  exec: (args: string[], files: Record<string, Uint8Array>, outputName: string, onMessage?: (message: string) => void) => Promise<Uint8Array>;
} | null> {
  if (typeof window === "undefined") return null;

  if (window.__ALICE_FFMPEG_WASM__?.exec) {
    const bridgeExec = window.__ALICE_FFMPEG_WASM__.exec;
    return {
      async exec(args, files, outputName, onMessage) {
        const res = await bridgeExec(args, files, onMessage);
        const out = res.output ?? res.files?.[outputName];
        if (!out || out.byteLength === 0) {
          throw new Error("ffmpeg.wasm produced empty output");
        }
        return out;
      },
    };
  }

  if (!loadedCorePromise) {
    loadedCorePromise = (async () => {
      const present = await isSelfHostedFfmpegCorePresent();
      if (!present) return null;

      const candidates = await getFfmpegCoreAssetCandidates();
      const assetErrors: string[] = [];
      for (const assets of candidates) {
        try {
          // The UMD bundle may publish through window.exports/module.exports rather
          // than the window property, so resolve all supported browser globals.
          if (!resolveCoreFactory()) await loadScriptOnce(assets.js);
          const coreFactory = resolveCoreFactory();
          if (!coreFactory) throw new Error(`Loaded ${assets.js} without exposing createFFmpegCore`);

          const ffmpegDiagnostics: string[] = [];
          let onExecMessage: ((message: string) => void) | undefined;
          const core = await coreFactory({
            mainScriptUrlOrBlob: assets.js,
            locateFile: (file: string) => resolveFfmpegCoreFileUrl(file, assets),
            logger: (event: { type?: string; message?: string }) => {
              if (!event.message) return;
              if (event.type === "stderr") ffmpegDiagnostics.push(event.message);
              onExecMessage?.(event.message);
            },
          });
          return {
            async exec(args, files, outputName, onMessage) {
              const written: string[] = [];
              onExecMessage = onMessage;
              try {
                for (const [name, data] of Object.entries(files)) {
                  core.FS.writeFile(name, data);
                  written.push(name);
                }
                ffmpegDiagnostics.length = 0;
                const exitCode =
                  typeof core.exec === "function"
                    ? await core.exec(...args)
                    : typeof core.callMain === "function"
                      ? core.callMain(args)
                      : 1;
                if (exitCode !== 0) {
                  const diagnostic = ffmpegDiagnostics.slice(-12).join(" ").slice(-1_000);
                  throw new Error(`ffmpeg.wasm exited with code ${exitCode}${diagnostic ? `: ${diagnostic}` : ""}`);
                }
                const out = core.FS.readFile(outputName);
                const copy = new Uint8Array(out.byteLength);
                copy.set(out);
                return copy;
              } finally {
                for (const name of [...written, outputName]) {
                  try {
                    core.FS.unlink(name);
                  } catch {
                    // ignore cleanup failures
                  }
                }
                onExecMessage = undefined;
              }
            },
          };
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          assetErrors.push(`${assets.js} + ${assets.wasm}: ${message}`);
          console.error(`[ffmpeg.wasm] Core initialization failed for ${assets.js} (WASM ${assets.wasm}): ${message}`, error);
          window.createFFmpegCore = undefined;
          if (window.exports) window.exports.createFFmpegCore = undefined;
          const moduleExport = window.module?.exports;
          if (moduleExport && typeof moduleExport === "object") moduleExport.createFFmpegCore = undefined;
          else if (typeof moduleExport === "function" && window.module) window.module.exports = undefined;
        }
      }
      if (assetErrors.length > 0) {
        console.error(`[ffmpeg.wasm] No core candidate initialized: ${assetErrors.join(" | ")}`);
      }
      return null;
    })();
  }
  return loadedCorePromise;
}

/**
 * Extracts 16 kHz mono speech audio in-browser using self-hosted `ffmpeg.wasm`.
 * Prefers 40 kbps Opus/WebM and falls back to PCM16 WAV when the build lacks libopus.
 * Returns `null` when self-hosted WASM assets are unavailable so callers can use Web Audio.
 */
export async function extractAudio16kMonoWithFfmpegWasm(
  file: File,
  signal?: AbortSignal,
  onProgress?: (percent: number, message: string) => void,
): Promise<Blob | null> {
  if (typeof window === "undefined") return null;
  if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
  onProgress?.(5, "Checking fast ffmpeg.wasm speech extraction...");

  let customWavFallback: Blob | null = null;
  if (window.__ALICE_FFMPEG_WASM__?.extractAudio) {
    try {
      const customAudio = await window.__ALICE_FFMPEG_WASM__.extractAudio(file, signal);
      if (customAudio?.type.toLowerCase().startsWith("audio/webm") && customAudio.size > 0) return customAudio;
      if (customAudio?.type.toLowerCase().startsWith("audio/wav") && customAudio.size > 44) customWavFallback = customAudio;
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") throw err;
    }
  }

  onProgress?.(10, "Preparing fast ffmpeg.wasm extraction...");
  const runner = await getSelfHostedCoreRunner();
  if (!runner) return customWavFallback;

  try {
    const ext = (file.name.split(".").pop() || "mp4").replace(/[^a-zA-Z0-9]/g, "") || "mp4";
    const inputName = `input.${ext}`;
    const inputBytes = new Uint8Array(await file.arrayBuffer());
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");

    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    onProgress?.(20, "Encoding mono 16 kHz Opus speech audio...");
    // Opus at 40 kbps is roughly 3.3 MB for an eleven-minute source, while
    // retaining the same mono 16 kHz signal for speech transcription.
    try {
      const webmBytes = await runner.exec(
        [
          "-y",
          "-i",
          inputName,
          "-vn",
          "-ac",
          "1",
          "-ar",
          "16000",
          "-c:a",
          "libopus",
          "-b:a",
          "40k",
          "-f",
          "webm",
          "audio16k.webm",
        ],
        { [inputName]: inputBytes },
        "audio16k.webm",
      );
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      const copy = new Uint8Array(webmBytes.byteLength);
      copy.set(webmBytes);
      onProgress?.(95, "Finalizing compressed speech audio...");
      return new Blob([copy.buffer], { type: "audio/webm;codecs=opus" });
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") throw err;
      // Some self-hosted ffmpeg.wasm builds omit libopus. Keep the WAV fallback.
    }

    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    onProgress?.(80, "Using mono 16 kHz WAV codec fallback...");
    const wavBytes = await runner.exec(
      [
        "-y",
        "-i",
        inputName,
        "-vn",
        "-ac",
        "1",
        "-ar",
        "16000",
        "-c:a",
        "pcm_s16le",
        "-f",
        "wav",
        "audio16k.wav",
      ],
      { [inputName]: inputBytes },
      "audio16k.wav",
    );
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const copy = new Uint8Array(wavBytes.byteLength);
    copy.set(wavBytes);
    onProgress?.(95, "Finalizing extracted WAV audio...");
    return new Blob([copy.buffer], { type: "audio/wav" });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    return null;
  }
}

export async function renderWithFfmpegWasmCore(
  input: BrowserRenderInput,
): Promise<BrowserRenderResult> {
  if (typeof window === "undefined") {
    throw new ApiError("RENDER_UNSUPPORTED_BROWSER", "WASM renderer requires a browser environment");
  }

  if (window.__ALICE_FFMPEG_WASM__?.render) {
    input.onProgress?.(15, "Path 2/3: Rendering in browser (ffmpeg.wasm)");
    return window.__ALICE_FFMPEG_WASM__.render(input);
  }

  const runner = await getSelfHostedCoreRunner();
  if (!runner) {
    throw new ApiError(
      "RENDER_UNSUPPORTED_BROWSER",
      "Self-hosted ffmpeg.wasm core unavailable — switching to server render",
    );
  }

  if (!input.videoUrl) {
    throw new ApiError("RENDER_UNSUPPORTED_BROWSER", "Missing source video URL for ffmpeg.wasm");
  }

  try {
    const sourceSeconds = input.sourceVideoSeconds ?? input.durationSeconds;
    if ((input.sourceSize ?? 0) > MAX_WASM_SOURCE_BYTES || sourceSeconds > MAX_WASM_SOURCE_SECONDS) {
      throw oversizedSourceError();
    }

    input.onProgress?.(18, "Loading video into browser ffmpeg.wasm...");
    const videoRes = await fetch(input.videoUrl, {
      credentials: "same-origin",
      signal: input.signal,
    });
    if (!videoRes.ok) {
      throw new ApiError("RENDER_UNSUPPORTED_BROWSER", "Could not fetch video for ffmpeg.wasm");
    }
    const responseLength = Number(videoRes.headers.get("content-length"));
    if (Number.isFinite(responseLength) && responseLength > MAX_WASM_SOURCE_BYTES) {
      throw oversizedSourceError();
    }
    const videoBytes = await readVideoResponseBounded(videoRes);

    const files: Record<string, Uint8Array> = { "input.mp4": videoBytes };
    const loadCollagePhoto = async (assetPath: string | null | undefined, name: string): Promise<string | null> => {
      if (!assetPath) return null;
      const response = await fetch(`/api/look/poster?path=${encodeURIComponent(assetPath)}`, { credentials: "same-origin", signal: input.signal });
      if (!response.ok) throw new ApiError("RENDER_UNSUPPORTED_BROWSER", `Could not load the collage ${name} photo for browser rendering`);
      const ext = /\.(png|webp)$/i.exec(assetPath)?.[1]?.toLowerCase() ?? "jpg";
      const fileName = `collage-${name}.${ext}`;
      files[fileName] = new Uint8Array(await response.arrayBuffer());
      return fileName;
    };
    const collageTopImageName = input.look.layout === "collage_3stack" && input.look.fbPoster.topFill === "upload" ? await loadCollagePhoto(input.look.fbPoster.topImagePath, "top") : null;
    const collageBottomImageName = input.look.layout === "collage_3stack" && input.look.fbPoster.bottomFill === "upload" ? await loadCollagePhoto(input.look.fbPoster.bottomImagePath, "bottom") : null;
    const posterBackgroundImageName = input.look.layout === "fb_poster_bg" && input.look.fbPoster.bgMode !== "auto_blur" ? await loadCollagePhoto(input.look.fbPoster.bgImagePath, "poster") : null;
    let fontsDirName: string | null = null;
    let hasSourceAudio = input.hasSourceAudio;
    if (hasSourceAudio == null) {
      try {
        await runner.exec(
          [
            "-y",
            "-i",
            "input.mp4",
            "-map",
            "0:a:0",
            "-t",
            "0.05",
            "-ac",
            "1",
            "-ar",
            "8000",
            "-c:a",
            "pcm_s16le",
            "-f",
            "wav",
            "audio-probe.wav",
          ],
          files,
          "audio-probe.wav",
        );
        hasSourceAudio = true;
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") throw err;
        if (isMissingAudioStreamError(err)) {
          hasSourceAudio = false;
        } else {
          throw new ApiError(
            "RENDER_UNSUPPORTED_BROWSER",
            "Could not inspect source audio safely in browser WASM — switching to server render",
          );
        }
      }
    }
    if (input.look.customFontAssetPath) {
      const fontRes = await fetch(`/api/look/font?path=${encodeURIComponent(input.look.customFontAssetPath)}`, {
        credentials: "same-origin",
        signal: input.signal,
      });
      if (!fontRes.ok) {
        throw new ApiError("RENDER_UNSUPPORTED_BROWSER", "Could not load the selected custom font for browser rendering");
      }
      const ext = input.look.customFontAssetPath.toLowerCase().endsWith(".otf") ? "otf" : "ttf";
      files[`alice-custom-font.${ext}`] = new Uint8Array(await fontRes.arrayBuffer());
      fontsDirName = ".";
    }
    let narrationName: string | null = null;
    if (input.audioUrl) {
      input.onProgress?.(28, "Loading aligned narration/dubbing track...");
      const audRes = await fetch(input.audioUrl, {
        credentials: "same-origin",
        signal: input.signal,
      });
      if (audRes.ok) {
        files["narration.wav"] = new Uint8Array(await audRes.arrayBuffer());
        narrationName = "narration.wav";
      }
    }

    let assName: string | null = null;
    if (input.assUrl) {
      const assRes = await fetch(input.assUrl, {
        credentials: "same-origin",
        signal: input.signal,
      }).catch(() => null);
      if (assRes?.ok) {
        const assText = await assRes.text();
        if (assText.trim()) {
          files["captions.ass"] = new TextEncoder().encode(assText);
          assName = "captions.ass";
        }
      }
    }
    if (!assName && input.segments.length > 0) {
      const generatedAss = segmentsToAss(
        input.segments,
        input.look,
        input.lang ?? "my",
        { width: input.width, height: input.height },
        input.durationSeconds,
      );
      files["captions.ass"] = new TextEncoder().encode(generatedAss);
      assName = "captions.ass";
    }
    const subtitlesRequested = Boolean(
      input.assUrl || input.srtUrl || input.mode === "SUBTITLE" || input.segments.length > 0,
    );
    if (subtitlesRequested && !assName) {
      throw new ApiError(
        "RENDER_UNSUPPORTED_BROWSER",
        "Requested subtitles are unavailable in browser WASM — switching to server render",
      );
    }

    if (assName && input.look.customFontAssetPath) {
      const customFontName = Object.keys(files).find((name) => name.startsWith("alice-custom-font."));
      if (customFontName) fontsDirName = ".";
    } else if (assName && (input.lang ?? "my") !== "en") {
      const fontRes = await fetch(BURMESE_FONT_URL, {
        credentials: "same-origin",
        signal: input.signal,
      });
      if (!fontRes.ok) {
        throw new ApiError(
          "RENDER_UNSUPPORTED_BROWSER",
          "Bundled Myanmar font unavailable for browser rendering — switching to server render",
        );
      }
      files["PT16_Burmese-Bold.ttf"] = new Uint8Array(await fontRes.arrayBuffer());
      fontsDirName = ".";
    }

    const timeline = resolveRecapTimelinePlan({
      mode: input.mode,
      durationSeconds: input.durationSeconds,
      sourceVideoSeconds: input.sourceVideoSeconds,
      look: input.look,
      recap: input.recap,
      recapClips: input.recapClips,
    });

    input.onProgress?.(45, "Encoding MP4 in browser (ffmpeg.wasm)...");
    const args = buildBrowserFfmpegWasmArgs({
      inputName: "input.mp4",
      narrationName,
      assName,
      fontsDirName,
      outputName: "output.mp4",
      mode: input.mode,
      look: input.look,
      dims: { width: input.width, height: input.height },
      durationSeconds: timeline.totalDurationSec,
      sourceVideoSeconds: input.sourceVideoSeconds,
      recap: input.recap,
      recapClips: input.recapClips,
      hasSourceAudio: hasSourceAudio ?? true,
      includeSubtitles: Boolean(assName),
      copyVideo: input.copyVideo,
      collageTopImageName,
      collageBottomImageName,
      posterBackgroundImageName,
    });

    let outBytes: Uint8Array;
    try {
      outBytes = await runner.exec(args, files, "output.mp4");
    } catch (renderError) {
      if (renderError instanceof DOMException && renderError.name === "AbortError") throw renderError;
      const detail = renderError instanceof Error ? renderError.message : "Unknown FFmpeg graph error";
      const requested = [assName ? "captions" : null, "source audio"].filter(Boolean).join(" and ");
      throw new ApiError(
        "RENDER_UNSUPPORTED_BROWSER",
        `Browser WASM render failed while preserving requested ${requested}; Server FFmpeg fallback is required. ${detail}`,
      );
    }

    input.onProgress?.(90, "Finalizing browser WASM MP4...");
    const copy = new Uint8Array(outBytes.byteLength);
    copy.set(outBytes);
    return {
      blob: new Blob([copy.buffer], { type: "video/mp4" }),
      thumbBase64: "",
      durationSeconds: timeline.totalDurationSec,
      engine: "browser-wasm",
    };
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    if (err instanceof ApiError) throw err;
    const msg = err instanceof Error ? err.message : "WASM render failed";
    if (msg.toLowerCase().includes("memory") || msg.toLowerCase().includes("oom")) {
      throw new ApiError("RENDER_OOM", "Browser WASM ran out of memory");
    }
    throw new ApiError("RENDER_UNSUPPORTED_BROWSER", msg);
  }
}


export type QuickTimelineWasmInput = {
  video: Blob;
  narration?: Blob | null;
  bgm?: Blob | null;
  look: Look;
  cues: readonly SubtitleCue[];
  lang: string;
  width: number;
  height: number;
  durationSeconds: number;
  sourceAudioGain: number;
  narrationGain: number;
  bgmGain: number;
  onProgress?: (pct: number, detail: string) => void;
  signal?: AbortSignal;
  editorHookLines?: import("./types").EditorHookLines;
};

function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
}

function raceWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  throwIfAborted(signal);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new DOMException("Aborted", "AbortError"));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

function audioFileName(blob: Blob, fallback: string): string {
  const type = blob.type.toLowerCase();
  const ext = type.includes("mpeg") ? "mp3" : type.includes("ogg") ? "ogg" : type.includes("mp4") ? "m4a" : type.includes("webm") ? "webm" : "wav";
  return `${fallback}.${ext}`;
}

/** Render user-edited timeline assets locally; original source audio defaults to zero. */
export async function renderQuickTimelineWithFfmpegWasm(
  input: QuickTimelineWasmInput,
): Promise<Blob> {
  if (typeof window === "undefined") {
    throw new ApiError("RENDER_UNSUPPORTED_BROWSER", "Quick Timeline export requires a browser environment");
  }
  if (input.video.size > MAX_WASM_SOURCE_BYTES || input.durationSeconds > MAX_WASM_SOURCE_SECONDS) {
    throw oversizedSourceError();
  }
  throwIfAborted(input.signal);
  input.onProgress?.(4, "Loading the self-hosted ffmpeg.wasm core...");
  const runner = await getSelfHostedCoreRunner();
  if (!runner) {
    throw new ApiError("RENDER_UNSUPPORTED_BROWSER", "ffmpeg.wasm is unavailable in this browser");
  }

  input.onProgress?.(8, "Loading video & audio tracks...");
  const files: Record<string, Uint8Array> = {
    "input.mp4": new Uint8Array(await input.video.arrayBuffer()),
  };
  throwIfAborted(input.signal);
  let narrationName: string | null = null;
  if (input.narration) {
    narrationName = audioFileName(input.narration, "narration");
    files[narrationName] = new Uint8Array(await input.narration.arrayBuffer());
    throwIfAborted(input.signal);
  }
  const bgmName = input.bgm && input.bgmGain > 0 ? audioFileName(input.bgm, "user-bgm") : null;
  if (bgmName && input.bgm) files[bgmName] = new Uint8Array(await input.bgm.arrayBuffer());
  throwIfAborted(input.signal);
  input.onProgress?.(22, "Mixing TTS + BGM with source audio at the selected gain...");

  let assName: string | null = null;
  const hasEditorHook = Boolean(
    (input.editorHookLines?.line1.enabled && input.editorHookLines.line1.text.trim()) ||
    (input.editorHookLines?.line2.enabled && input.editorHookLines.line2.text.trim()),
  );
  if (input.cues.length > 0 || hasEditorHook) {
    const segments = input.cues.map((cue) => ({
      start: Math.max(0, cue.startMs) / 1000,
      end: Math.max(cue.startMs + 1, cue.endMs) / 1000,
      text: cue.text,
      translated: cue.text,
    }));
    files["captions.ass"] = new TextEncoder().encode(
      segmentsToAss(segments, input.look, input.lang, { width: input.width, height: input.height }, input.durationSeconds, input.editorHookLines),
    );
    assName = "captions.ass";
    if (input.lang !== "en") {
      const font = await fetch(BURMESE_FONT_URL, { credentials: "same-origin", signal: input.signal });
      if (!font.ok) throw new ApiError("RENDER_UNSUPPORTED_BROWSER", "Bundled Burmese font is unavailable for subtitles");
      files["PT16_Burmese-Bold.ttf"] = new Uint8Array(await font.arrayBuffer());
    }
  }

  let hasSourceAudio = false;
  if (input.sourceAudioGain > 0) {
    try {
      await runner.exec([
        "-y", "-i", "input.mp4", "-map", "0:a:0", "-t", "0.05", "-ac", "1", "-ar", "8000",
        "-c:a", "pcm_s16le", "-f", "wav", "quick-editor-audio-probe.wav",
      ], files, "quick-editor-audio-probe.wav");
      hasSourceAudio = true;
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") throw error;
      hasSourceAudio = false;
    }
  }

  const editorLook: Look = {
    ...input.look,
    originalAudio: input.sourceAudioGain > 0 ? input.look.originalAudio : "mute",
    bgm: {
      ...input.look.bgm,
      preset: bgmName ? "none" : input.look.bgm.preset,
      volume: input.bgmGain,
    },
  };
  const args = buildBrowserFfmpegWasmArgs({
    inputName: "input.mp4",
    narrationName,
    bgmName,
    assName,
    fontsDirName: assName && input.lang !== "en" ? "." : null,
    outputName: "quick-timeline-output.mp4",
    mode: "AI",
    look: editorLook,
    dims: { width: input.width, height: input.height },
    durationSeconds: input.durationSeconds,
    sourceVideoSeconds: input.durationSeconds,
    hasSourceAudio,
    includeSubtitles: Boolean(assName),
    sourceAudioGain: input.sourceAudioGain,
    narrationGain: input.narrationGain,
    bgmVolume: input.bgmGain,
  });

  input.onProgress?.(40, "Encoding MP4 frames with subtitles and audio mix in ffmpeg.wasm...");
  try {
    const totalFrames = Math.max(1, Math.ceil(input.durationSeconds * 30));
    const renderPromise = runner.exec(args, files, "quick-timeline-output.mp4", (message) => {
      if (input.signal?.aborted) return;
      const frameMatch = /frame=\s*(\d+)/i.exec(message);
      if (!frameMatch) return;
      const frame = Number(frameMatch[1]);
      if (Number.isFinite(frame)) {
        const pct = Math.min(92, 40 + Math.round((frame / totalFrames) * 52));
        input.onProgress?.(pct, `Encoding frame ${Math.min(frame, totalFrames)}/${totalFrames}...`);
      }
    });
    const bytes = await raceWithAbort(renderPromise, input.signal);
    throwIfAborted(input.signal);
    if (!bytes.byteLength) throw new Error("ffmpeg.wasm returned an empty MP4");
    input.onProgress?.(100, "Quick Timeline export is ready.");
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    return new Blob([copy.buffer], { type: "video/mp4" });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    const detail = error instanceof Error ? error.message : String(error);
    throw new ApiError("RENDER_UNSUPPORTED_BROWSER", `Quick Timeline ffmpeg.wasm export failed: ${detail}`);
  }
}
