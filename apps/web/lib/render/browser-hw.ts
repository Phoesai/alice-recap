import { ApiError } from "@alice/core/errors";
import type { Look } from "@alice/core/look";
import type { TranscriptSegment } from "@alice/core/pipeline";
import { resolveFontFamily } from "@alice/core/render";
import { muxMp4, type EncodedVideoSample } from "./mp4-muxer-lite";

export type BrowserRenderInput = {
  videoUrl: string;
  audioUrl: string | null;
  segments: TranscriptSegment[];
  look: Look;
  width: number;
  height: number;
  durationSeconds: number;
  onProgress?: (pct: number, detail: string) => void;
  signal?: AbortSignal;
};

export type BrowserRenderResult = {
  blob: Blob;
  thumbBase64: string;
  durationSeconds: number;
  engine: "browser-hw" | "browser-wasm";
};

/**
 * v1.0 Gate: Client-side WebCodecs rendering is disabled by default because
 * `renderWithBrowserWebCodecs` only encodes video frames (mp4-muxer-lite has no
 * audio track muxed from `input.audioUrl`, dropping narration/original audio).
 * Preserved intact for v1.2+ behind `NEXT_PUBLIC_ENABLE_EXPERIMENTAL_BROWSER_RENDER === "true"`.
 */
function isExperimentalBrowserRenderEnabled(): boolean {
  return process.env.NEXT_PUBLIC_ENABLE_EXPERIMENTAL_BROWSER_RENDER === "true";
}

export async function isWebCodecsSupported(width: number, height: number): Promise<boolean> {
  if (!isExperimentalBrowserRenderEnabled()) return false;
  if (typeof window === "undefined") return false;
  if (typeof VideoEncoder !== "function" || typeof VideoFrame !== "function") return false;

  try {
    const res = await VideoEncoder.isConfigSupported({
      codec: "avc1.42001f",
      width,
      height,
      bitrate: 2_500_000,
      framerate: 30,
      hardwareAcceleration: "prefer-hardware",
    });
    if (res.supported) return true;

    const swFallback = await VideoEncoder.isConfigSupported({
      codec: "avc1.42001f",
      width,
      height,
      bitrate: 2_000_000,
      framerate: 30,
    });
    return Boolean(swFallback.supported);
  } catch {
    return false;
  }
}

