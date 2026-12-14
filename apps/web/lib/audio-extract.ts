import { extractAudio16kMonoWithFfmpegWasm } from "./render/ffmpeg-wasm";
import { encodeMono16kAacMp4 } from "./mv-audio-compress";

/**
 * Browser-side audio-only extractor (Cloud-First Blueprint v2).
 *
 * Strategy:
 *   1) Decode with Web Audio and resample through OfflineAudioContext (never real-time playback).
 *   2) Encode mono speech using WebCodecs AAC/MP4, with PCM WAV only as a codec fallback.
 *   3) Optional ffmpeg.wasm extraction is opt-in; Stage 1 avoids its synchronous main-thread core.
 *   4) Return `null` when the browser cannot decode, allowing direct upload of the original file.
 */

export function encodeWavPcm16(samples: Float32Array, sampleRate = 16_000): Uint8Array {
  const numSamples = samples.length;
  const dataBytes = numSamples * 2;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);

  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i += 1) view.setUint8(offset + i, s.charCodeAt(i));
  };

  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true); // PCM fmt chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeStr(36, "data");
  view.setUint32(40, dataBytes, true);

  let offset = 44;
  for (let i = 0; i < numSamples; i += 1) {
    const s = Math.max(-1, Math.min(1, samples[i] ?? 0));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    offset += 2;
  }

  return new Uint8Array(buffer);
}

export async function probeVideoDurationSeconds(file: File): Promise<number | undefined> {
  if (typeof document === "undefined") return undefined;
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const el = document.createElement("video");
    el.preload = "metadata";

    const cleanup = () => {
      URL.revokeObjectURL(url);
      el.remove();
    };

    const timer = setTimeout(() => {
      cleanup();
      resolve(undefined);
    }, 5_000);

    el.onloadedmetadata = () => {
      clearTimeout(timer);
      const d = Number.isFinite(el.duration) && el.duration > 0 ? Math.round(el.duration) : undefined;
      cleanup();
      resolve(d);
    };

    el.onerror = () => {
      clearTimeout(timer);
      cleanup();
      resolve(undefined);
    };

    el.src = url;
  });
}

export async function captureVideoThumbnailDataUrl(file: File): Promise<string | null> {
  if (typeof document === "undefined") return null;
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const el = document.createElement("video");
    el.preload = "auto";
    el.muted = true;
    el.playsInline = true;

    let done = false;
    const cleanup = () => {
      URL.revokeObjectURL(url);
      el.remove();
    };
    const finish = (res: string | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      cleanup();
      resolve(res);
    };

    const timer = setTimeout(() => finish(null), 5_000);

    el.onloadeddata = () => {
      const seekTarget = Number.isFinite(el.duration) && el.duration > 3 ? Math.min(3, el.duration * 0.2) : 0.2;
      try {
        el.currentTime = seekTarget;
      } catch {
        // draw immediately if seek throws
      }
    };

    el.onseeked = () => {
      try {
        const w = Math.min(640, Math.max(160, el.videoWidth || 480));
        const h = Math.round((w * (el.videoHeight || 270)) / (el.videoWidth || 480));
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = Math.max(90, h);
        const ctx = canvas.getContext("2d");
        if (!ctx) return finish(null);
        ctx.drawImage(el, 0, 0, canvas.width, canvas.height);
        finish(canvas.toDataURL("image/jpeg", 0.78));
      } catch {
        finish(null);
      }
    };

    el.onerror = () => finish(null);
    el.src = url;
  });
}

export const AUDIO_EXTRACTION_TIMEOUT_MS = 15_000;

export class AudioExtractionTimeoutError extends Error {
  constructor(timeoutMs = AUDIO_EXTRACTION_TIMEOUT_MS) {
    super(`Browser audio extraction exceeded its ${Math.round(timeoutMs / 1000)}-second limit.`);
    this.name = "AudioExtractionTimeoutError";
  }
}

export type AudioExtractionProgress = {
  percent: number;
  message: string;
};

type AudioExtractionOptions = {
  signal?: AbortSignal;
  preferWasm?: boolean;
  timeoutMs?: number;
  onProgress?: (progress: AudioExtractionProgress) => void;
};

function audioAbortError(): DOMException {
  return new DOMException("Audio extraction aborted", "AbortError");
}

