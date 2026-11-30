/**
 * ALICE Recap — Client-side Animated Pixel Loop Exporter ($0 server compute).
 * Includes a zero-dependency GIF89a (NETSCAPE2.0 looping + LZW) encoder and a
 * MediaRecorder WebM loop exporter directly inside the browser.
 */

import { clampPixelLoopSpeed, getMvPixelSceneById, renderPixelArtSceneFrame } from "./mv-pixel-art";
import type {
  MvAudioAnalysis,
  MvFrameEnergy,
  MvPixelMotionPreset,
  MvPixelPaletteId,
  MvPixelSceneId,
} from "./mv-types";

export interface RgbaFrameInput {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
}

function writeUint16LE(buf: number[], value: number): void {
  buf.push(value & 0xff, (value >>> 8) & 0xff);
}

/**
 * Builds a deterministic 256-entry RGB Global Color Table:
 * indices 0..215 = uniform 6x6x6 color cube, 216..255 = grayscale ramp.
 */
function buildUniformGifPalette(): Uint8Array {
  const table = new Uint8Array(256 * 3);
  const steps = [0, 51, 102, 153, 204, 255];
  let offset = 0;
  for (let r = 0; r < 6; r++) {
    for (let g = 0; g < 6; g++) {
      for (let b = 0; b < 6; b++) {
        table[offset++] = steps[r]!;
        table[offset++] = steps[g]!;
        table[offset++] = steps[b]!;
      }
    }
  }
  for (let i = 0; i < 40; i++) {
    const gray = Math.round((i / 39) * 255);
    table[offset++] = gray;
    table[offset++] = gray;
    table[offset++] = gray;
  }
  return table;
}

const GIF_GCT = buildUniformGifPalette();

function quantizeRgbaFrameToIndices(
  rgba: Uint8ClampedArray,
  pixelCount: number,
): Uint8Array {
  const indices = new Uint8Array(pixelCount);
  for (let i = 0; i < pixelCount; i++) {
    const p = i * 4;
    const r = rgba[p] ?? 0;
    const g = rgba[p + 1] ?? 0;
    const b = rgba[p + 2] ?? 0;
    const ri = Math.min(5, Math.floor((r + 25) / 51));
    const gi = Math.min(5, Math.floor((g + 25) / 51));
    const bi = Math.min(5, Math.floor((b + 25) / 51));
    indices[i] = ri * 36 + gi * 6 + bi;
  }
  return indices;
}

/**
 * Standard GIF LZW compressor (8-bit initial symbol table, Clear=256, EOI=257).
 */
function compressLzwIndices(indices: Uint8Array): Uint8Array {
  const minCodeSize = 8;
  const clearCode = 1 << minCodeSize; // 256
  const eoiCode = clearCode + 1; // 257

  const outBytes: number[] = [];
  let bitBuffer = 0;
  let bitCount = 0;

  const emitBits = (code: number, width: number) => {
    bitBuffer |= code << bitCount;
    bitCount += width;
    while (bitCount >= 8) {
      outBytes.push(bitBuffer & 0xff);
      bitBuffer >>>= 8;
      bitCount -= 8;
    }
  };

  let codeSize = minCodeSize + 1; // 9
  let nextCode = eoiCode + 1; // 258
  let dict = new Map<number, number>();

  const resetDict = () => {
    dict = new Map<number, number>();
    codeSize = minCodeSize + 1;
    nextCode = eoiCode + 1;
  };

  emitBits(clearCode, codeSize);

  if (indices.length > 0) {
    let prefix = indices[0]!;
    for (let i = 1; i < indices.length; i++) {
      const sym = indices[i]!;
      const key = (prefix << 8) | sym;
      const hit = dict.get(key);
      if (hit !== undefined) {
        prefix = hit;
      } else {
        emitBits(prefix, codeSize);
        if (nextCode < 4096) {
          dict.set(key, nextCode);
          nextCode++;
          if (nextCode > 1 << codeSize && codeSize < 12) {
            codeSize++;
          }
        } else {
          emitBits(clearCode, codeSize);
          resetDict();
        }
        prefix = sym;
      }
    }
    emitBits(prefix, codeSize);
  }

  emitBits(eoiCode, codeSize);
  if (bitCount > 0) {
    outBytes.push(bitBuffer & 0xff);
  }

  return new Uint8Array(outBytes);
}

/**
 * Encodes RGBA animation frames into a looping GIF89a byte array.
 * Completely pure & deterministic — works in browser & Node tests.
 */
