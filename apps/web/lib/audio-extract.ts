/**
 * Browser-side audio-only extractor (plan §8.4).
 * Decodes media locally and downsamples to 16 kHz mono 16-bit PCM WAV with zero
 * external CDN downloads (100% compatible with strict `'self'` CSP).
 * Falls back cleanly to full-video upload when a browser cannot decode the audio.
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

export async function extractAudioOnlyWav(file: File): Promise<Blob | null> {
  if (typeof window === "undefined") return null;
  const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx || typeof OfflineAudioContext === "undefined") return null;

  // Guard against allocating excessive ArrayBuffers for giant videos in-browser
  if (file.size > 350 * 1024 * 1024) return null;

  const ctx = new AudioCtx();
  try {
    const buf = await file.arrayBuffer();
    const decoded = await ctx.decodeAudioData(buf);
    const targetRate = 16_000;
    const frameCount = Math.max(1, Math.ceil(decoded.duration * targetRate));
    const offline = new OfflineAudioContext(1, frameCount, targetRate);
    const src = offline.createBufferSource();
    src.buffer = decoded;
    src.connect(offline.destination);
    src.start(0);
    const rendered = await offline.startRendering();
    const wavBytes = encodeWavPcm16(rendered.getChannelData(0), targetRate);
    const copy = new Uint8Array(wavBytes.byteLength);
    copy.set(wavBytes);
    return new Blob([copy.buffer], { type: "audio/wav" });
  } catch {
    return null;
  } finally {
    await ctx.close().catch(() => {});
  }
}
