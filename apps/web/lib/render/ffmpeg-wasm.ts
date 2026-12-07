import { ApiError } from "@alice/core/errors";
import {
  buildBrowserFfmpegWasmArgs,
  resolveRecapTimelinePlan,
  segmentsToAss,
} from "@alice/core/render";
import type { BrowserRenderInput, BrowserRenderResult } from "./types";

export type AliceFfmpegWasmBridge = {
  render?: (input: BrowserRenderInput) => Promise<BrowserRenderResult>;
  extractAudio?: (file: File, signal?: AbortSignal) => Promise<Blob | null>;
  exec?: (
    args: string[],
    files: Record<string, Uint8Array>,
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
      exec?: (args: string[]) => Promise<number> | number;
    }>;
  }
}

const VENDOR_CORE_JS = "/vendor/ffmpeg/ffmpeg-core.js";
const VENDOR_CORE_WASM = "/vendor/ffmpeg/ffmpeg-core.wasm";

let coreAvailablePromise: Promise<boolean> | null = null;
let loadedCorePromise: Promise<{
  exec: (args: string[], files: Record<string, Uint8Array>, outputName: string) => Promise<Uint8Array>;
} | null> | null = null;

export function resetFfmpegWasmProbeCacheForTests(): void {
  coreAvailablePromise = null;
  loadedCorePromise = null;
}

export async function isSelfHostedFfmpegCorePresent(): Promise<boolean> {
  if (typeof window === "undefined") return false;
  if (window.__ALICE_FFMPEG_WASM__) return true;
  if (typeof window.createFFmpegCore === "function") return true;

  if (!coreAvailablePromise) {
    coreAvailablePromise = (async () => {
      try {
        const res = await fetch(VENDOR_CORE_JS, {
          method: "HEAD",
          credentials: "same-origin",
        });
        return res.ok;
      } catch {
        return false;
      }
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
    s.dataset.aliceFfmpeg = src;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error(`Failed to load ${src}`));
    document.head.appendChild(s);
  });
}

async function getSelfHostedCoreRunner(): Promise<{
  exec: (args: string[], files: Record<string, Uint8Array>, outputName: string) => Promise<Uint8Array>;
} | null> {
  if (typeof window === "undefined") return null;

  if (window.__ALICE_FFMPEG_WASM__?.exec) {
    const bridgeExec = window.__ALICE_FFMPEG_WASM__.exec;
    return {
      async exec(args, files, outputName) {
        const res = await bridgeExec(args, files);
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

      try {
        if (typeof window.createFFmpegCore !== "function") {
          await loadScriptOnce(VENDOR_CORE_JS);
        }
        if (typeof window.createFFmpegCore !== "function") {
          return null;
        }
        const core = await window.createFFmpegCore({
          mainScriptUrlOrBlob: VENDOR_CORE_JS,
          locateFile: (p: string) => (p.endsWith(".wasm") ? VENDOR_CORE_WASM : VENDOR_CORE_JS),
        });
        return {
          async exec(args, files, outputName) {
            const written: string[] = [];
            try {
              for (const [name, data] of Object.entries(files)) {
                core.FS.writeFile(name, data);
                written.push(name);
              }
              const exitCode =
                typeof core.exec === "function"
                  ? await core.exec(args)
                  : typeof core.callMain === "function"
                    ? core.callMain(args)
                    : 1;
              if (exitCode !== 0) {
                throw new Error(`ffmpeg.wasm exited with code ${exitCode}`);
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
            }
          },
        };
      } catch {
        return null;
      }
    })();
  }
  return loadedCorePromise;
}

/**
 * Extracts lightweight 16 kHz mono PCM16 WAV in-browser using self-hosted `ffmpeg.wasm`
 * whenever available. Returns `null` when self-hosted WASM assets are unavailable so
 * callers seamlessly fall back to Web Audio (`AudioContext` + `OfflineAudioContext`).
 */
export async function extractAudio16kMonoWithFfmpegWasm(
  file: File,
  signal?: AbortSignal,
): Promise<Blob | null> {
  if (typeof window === "undefined") return null;
  if (signal?.aborted) throw new DOMException("Aborted", "AbortError");

  if (window.__ALICE_FFMPEG_WASM__?.extractAudio) {
    try {
      return await window.__ALICE_FFMPEG_WASM__.extractAudio(file, signal);
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") throw err;
      return null;
    }
  }

  const runner = await getSelfHostedCoreRunner();
  if (!runner) return null;

  try {
    const ext = (file.name.split(".").pop() || "mp4").replace(/[^a-zA-Z0-9]/g, "") || "mp4";
    const inputName = `input.${ext}`;
    const outputName = "audio16k.wav";
    const inputBytes = new Uint8Array(await file.arrayBuffer());
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");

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
        outputName,
      ],
      { [inputName]: inputBytes },
      outputName,
    );
    const copy = new Uint8Array(wavBytes.byteLength);
    copy.set(wavBytes);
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
    input.onProgress?.(18, "Loading video into browser ffmpeg.wasm...");
    const videoRes = await fetch(input.videoUrl, {
      credentials: "same-origin",
      signal: input.signal,
    });
    if (!videoRes.ok) {
      throw new ApiError("RENDER_UNSUPPORTED_BROWSER", "Could not fetch video for ffmpeg.wasm");
    }
    const videoBytes = new Uint8Array(await videoRes.arrayBuffer());

    const files: Record<string, Uint8Array> = { "input.mp4": videoBytes };
    let fontsDirName: string | null = null;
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
        files["captions.ass"] = new TextEncoder().encode(await assRes.text());
        assName = "captions.ass";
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

    const timeline = resolveRecapTimelinePlan({
      mode: input.mode,
      durationSeconds: input.durationSeconds,
      sourceVideoSeconds: input.sourceVideoSeconds,
      look: input.look,
      recap: input.recap,
      recapClips: input.recapClips,
    });

    input.onProgress?.(45, "Encoding MP4 in browser (ffmpeg.wasm)...");
    let outBytes: Uint8Array;
    try {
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
        hasSourceAudio: true,
        includeSubtitles: Boolean(assName),
      });
      outBytes = await runner.exec(args, files, "output.mp4");
    } catch {
      // Retry without source audio stream or libass burn if source lacks audio or WASM lacks libass
      const fallbackArgs = buildBrowserFfmpegWasmArgs({
        inputName: "input.mp4",
        narrationName,
        assName: null,
        outputName: "output.mp4",
        mode: input.mode,
        look: input.look,
        dims: { width: input.width, height: input.height },
        durationSeconds: timeline.totalDurationSec,
        sourceVideoSeconds: input.sourceVideoSeconds,
        recap: input.recap,
        recapClips: input.recapClips,
        hasSourceAudio: false,
        includeSubtitles: false,
      });
      outBytes = await runner.exec(fallbackArgs, files, "output.mp4");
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
