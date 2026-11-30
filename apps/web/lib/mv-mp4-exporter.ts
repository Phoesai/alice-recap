import { ArrayBufferTarget, Muxer } from "mp4-muxer";
import { analyzePcmAudio, extractChannelsFromAudioBuffer } from "./mv-audio-dsp";
import { applyFreeBeatProtectionOffline } from "./mv-freebeat-dsp";
import { drawMusicVideoFrame, type MvBackdropCache } from "./mv-renderer";
import {
  MV_DIMENSIONS,
  type MvAudioAnalysis,
  type MvBeatCreditConfig,
  type MvExportProgress,
  type MvRenderConfig,
  type MvTrackMeta,
} from "./mv-types";

export interface MvExportParams {
  audioBuffer: AudioBuffer;
  analysis: MvAudioAnalysis;
  meta: MvTrackMeta;
  config: MvRenderConfig;
  coverImage?: CanvasImageSource | null;
  pixelBackdropImage?: CanvasImageSource | null;
  voiceTagBuffer?: AudioBuffer | null;
  beatCredit?: MvBeatCreditConfig;
  signal?: AbortSignal;
  onProgress?: (progress: MvExportProgress) => void;
}

export interface MvExportResult {
  blob: Blob;
  mimeType: string;
  extension: "mp4" | "webm";
  encoderName: "webcodecs" | "mediarecorder";
  durationSec: number;
  width: number;
  height: number;
}

const SOFT_LIMIT_THRESHOLD = 0.89125; // -1.0 dBFS ceiling

/**
 * Pure gain + transparent soft-clip limiter helper for -14 LUFS browser mastering.
 */
export function applySoftLimitedGain(
  channels: readonly Float32Array[],
  gainDb: number,
): Float32Array[] {
  const linearGain = Math.pow(10, gainDb / 20);
  return channels.map((ch) => {
    const out = new Float32Array(ch.length);
    for (let i = 0; i < ch.length; i++) {
      const scaled = ch[i]! * linearGain;
      const absVal = Math.abs(scaled);
      if (absVal <= SOFT_LIMIT_THRESHOLD) {
        out[i] = scaled;
      } else {
        // Smooth tanh knee between -1.0 dBFS and -0.1 dBFS
        const excess = absVal - SOFT_LIMIT_THRESHOLD;
        const head = 0.94406 - SOFT_LIMIT_THRESHOLD; // -0.5 dBFS hard ceiling even under 4x True Peak
        const compressed = SOFT_LIMIT_THRESHOLD + head * Math.tanh(excess / head);
        out[i] = scaled >= 0 ? compressed : -compressed;
      }
    }
    return out;
  });
}

async function resolveVideoCodec(
  width: number,
  height: number,
  fps: number,
  bitrate: number,
): Promise<VideoEncoderConfig | null> {
  if (typeof VideoEncoder !== "function" || typeof VideoFrame !== "function") {
    return null;
  }
  const candidates = ["avc1.640028", "avc1.4d0028", "avc1.420028", "avc1.42001f"];
  for (const codec of candidates) {
    try {
      const cfg: VideoEncoderConfig = {
        codec,
        width,
        height,
        bitrate,
        framerate: fps,
        hardwareAcceleration: "prefer-hardware",
      };
      const support = await VideoEncoder.isConfigSupported(cfg);
      if (support.supported) return cfg;

      const swCfg: VideoEncoderConfig = {
        codec,
        width,
        height,
        bitrate,
        framerate: fps,
      };
      const swSupport = await VideoEncoder.isConfigSupported(swCfg);
      if (swSupport.supported) return swCfg;
    } catch {
      // try next H.264 profile
    }
  }
  return null;
}

async function resolveAudioCodec(
  preferredSampleRate: number,
  bitrate: number,
): Promise<AudioEncoderConfig | null> {
  if (typeof AudioEncoder !== "function" || typeof AudioData !== "function") {
    return null;
  }
  const rates = Array.from(new Set([preferredSampleRate, 48_000, 44_100])).filter(
    (r) => r >= 44_100 && r <= 48_000,
  );
  for (const sampleRate of rates) {
    try {
      const cfg: AudioEncoderConfig = {
        codec: "mp4a.40.2",
        sampleRate,
        numberOfChannels: 2,
        bitrate,
      };
      const support = await AudioEncoder.isConfigSupported(cfg);
      if (support.supported) return cfg;
    } catch {
      // try next sample rate
    }
  }
  return null;
}