async function waitWhileTabHidden(signal?: AbortSignal): Promise<void> {
  if (typeof document === "undefined" || document.visibilityState !== "hidden") return;
  await new Promise<void>((resolve, reject) => {
    const onVis = () => {
      if (document.visibilityState !== "hidden") {
        cleanup();
        resolve();
      }
    };
    const onAbort = () => {
      cleanup();
      reject(new DOMException("Aborted", "AbortError"));
    };
    const cleanup = () => {
      document.removeEventListener("visibilitychange", onVis);
      signal?.removeEventListener("abort", onAbort);
    };
    document.addEventListener("visibilitychange", onVis);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function drawCaptionFrame(
  ctx: CanvasRenderingContext2D,
  text: string,
  width: number,
  height: number,
  look: Look,
) {
  if (look.watermark) {
    ctx.save();
    ctx.font = "600 18px sans-serif";
    ctx.fillStyle = "rgba(255,255,255,0.68)";
    ctx.textAlign = "right";
    ctx.fillText("ALICE Recap", width - 24, 38);
    ctx.restore();
  }

  if (!text.trim()) return;
  const fontFamily = resolveFontFamily(look.fontId);
  const px = Math.round((height / 720) * 32 * (look.captionStyle.size / 100));
  ctx.save();
  ctx.font = `700 ${px}px "${fontFamily}", "Noto Sans Myanmar", "Noto Sans Thai", sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  const y =
    look.captionStyle.position === "top"
      ? height * 0.14
      : look.captionStyle.position === "middle"
        ? height * 0.5
        : height * 0.84;

  const formatted = look.captionStyle.uppercase ? text.toUpperCase() : text;
  const lines = formatted.split("\n").slice(0, look.captionStyle.maxLines);
  lines.forEach((line, idx) => {
    const lineY = y + idx * (px * 1.25);
    if (look.captionStyle.strokeWidth > 0) {
      ctx.lineWidth = Math.max(2, look.captionStyle.strokeWidth * 1.5);
      ctx.strokeStyle = look.captionStyle.strokeColor;
      ctx.strokeText(line, width / 2, lineY, width - 48);
    }
    ctx.fillStyle = look.captionStyle.color;
    ctx.fillText(line, width / 2, lineY, width - 48);
  });
  ctx.restore();
}

export async function renderWithBrowserWebCodecs(
  input: BrowserRenderInput,
): Promise<BrowserRenderResult> {
  if (!isExperimentalBrowserRenderEnabled()) {
    throw new ApiError(
      "RENDER_UNSUPPORTED_BROWSER",
      "Experimental browser WebCodecs rendering is disabled for v1.0",
    );
  }
  const supported = await isWebCodecsSupported(input.width, input.height);
  if (!supported) {
    throw new ApiError("RENDER_UNSUPPORTED_BROWSER", "WebCodecs H.264 encoder unavailable");
  }

  const video = document.createElement("video");
  video.crossOrigin = "anonymous";
  video.muted = true;
  video.playsInline = true;
  video.src = input.videoUrl;

  await new Promise<void>((resolve, reject) => {
    const onReady = () => {
      cleanup();
      resolve();
    };
    const onErr = () => {
      cleanup();
      reject(new ApiError("RENDER_UNSUPPORTED_BROWSER", "Could not load source video in browser"));
    };
    const cleanup = () => {
      video.removeEventListener("loadeddata", onReady);
      video.removeEventListener("error", onErr);
    };
    video.addEventListener("loadeddata", onReady, { once: true });
    video.addEventListener("error", onErr, { once: true });
  });

  const canvas = document.createElement("canvas");
  canvas.width = input.width;
  canvas.height = input.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new ApiError("RENDER_UNSUPPORTED_BROWSER", "2D Canvas context unavailable");
  }

  const fps = 24;
  const totalSec = Math.max(1, Math.min(input.durationSeconds, video.duration || input.durationSeconds));
  const totalFrames = Math.max(24, Math.min(7200, Math.round(totalSec * fps)));
  const frameDurUs = Math.round(1_000_000 / fps);

  const encodedVideo: EncodedVideoSample[] = [];
  let encoderError: unknown = null;

  const encoder = new VideoEncoder({
    output: (chunk, meta) => {
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      const avcDesc = meta?.decoderConfig?.description
        ? new Uint8Array(meta.decoderConfig.description as ArrayBuffer)
        : undefined;
      encodedVideo.push({
        data,
        timestampUs: chunk.timestamp,
        durationUs: chunk.duration ?? frameDurUs,
        isKeyframe: chunk.type === "key",
        avcConfig: avcDesc,
      });
    },
    error: (err) => {
      encoderError = err;
    },
  });

  encoder.configure({
    codec: "avc1.42001f",
    width: input.width,
    height: input.height,
    bitrate: 2_200_000,
    framerate: fps,
    hardwareAcceleration: "prefer-hardware",
  });

  let thumbBase64 = "";

  try {
    for (let i = 0; i < totalFrames; i += 1) {
      if (input.signal?.aborted) throw new DOMException("Cancelled", "AbortError");
      if (encoderError) throw new ApiError("RENDER_OOM", "Browser hardware encoder error");
      await waitWhileTabHidden(input.signal);

      const t = i / fps;
      if (Number.isFinite(video.duration) && video.duration > 0) {
        video.currentTime = Math.min(video.duration - 0.01, t % video.duration);
        await new Promise<void>((r) => {
          video.addEventListener("seeked", () => r(), { once: true });
          setTimeout(r, 80);
        });
      }

      ctx.fillStyle = "#000000";
      ctx.fillRect(0, 0, input.width, input.height);

      const vw = video.videoWidth || input.width;
      const vh = video.videoHeight || input.height;
      const scale = Math.max(input.width / vw, input.height / vh);
      const dw = vw * scale;
      const dh = vh * scale;
      ctx.drawImage(video, (input.width - dw) / 2, (input.height - dh) / 2, dw, dh);

      const activeSeg = input.segments.find((s) => t >= s.start && t <= s.end);
      const caption = activeSeg ? activeSeg.translated ?? activeSeg.text : "";
      drawCaptionFrame(ctx, caption, input.width, input.height, input.look);

      if (i === Math.min(12, Math.floor(totalFrames / 4))) {
        thumbBase64 = canvas.toDataURL("image/jpeg", 0.85);
      }

      const frame = new VideoFrame(canvas, { timestamp: i * frameDurUs, duration: frameDurUs });
      try {
        encoder.encode(frame, { keyFrame: i % (fps * 2) === 0 });
      } finally {
        frame.close();
      }

      if (encoder.encodeQueueSize > 8) {
        await encoder.flush();
      }
      if (i % 12 === 0) {
        input.onProgress?.(Math.round((i / totalFrames) * 85), `Encoding frame ${i}/${totalFrames}`);
      }
    }

    await encoder.flush();
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    if (err instanceof ApiError) throw err;
    const msg = err instanceof Error ? err.message : "Browser encode error";
    if (msg.toLowerCase().includes("memory") || msg.toLowerCase().includes("quota")) {
      throw new ApiError("RENDER_OOM", "Browser ran out of memory during rendering");
    }
    throw new ApiError("RENDER_UNSUPPORTED_BROWSER", msg);
  } finally {
    if (encoder.state !== "closed") encoder.close();
    video.src = "";
  }

  input.onProgress?.(92, "Muxing MP4 container");
  const mp4Bytes = muxMp4({
    width: input.width,
    height: input.height,
    videoSamples: encodedVideo,
  });

  return {
    blob: new Blob([mp4Bytes.buffer as ArrayBuffer], { type: "video/mp4" }),
    thumbBase64,
    durationSeconds: totalSec,
    engine: "browser-hw",
  };
}