export function encodeGif89aFromRgbaFrames(
  frames: readonly RgbaFrameInput[],
  delayCs = 8,
): Uint8Array {
  if (frames.length === 0) {
    throw new Error("At least one frame is required to encode an animated GIF.");
  }

  const width = Math.max(1, Math.floor(frames[0]!.width));
  const height = Math.max(1, Math.floor(frames[0]!.height));
  const pixelCount = width * height;
  const safeDelayCs = Math.max(2, Math.min(200, Math.round(delayCs)));

  const out: number[] = [];

  // 1. GIF89a Header
  out.push(0x47, 0x49, 0x46, 0x38, 0x39, 0x61); // "GIF89a"

  // 2. Logical Screen Descriptor
  writeUint16LE(out, width);
  writeUint16LE(out, height);
  out.push(0xf7, 0x00, 0x00); // GCT present (bit 7), 8-bit res, 256 colors (size=7)

  // 3. Global Color Table (256 * 3 bytes)
  for (let i = 0; i < GIF_GCT.length; i++) {
    out.push(GIF_GCT[i]!);
  }

  // 4. Netscape 2.0 Infinite Loop Application Extension
  out.push(
    0x21,
    0xff,
    0x0b,
    0x4e,
    0x45,
    0x54,
    0x53,
    0x43,
    0x41,
    0x50,
    0x45,
    0x32,
    0x2e,
    0x30,
    0x03,
    0x01,
    0x00,
    0x00,
    0x00,
  );

  // 5. Frames
  for (const frame of frames) {
    // Graphic Control Extension
    out.push(0x21, 0xf9, 0x04, 0x04);
    writeUint16LE(out, safeDelayCs);
    out.push(0x00, 0x00);

    // Image Descriptor
    out.push(0x2c);
    writeUint16LE(out, 0);
    writeUint16LE(out, 0);
    writeUint16LE(out, width);
    writeUint16LE(out, height);
    out.push(0x00); // Local Color Table = 0

    // LZW Image Data
    out.push(0x08); // minCodeSize = 8
    const indices = quantizeRgbaFrameToIndices(frame.rgba, pixelCount);
    const lzw = compressLzwIndices(indices);
    let pos = 0;
    while (pos < lzw.length) {
      const chunkLen = Math.min(255, lzw.length - pos);
      out.push(chunkLen);
      for (let k = 0; k < chunkLen; k++) {
        out.push(lzw[pos + k]!);
      }
      pos += chunkLen;
    }
    out.push(0x00); // Block terminator
  }

  // 6. GIF Trailer
  out.push(0x3b);
  return new Uint8Array(out);
}

function makeSyntheticLoopFrameEnergy(t: number, analysis?: MvAudioAnalysis | null): MvFrameEnergy {
  if (analysis && analysis.frames.length > 0) {
    const idx = Math.min(
      analysis.frames.length - 1,
      Math.max(0, Math.floor((t % Math.max(0.5, analysis.durationSec)) * analysis.fps)),
    );
    return analysis.frames[idx]!;
  }
  const beatPulse = Math.pow(Math.max(0, Math.sin(t * Math.PI * 2.4)), 2);
  const punchPulse = Math.pow(Math.max(0, Math.sin(t * Math.PI * 4.8 + 0.5)), 2);
  return {
    sub808: 0.28 + beatPulse * 0.65,
    punch: 0.25 + punchPulse * 0.6,
    vocal: 0.35 + Math.abs(Math.sin(t * 3.1)) * 0.45,
    hihat: 0.25 + Math.abs(Math.cos(t * 7.2)) * 0.55,
    rms: 0.42 + beatPulse * 0.35,
    bars: new Array(64).fill(0.3 + beatPulse * 0.4),
  };
}

export interface PixelLoopExportOptions {
  width: number;
  height: number;
  sceneId: MvPixelSceneId;
  motionPreset: MvPixelMotionPreset;
  loopSpeed: number;
  paletteId: MvPixelPaletteId;
  showCrtScanlines: boolean;
  customBackdropImage?: CanvasImageSource | null;
  analysis?: MvAudioAnalysis | null;
  durationSec?: number;
  fps?: number;
}

/**
 * Generates an animated pixel GIF directly in the browser ($0 server compute).
 */