export async function isMvWebCodecsSupported(
  width: number,
  height: number,
  fps = 30,
): Promise<boolean> {
  if (typeof window === "undefined") return false;
  const [vCfg, aCfg] = await Promise.all([
    resolveVideoCodec(width, height, fps, 8_000_000),
    resolveAudioCodec(48_000, 192_000),
  ]);
  return Boolean(vCfg && aCfg);
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException("Export cancelled", "AbortError");
  }
}

function createExportCanvas(
  width: number,
  height: number,
): OffscreenCanvas | HTMLCanvasElement {
  if (typeof OffscreenCanvas === "function") {
    return new OffscreenCanvas(width, height);
  }
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

async function resampleToStereo(
  audioBuffer: AudioBuffer,
  targetSampleRate: number,
): Promise<[Float32Array, Float32Array]> {
  const leftIn = audioBuffer.getChannelData(0);
  const rightIn =
    audioBuffer.numberOfChannels > 1 ? audioBuffer.getChannelData(1) : leftIn;

  if (audioBuffer.sampleRate === targetSampleRate) {
    return [new Float32Array(leftIn), new Float32Array(rightIn)];
  }

  const outLength = Math.max(
    1,
    Math.round((audioBuffer.length * targetSampleRate) / audioBuffer.sampleRate),
  );
  const offline = new OfflineAudioContext(2, outLength, targetSampleRate);
  const srcBuffer = offline.createBuffer(2, audioBuffer.length, audioBuffer.sampleRate);
  srcBuffer.copyToChannel(new Float32Array(leftIn), 0);
  srcBuffer.copyToChannel(new Float32Array(rightIn), 1);

  const src = offline.createBufferSource();
  src.buffer = srcBuffer;
  src.connect(offline.destination);
  src.start(0);
  const rendered = await offline.startRendering();
  return [
    new Float32Array(rendered.getChannelData(0)),
    new Float32Array(rendered.getChannelData(1)),
  ];
}

async function exportWithWebCodecs(params: MvExportParams): Promise<MvExportResult> {
  const {
    audioBuffer,
    analysis,
    meta,
    config,
    coverImage,
    pixelBackdropImage,
    signal,
    onProgress,
  } = params;
  const dim = MV_DIMENSIONS[config.aspectRatio];
  const width = dim.width;
  const height = dim.height;
  const fps = config.fps || 30;
  const videoBitrate = config.videoBitrate || 8_000_000;
  const audioBitrate = config.audioBitrate || 192_000;
  const startedAt = performance.now();

  const videoCfg = await resolveVideoCodec(width, height, fps, videoBitrate);
  const audioCfg = await resolveAudioCodec(audioBuffer.sampleRate, audioBitrate);
  if (!videoCfg || !audioCfg) {
    throw new Error("WebCodecs H.264/AAC encoding is unavailable in this browser.");
  }

  throwIfAborted(signal);
  const durationSec = Math.max(0.5, audioBuffer.duration || analysis.durationSec);
  const totalFrames = Math.max(1, Math.ceil(durationSec * fps));

  onProgress?.({
    phase: "preparing",
    encodedFrames: 0,
    totalFrames,
    percent: 1,
    elapsedMs: 0,
    estimatedRemainingMs: null,
    encoderName: "webcodecs",
  });

  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    video: {
      codec: "avc",
      width,
      height,
      frameRate: fps,
    },
    audio: {
      codec: "aac",
      numberOfChannels: 2,
      sampleRate: audioCfg.sampleRate,
    },
    fastStart: "in-memory",
    firstTimestampBehavior: "offset",
  });

  let encoderError: Error | null = null;

  const videoEncoder = new VideoEncoder({
    output: (chunk, chunkMeta) => {
      muxer.addVideoChunk(chunk, chunkMeta);
    },
    error: (err) => {
      encoderError = err instanceof Error ? err : new Error(String(err));
    },
  });

  const audioEncoder = new AudioEncoder({
    output: (chunk, chunkMeta) => {
      muxer.addAudioChunk(chunk, chunkMeta);
    },
    error: (err) => {
      encoderError = err instanceof Error ? err : new Error(String(err));
    },
  });

  try {
    videoEncoder.configure(videoCfg);
    audioEncoder.configure(audioCfg);

    // Step 1: Prepare & encode AAC audio deterministically (with optional -14 LUFS gain + limiter)
    let stereo = await resampleToStereo(audioBuffer, audioCfg.sampleRate);
    if (config.normalizeToMinus14Lufs && Math.abs(analysis.gainDbForMinus14) > 0.05) {
      const mastered = applySoftLimitedGain(stereo, analysis.gainDbForMinus14);
      stereo = [mastered[0]!, mastered[1]!];
    }

    const audioChunkFrames = 4096;
    const totalSamples = stereo[0].length;

    onProgress?.({
      phase: "encoding-audio",
      encodedFrames: 0,
      totalFrames,
      percent: 5,
      elapsedMs: performance.now() - startedAt,
      estimatedRemainingMs: null,
      encoderName: "webcodecs",
    });

    for (let offset = 0; offset < totalSamples; offset += audioChunkFrames) {
      throwIfAborted(signal);
      if (encoderError) throw encoderError;

      const count = Math.min(audioChunkFrames, totalSamples - offset);
      const planar = new Float32Array(count * 2);
      planar.set(stereo[0].subarray(offset, offset + count), 0);
      planar.set(stereo[1].subarray(offset, offset + count), count);

      const timestampUs = Math.round((offset / audioCfg.sampleRate) * 1_000_000);
      const audioData = new AudioData({
        format: "f32-planar",
        sampleRate: audioCfg.sampleRate,
        numberOfFrames: count,
        numberOfChannels: 2,
        timestamp: timestampUs,
        data: planar,
      });
      audioEncoder.encode(audioData);
      audioData.close();

      while (audioEncoder.encodeQueueSize > 12) {
        throwIfAborted(signal);
        await new Promise((r) => setTimeout(r, 4));
      }
    }

    await audioEncoder.flush();
    throwIfAborted(signal);
    if (encoderError) throw encoderError;

    // Step 2: Deterministic frame-by-frame OffscreenCanvas H.264 encoding (immune to background throttling)
    const canvas = createExportCanvas(width, height);
    const ctx = canvas.getContext("2d", { alpha: false }) as
      | CanvasRenderingContext2D
      | OffscreenCanvasRenderingContext2D
      | null;
    if (!ctx) {
      throw new Error("Could not acquire 2D canvas context for video export.");
    }

    const backdropCache: MvBackdropCache = {
      key: "",
      canvas: createExportCanvas(width, height),
    };
    const frameDurationUs = Math.round(1_000_000 / fps);
    const keyframeInterval = fps * 2;

    for (let frameIdx = 0; frameIdx < totalFrames; frameIdx++) {
      throwIfAborted(signal);
      if (encoderError) throw encoderError;

      const t = frameIdx / fps;
      drawMusicVideoFrame(
        ctx,
        {
          width,
          height,
          meta,
          config,
          analysis,
          coverImage,
          pixelBackdropImage,
          backdropCache,
        },
        t,
      );

      const timestampUs = Math.round(t * 1_000_000);
      const videoFrame = new VideoFrame(canvas as CanvasImageSource, {
        timestamp: timestampUs,
        duration: frameDurationUs,
      });
      videoEncoder.encode(videoFrame, {
        keyFrame: frameIdx % keyframeInterval === 0,
      });
      videoFrame.close();

      while (videoEncoder.encodeQueueSize > 8) {
        throwIfAborted(signal);
        await new Promise((r) => setTimeout(r, 4));
      }

      if (frameIdx % 10 === 0 || frameIdx === totalFrames - 1) {
        const elapsedMs = performance.now() - startedAt;
        const encoded = frameIdx + 1;
        const pct = Math.min(96, Math.round(8 + (encoded / totalFrames) * 88));
        const msPerFrame = elapsedMs / Math.max(1, encoded);
        onProgress?.({
          phase: "encoding-video",
          encodedFrames: encoded,
          totalFrames,
          percent: pct,
          elapsedMs,
          estimatedRemainingMs: Math.round((totalFrames - encoded) * msPerFrame),
          encoderName: "webcodecs",
        });
        await new Promise((r) => setTimeout(r, 0));
      }
    }

    onProgress?.({
      phase: "muxing",
      encodedFrames: totalFrames,
      totalFrames,
      percent: 98,
      elapsedMs: performance.now() - startedAt,
      estimatedRemainingMs: 250,
      encoderName: "webcodecs",
    });

    await videoEncoder.flush();
    throwIfAborted(signal);
    if (encoderError) throw encoderError;

    muxer.finalize();
    const blob = new Blob([target.buffer], { type: "video/mp4" });

    onProgress?.({
      phase: "done",
      encodedFrames: totalFrames,
      totalFrames,
      percent: 100,
      elapsedMs: performance.now() - startedAt,
      estimatedRemainingMs: 0,
      encoderName: "webcodecs",
    });

    return {
      blob,
      mimeType: "video/mp4",
      extension: "mp4",
      encoderName: "webcodecs",
      durationSec,
      width,
      height,
    };
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      onProgress?.({
        phase: "cancelled",
        encodedFrames: 0,
        totalFrames,
        percent: 0,
        elapsedMs: performance.now() - startedAt,
        estimatedRemainingMs: null,
        encoderName: "webcodecs",
      });
    }
    throw err;
  } finally {
    try {
      if (videoEncoder.state !== "closed") videoEncoder.close();
    } catch {
      // ignore close errors
    }
    try {
      if (audioEncoder.state !== "closed") audioEncoder.close();
    } catch {
      // ignore close errors
    }
  }
}