async function extractAudioInternal(
  file: File,
  opts: AudioExtractionOptions,
): Promise<{ blob: Blob; engine: "ffmpeg-wasm" | "webaudio" } | null> {
  const signal = opts.signal;
  const report = (percent: number, message: string) => {
    if (signal?.aborted) return;
    opts.onProgress?.({ percent: Math.max(0, Math.min(99, Math.round(percent))), message });
  };
  if (typeof window === "undefined") return null;
  if (signal?.aborted) throw audioAbortError();

  report(4, "[audio-extract] Checking fast browser audio codecs...");
  let wasmWavFallback: Blob | null = null;
  // Stage 1 uses the asynchronous Web Audio/WebCodecs path by default so a synchronous WASM core cannot freeze the UI.
  if (opts.preferWasm === true) {
    const wasmAudio = await extractAudio16kMonoWithFfmpegWasm(
      file,
      signal,
      (percent, message) => report(5 + percent * 0.48, `[audio-extract] ${message}`),
    );
    if (signal?.aborted) throw audioAbortError();
    if (wasmAudio && wasmAudio.size > 44) {
      if (wasmAudio.type.toLowerCase().startsWith("audio/webm") || wasmAudio.type.toLowerCase().startsWith("audio/mp4")) {
        report(98, "[audio-extract] Compressed speech audio is ready.");
        return { blob: wasmAudio, engine: "ffmpeg-wasm" };
      }
      if (wasmAudio.type.toLowerCase().startsWith("audio/wav")) wasmWavFallback = wasmAudio;
    }
  }

  if (signal?.aborted) throw audioAbortError();
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx || typeof OfflineAudioContext === "undefined") {
    return wasmWavFallback ? { blob: wasmWavFallback, engine: "ffmpeg-wasm" } : null;
  }

  // Keep memory allocation bounded: unsupported/very large videos go directly to original-file upload.
  if (file.size > 350 * 1024 * 1024) {
    return wasmWavFallback ? { blob: wasmWavFallback, engine: "ffmpeg-wasm" } : null;
  }

  const ctx = new AudioCtx();
  const closeOnAbort = () => { void ctx.close().catch(() => {}); };
  signal?.addEventListener("abort", closeOnAbort, { once: true });
  try {
    report(58, "[audio-extract] Decoding source audio without real-time playback...");
    const buf = await file.arrayBuffer();
    if (signal?.aborted) throw audioAbortError();
    const decoded = await ctx.decodeAudioData(buf);
    if (signal?.aborted) throw audioAbortError();
    report(66, "[audio-extract] Resampling to mono 16 kHz...");
    const targetRate = 16_000;
    const frameCount = Math.max(1, Math.ceil(decoded.duration * targetRate));
    const offline = new OfflineAudioContext(1, frameCount, targetRate);
    const src = offline.createBufferSource();
    src.buffer = decoded;
    src.connect(offline.destination);
    src.start(0);
    const rendered = await offline.startRendering();
    if (signal?.aborted) throw audioAbortError();
    const monoSamples = rendered.getChannelData(0);

    report(74, "[audio-extract] Encoding compressed mono speech audio...");
    const compressedBytes = await encodeMono16kAacMp4(monoSamples, targetRate, {
      signal,
      onProgress: (percent) => report(74 + percent * 0.23, `[audio-extract] Encoding compressed speech audio (${percent}%)...`),
    });
    if (signal?.aborted) throw audioAbortError();
    if (compressedBytes?.byteLength) {
      const copy = new Uint8Array(compressedBytes.byteLength);
      copy.set(compressedBytes);
      report(98, "[audio-extract] Compressed speech audio is ready.");
      return { blob: new Blob([copy.buffer], { type: "audio/mp4" }), engine: "webaudio" };
    }

    // WAV remains a codec fallback only after the browser successfully decoded and resampled the source.
    report(94, "[audio-extract] AAC is unavailable; packaging the decoded mono WAV fallback...");
    const wavBytes = encodeWavPcm16(monoSamples, targetRate);
    const copy = new Uint8Array(wavBytes.byteLength);
    copy.set(wavBytes);
    return { blob: new Blob([copy.buffer], { type: "audio/wav" }), engine: "webaudio" };
  } catch (err) {
    if (signal?.aborted || (err instanceof Error && err.name === "AbortError")) throw audioAbortError();
    if (wasmWavFallback) return { blob: wasmWavFallback, engine: "ffmpeg-wasm" };
    throw err;
  } finally {
    signal?.removeEventListener("abort", closeOnAbort);
    if (ctx.state !== "closed") await ctx.close().catch(() => {});
  }
}

/** Fast, non-real-time browser audio extraction with a hard wall-clock cutoff. */
export async function extractAudioOnlyWavWithInfo(
  file: File,
  opts?: AudioExtractionOptions,
): Promise<{ blob: Blob; engine: "ffmpeg-wasm" | "webaudio" } | null> {
  const timeoutMs = opts?.timeoutMs ?? AUDIO_EXTRACTION_TIMEOUT_MS;
  const timeoutController = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let progressTimer: ReturnType<typeof setInterval> | undefined;
  let rejectAbort: ((reason: unknown) => void) | undefined;
  const report = (progress: AudioExtractionProgress) => {
    try { opts?.onProgress?.(progress); } catch { /* UI telemetry must not break extraction */ }
  };
  if (opts?.signal?.aborted) throw audioAbortError();

  const relayAbort = () => {
    timeoutController.abort();
    rejectAbort?.(audioAbortError());
  };
  opts?.signal?.addEventListener("abort", relayAbort, { once: true });
  const abortPromise = new Promise<never>((_, reject) => { rejectAbort = reject; });
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      timeoutController.abort();
      reject(new AudioExtractionTimeoutError(timeoutMs));
    }, timeoutMs);
  });

  const startedAt = Date.now();
  report({ percent: 1, message: "[audio-extract] Extracting speech audio..." });
  progressTimer = setInterval(() => {
    const elapsed = Math.max(1, Math.floor((Date.now() - startedAt) / 1000));
    const percent = Math.min(88, 4 + Math.round((elapsed / Math.max(1, timeoutMs / 1000)) * 78));
    report({ percent, message: `[audio-extract] Extracting speech audio... (${elapsed}s/${Math.round(timeoutMs / 1000)}s)` });
  }, 750);

  try {
    const extraction = extractAudioInternal(file, {
      ...opts,
      signal: timeoutController.signal,
      onProgress: report,
    });
    return await Promise.race([extraction, timeoutPromise, abortPromise]);
  } catch (err) {
    if (opts?.signal?.aborted) throw audioAbortError();
    if (timedOut) throw new AudioExtractionTimeoutError(timeoutMs);
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
    if (progressTimer) clearInterval(progressTimer);
    opts?.signal?.removeEventListener("abort", relayAbort);
  }
}

export async function extractAudioOnlyWav(
  file: File,
  opts?: AudioExtractionOptions,
): Promise<Blob | null> {
  const res = await extractAudioOnlyWavWithInfo(file, opts);
  return res ? res.blob : null;
}