export function exportPixelLoopAnimatedGif(opts: PixelLoopExportOptions): {
  blob: Blob;
  bytes: Uint8Array;
  frameCount: number;
  width: number;
  height: number;
  fileName: string;
} {
  if (typeof document === "undefined") {
    throw new Error("Animated GIF browser export requires a DOM canvas.");
  }

  const width = Math.max(120, Math.min(480, Math.round(opts.width)));
  const height = Math.max(120, Math.min(480, Math.round(opts.height)));
  const fps = Math.max(6, Math.min(20, Math.round(opts.fps ?? 12)));
  const durationSec = Math.max(0.8, Math.min(4, opts.durationSec ?? 1.8));
  const frameCount = Math.max(6, Math.round(durationSec * fps));
  const speed = clampPixelLoopSpeed(opts.loopSpeed);

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) {
    throw new Error("Could not initialize 2D canvas for GIF export.");
  }
  ctx.imageSmoothingEnabled = false;

  const frames: RgbaFrameInput[] = [];
  for (let i = 0; i < frameCount; i++) {
    const t = i / fps;
    ctx.clearRect(0, 0, width, height);
    renderPixelArtSceneFrame(ctx, {
      width,
      height,
      sceneId: opts.sceneId,
      frame: makeSyntheticLoopFrameEnergy(t, opts.analysis),
      t,
      showCrtScanlines: opts.showCrtScanlines,
      motionPreset: opts.motionPreset,
      loopSpeed: speed,
      paletteId: opts.paletteId,
      customBackdropImage: opts.customBackdropImage ?? null,
    });
    const imgData = ctx.getImageData(0, 0, width, height);
    frames.push({ width, height, rgba: imgData.data });
  }

  const delayCs = Math.max(4, Math.round(100 / fps));
  const bytes = encodeGif89aFromRgbaFrames(frames, delayCs);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy.buffer], { type: "image/gif" });
  const sceneSlug = getMvPixelSceneById(opts.sceneId).id;

  return {
    blob,
    bytes,
    frameCount,
    width,
    height,
    fileName: `alice-pixel-${sceneSlug}-${opts.motionPreset}.gif`,
  };
}

/**
 * Generates an animated WebM pixel loop directly via HTMLCanvasElement.captureStream + MediaRecorder.
 */
export async function exportPixelLoopWebm(opts: PixelLoopExportOptions): Promise<{
  blob: Blob;
  fileName: string;
}> {
  if (typeof document === "undefined" || typeof MediaRecorder === "undefined") {
    throw new Error("WebM loop recording requires a browser supporting MediaRecorder.");
  }

  const width = Math.max(240, Math.round(opts.width * 2));
  const height = Math.max(240, Math.round(opts.height * 2));
  const fps = Math.max(12, Math.min(30, Math.round(opts.fps ?? 24)));
  const durationSec = Math.max(1, Math.min(6, opts.durationSec ?? 2.4));
  const totalFrames = Math.round(durationSec * fps);
  const speed = clampPixelLoopSpeed(opts.loopSpeed);

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Could not acquire 2D canvas for WebM export.");
  ctx.imageSmoothingEnabled = false;

  const bufferCanvas = document.createElement("canvas");
  bufferCanvas.width = opts.width;
  bufferCanvas.height = opts.height;
  const bctx = bufferCanvas.getContext("2d");
  if (!bctx) throw new Error("Could not acquire pixel buffer canvas for WebM export.");
  bctx.imageSmoothingEnabled = false;

  const mimeType = MediaRecorder.isTypeSupported("video/webm;codecs=vp9")
    ? "video/webm;codecs=vp9"
    : "video/webm";
  const stream = canvas.captureStream(fps);
  const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 2_000_000 });
  const chunks: Blob[] = [];

  recorder.ondataavailable = (ev) => {
    if (ev.data.size > 0) chunks.push(ev.data);
  };

  const stopped = new Promise<Blob>((resolve) => {
    recorder.onstop = () => {
      resolve(new Blob(chunks, { type: "video/webm" }));
    };
  });

  recorder.start(100);

  for (let i = 0; i < totalFrames; i++) {
    const t = i / fps;
    bctx.clearRect(0, 0, opts.width, opts.height);
    renderPixelArtSceneFrame(bctx, {
      width: opts.width,
      height: opts.height,
      sceneId: opts.sceneId,
      frame: makeSyntheticLoopFrameEnergy(t, opts.analysis),
      t,
      showCrtScanlines: opts.showCrtScanlines,
      motionPreset: opts.motionPreset,
      loopSpeed: speed,
      paletteId: opts.paletteId,
      customBackdropImage: opts.customBackdropImage ?? null,
    });
    ctx.clearRect(0, 0, width, height);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(bufferCanvas, 0, 0, width, height);
    await new Promise((r) => setTimeout(r, Math.round(1000 / fps)));
  }

  recorder.stop();
  const blob = await stopped;
  stream.getTracks().forEach((tr) => tr.stop());
  const sceneSlug = getMvPixelSceneById(opts.sceneId).id;

  return {
    blob,
    fileName: `alice-pixel-${sceneSlug}-${opts.motionPreset}.webm`,
  };
}