async function exportWithMediaRecorder(params: MvExportParams): Promise<MvExportResult> {
  const {
    audioBuffer,
    analysis,
    meta,
    config,
    coverImage,
    pixelBackdropImage,
    signal,
    onProgress,
  } = params;
  if (typeof window === "undefined" || typeof MediaRecorder !== "function") {
    throw new Error("Neither WebCodecs nor MediaRecorder is supported in this browser.");
  }

  throwIfAborted(signal);
  const dim = MV_DIMENSIONS[config.aspectRatio];
  const width = dim.width;
  const height = dim.height;
  const fps = config.fps || 30;
  const durationSec = Math.max(0.5, audioBuffer.duration || analysis.durationSec);
  const totalFrames = Math.max(1, Math.ceil(durationSec * fps));
  const startedAt = performance.now();

  const preferredMimes = [
    "video/mp4;codecs=avc1.640028,mp4a.40.2",
    "video/mp4",
    "video/webm;codecs=vp9,opus",
    "video/webm;codecs=vp8,opus",
    "video/webm",
  ];
  const mimeType =
    preferredMimes.find((m) => MediaRecorder.isTypeSupported(m)) || "video/webm";
  const extension: "mp4" | "webm" = mimeType.includes("mp4") ? "mp4" : "webm";

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) throw new Error("Canvas 2D context unavailable.");

  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) throw new Error("AudioContext unavailable for MediaRecorder fallback.");

  const audioCtx = new AudioCtx({ sampleRate: audioBuffer.sampleRate });
  const dest = audioCtx.createMediaStreamDestination();
  const src = audioCtx.createBufferSource();
  src.buffer = audioBuffer;

  const gainNode = audioCtx.createGain();
  if (config.normalizeToMinus14Lufs && Math.abs(analysis.gainDbForMinus14) > 0.05) {
    gainNode.gain.value = Math.pow(10, analysis.gainDbForMinus14 / 20);
  }
  const limiter = audioCtx.createDynamicsCompressor();
  limiter.threshold.value = -1.2;
  limiter.knee.value = 0;
  limiter.ratio.value = 20;
  limiter.attack.value = 0.001;
  limiter.release.value = 0.05;

  src.connect(gainNode);
  gainNode.connect(limiter);
  limiter.connect(dest);

  const canvasStream = canvas.captureStream(fps);
  const combinedStream = new MediaStream([
    ...canvasStream.getVideoTracks(),
    ...dest.stream.getAudioTracks(),
  ]);

  const chunks: BlobPart[] = [];
  const recorder = new MediaRecorder(combinedStream, {
    mimeType,
    videoBitsPerSecond: config.videoBitrate || 8_000_000,
    audioBitsPerSecond: config.audioBitrate || 192_000,
  });

  const backdropCache: MvBackdropCache = {
    key: "",
    canvas: createExportCanvas(width, height),
  };

  let rafId = 0;
  let aborted = false;

  try {
    const resultBlob = await new Promise<Blob>((resolve, reject) => {
      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunks.push(ev.data);
      };
      recorder.onerror = () => reject(new Error("MediaRecorder encoding failed."));
      recorder.onstop = () => {
        if (aborted) {
          reject(new DOMException("Export cancelled", "AbortError"));
        } else {
          resolve(new Blob(chunks, { type: mimeType }));
        }
      };

      const onAbort = () => {
        aborted = true;
        cancelAnimationFrame(rafId);
        try {
          src.stop();
        } catch {
          // ignore
        }
        if (recorder.state !== "inactive") recorder.stop();
      };
      signal?.addEventListener("abort", onAbort, { once: true });

      const playStartCtxTime = audioCtx.currentTime + 0.05;
      recorder.start(250);
      src.start(playStartCtxTime);

      const renderLoop = () => {
        if (aborted) return;
        const elapsed = Math.max(0, audioCtx.currentTime - playStartCtxTime);
        drawMusicVideoFrame(
          ctx,
          {
            width,
            height,
            meta,
            config,
            analysis,
            coverImage,
            pixelBackdropImage,
            backdropCache,
          },
          elapsed,
        );
        const encodedFrames = Math.min(totalFrames, Math.floor(elapsed * fps));
        onProgress?.({
          phase: "encoding-video",
          encodedFrames,
          totalFrames,
          percent: Math.min(98, Math.round((elapsed / durationSec) * 98)),
          elapsedMs: performance.now() - startedAt,
          estimatedRemainingMs: Math.max(0, Math.round((durationSec - elapsed) * 1000)),
          encoderName: "mediarecorder",
        });

        if (elapsed >= durationSec) {
          signal?.removeEventListener("abort", onAbort);
          if (recorder.state !== "inactive") recorder.stop();
          return;
        }
        rafId = requestAnimationFrame(renderLoop);
      };
      rafId = requestAnimationFrame(renderLoop);
    });

    onProgress?.({
      phase: "done",
      encodedFrames: totalFrames,
      totalFrames,
      percent: 100,
      elapsedMs: performance.now() - startedAt,
      estimatedRemainingMs: 0,
      encoderName: "mediarecorder",
    });

    return {
      blob: resultBlob,
      mimeType,
      extension,
      encoderName: "mediarecorder",
      durationSec,
      width,
      height,
    };
  } finally {
    cancelAnimationFrame(rafId);
    for (const track of combinedStream.getTracks()) track.stop();
    await audioCtx.close().catch(() => undefined);
  }
}

