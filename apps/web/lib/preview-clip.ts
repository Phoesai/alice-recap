import type { Look } from "@alice/core/look";

export type BrowserPreviewClipResult = {
  url: string;
  blob: Blob;
  durationSec: number;
};

export function revokePreviewClipUrl(url: string | null | undefined): void {
  if (url && typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
    try {
      URL.revokeObjectURL(url);
    } catch {
      // ignore
    }
  }
}

export function resolvePreviewDimensions(
  aspectRatio: Look["aspectRatio"],
  srcWidth: number,
  srcHeight: number,
  maxHeight = 480,
): { width: number; height: number } {
  const safeW = Math.max(2, srcWidth || 854);
  const safeH = Math.max(2, srcHeight || 480);

  let targetW = safeW;
  let targetH = safeH;

  if (aspectRatio === "9:16") {
    targetH = maxHeight;
    targetW = Math.round((maxHeight * 9) / 16);
  } else if (aspectRatio === "16:9") {
    targetH = maxHeight;
    targetW = Math.round((maxHeight * 16) / 9);
  } else if (aspectRatio === "1:1") {
    targetH = maxHeight;
    targetW = maxHeight;
  } else if (safeH > maxHeight) {
    targetH = maxHeight;
    targetW = Math.round((safeW * maxHeight) / safeH);
  }

  return {
    width: targetW % 2 === 0 ? targetW : targetW + 1,
    height: targetH % 2 === 0 ? targetH : targetH + 1,
  };
}

export async function generateBrowserPreviewClip(opts: {
  file: File;
  look: Look;
  startSec?: number;
  durationSec?: number;
  onProgress?: (pct: number) => void;
  signal?: AbortSignal;
}): Promise<BrowserPreviewClipResult> {
  if (typeof document === "undefined" || typeof MediaRecorder === "undefined") {
    throw new Error("Browser MediaRecorder is unavailable in this environment.");
  }

  const startSec = Math.max(0, opts.startSec ?? 0);
  const targetDuration = Math.min(8, Math.max(1, opts.durationSec ?? 8));
  const sourceUrl = URL.createObjectURL(opts.file);
  const video = document.createElement("video");
  video.src = sourceUrl;
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";

  try {
    await new Promise<void>((resolve, reject) => {
      video.onloadedmetadata = () => resolve();
      video.onerror = () => reject(new Error("Failed to load video metadata for preview."));
    });

    if (opts.signal?.aborted) {
      throw new DOMException("Preview aborted", "AbortError");
    }

    const totalDur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : targetDuration;
    const clampedStart = Math.min(startSec, Math.max(0, totalDur - 1));
    const clipDur = Math.min(targetDuration, Math.max(1, totalDur - clampedStart));

    const { width, height } = resolvePreviewDimensions(
      opts.look.aspectRatio,
      video.videoWidth,
      video.videoHeight,
      480,
    );

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Could not acquire 2D canvas context.");

    const stream = canvas.captureStream(24);
    const mimeType = MediaRecorder.isTypeSupported("video/webm;codecs=vp8")
      ? "video/webm;codecs=vp8"
      : "video/webm";
    const recorder = new MediaRecorder(stream, {
      mimeType,
      videoBitsPerSecond: 1_200_000,
    });

    const chunks: BlobPart[] = [];
    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) chunks.push(ev.data);
    };

    const stopped = new Promise<Blob>((resolve) => {
      recorder.onstop = () => {
        resolve(new Blob(chunks, { type: mimeType }));
      };
    });

    video.currentTime = clampedStart;
    await new Promise<void>((resolve) => {
      video.onseeked = () => resolve();
    });

    recorder.start(250);
    await video.play();

    const startedAt = performance.now();
    const renderFrame = () => {
      if (opts.signal?.aborted) {
        recorder.stop();
        video.pause();
        return;
      }

      const elapsed = (performance.now() - startedAt) / 1000;
      opts.onProgress?.(Math.min(98, Math.round((elapsed / clipDur) * 100)));

      ctx.fillStyle = "#000000";
      ctx.fillRect(0, 0, width, height);

      // Draw video frame (cover/contain)
      const vW = video.videoWidth || width;
      const vH = video.videoHeight || height;
      const scale = Math.max(width / vW, height / vH);
      const drawW = vW * scale;
      const drawH = vH * scale;
      const drawX = (width - drawW) / 2;
      const drawY = (height - drawH) / 2;
      ctx.drawImage(video, drawX, drawY, drawW, drawH);

      // Source subtitle blur band
      if (opts.look.blurSourceSubs) {
        const blurY = ((opts.look.blurBandY ?? 78) / 100) * height;
        const blurH = ((opts.look.blurBandHeight ?? 18) / 100) * height;
        ctx.save();
        ctx.fillStyle = "rgba(15, 18, 26, 0.72)";
        ctx.fillRect(0, blurY, width, blurH);
        ctx.restore();
      }

      // Sample Burmese subtitle
      const subY =
        typeof opts.look.subtitleYPercent === "number"
          ? (opts.look.subtitleYPercent / 100) * height
          : opts.look.position === "top"
            ? height * 0.14
            : opts.look.position === "center"
              ? height * 0.5
              : height * 0.82;
      const fontSize = Math.max(14, Math.min(26, Math.round((opts.look.fontSize ?? 22) * 0.65)));
      ctx.save();
      ctx.font = `600 ${fontSize}px "Pyidaungsu", "Noto Sans Myanmar", sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      const sampleText = "မြန်မာစာတန်း နမူနာ — 8s Look Preview";
      if (opts.look.captionBox) {
        const metrics = ctx.measureText(sampleText);
        ctx.fillStyle = "rgba(0, 0, 0, 0.65)";
        ctx.fillRect(
          width / 2 - metrics.width / 2 - 10,
          subY - fontSize * 0.8,
          metrics.width + 20,
          fontSize * 1.6,
        );
      }
      ctx.lineWidth = 3;
      ctx.strokeStyle = opts.look.outlineColor || "#000000";
      ctx.strokeText(sampleText, width / 2, subY);
      ctx.fillStyle = opts.look.fontColor || "#FFFFFF";
      ctx.fillText(sampleText, width / 2, subY);
      ctx.restore();

      if (elapsed >= clipDur || video.ended) {
        video.pause();
        recorder.stop();
        return;
      }
      requestAnimationFrame(renderFrame);
    };

    requestAnimationFrame(renderFrame);
    const blob = await stopped;
    opts.onProgress?.(100);
    return {
      url: URL.createObjectURL(blob),
      blob,
      durationSec: clipDur,
    };
  } finally {
    URL.revokeObjectURL(sourceUrl);
  }
}