export async function exportMusicVideo(params: MvExportParams): Promise<MvExportResult> {
  let activeParams = params;
  if (
    params.beatCredit &&
    (Boolean(params.voiceTagBuffer) || Math.abs(params.beatCredit.playbackRate - 1.0) >= 1e-5)
  ) {
    const processed = await applyFreeBeatProtectionOffline({
      audioBuffer: params.audioBuffer,
      voiceTagBuffer: params.voiceTagBuffer,
      beatCredit: params.beatCredit,
      lyrics: params.config.lyrics,
    });
    const updatedAnalysis =
      processed.audioBuffer !== params.audioBuffer
        ? analyzePcmAudio(extractChannelsFromAudioBuffer(processed.audioBuffer), {
            fps: params.config.fps,
          })
        : params.analysis;
    activeParams = {
      ...params,
      audioBuffer: processed.audioBuffer,
      analysis: updatedAnalysis,
      meta: {
        ...params.meta,
        durationSec: processed.audioBuffer.duration,
      },
      config: {
        ...params.config,
        lyrics: processed.lyrics,
      },
    };
  }

  const dim = MV_DIMENSIONS[activeParams.config.aspectRatio];
  const webCodecsOk = await isMvWebCodecsSupported(dim.width, dim.height, activeParams.config.fps);
  if (webCodecsOk) {
    return exportWithWebCodecs(activeParams);
  }
  return exportWithMediaRecorder(activeParams);
}
