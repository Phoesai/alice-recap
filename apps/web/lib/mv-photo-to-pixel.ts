/**
 * ALICE Recap — Client-side Photo → Pixel Art Converter ($0 server compute).
 * Performs integer block-grid pixelation, deterministic palette quantization,
 * and optional retro CRT scanlines directly on RGBA buffers or browser canvases.
 */

export type MvPhotoPixelPaletteId =
  | "truecolor-16bit"
  | "cyberpunk-neon"
  | "sunset-lofi"
  | "gameboy-retro";

export interface MvPhotoPixelPaletteMeta {
  id: MvPhotoPixelPaletteId;
  nameEn: string;
  nameMy: string;
  colors: ReadonlyArray<readonly [number, number, number]>;
}

export const MV_PIXEL_BLOCK_SIZES = [6, 10, 14] as const;
export type MvPixelBlockSize = (typeof MV_PIXEL_BLOCK_SIZES)[number];

export const MV_PHOTO_PIXEL_PALETTES: readonly MvPhotoPixelPaletteMeta[] = [
  {
    id: "truecolor-16bit",
    nameEn: "16-Bit TrueColor",
    nameMy: "16-Bit TrueColor",
    colors: [
      [15, 23, 42],
      [244, 63, 94],
      [251, 191, 36],
      [56, 189, 248],
      [248, 250, 252],
    ],
  },
  {
    id: "cyberpunk-neon",
    nameEn: "Cyberpunk Neon",
    nameMy: "Cyberpunk နီယွန်",
    colors: [
      [8, 7, 22],
      [19, 14, 46],
      [38, 21, 82],
      [69, 28, 126],
      [148, 41, 168],
      [232, 121, 249],
      [244, 63, 94],
      [14, 116, 144],
      [34, 211, 238],
      [103, 232, 249],
      [250, 204, 21],
      [248, 250, 252],
    ],
  },
  {
    id: "sunset-lofi",
    nameEn: "Sunset Lo-Fi",
    nameMy: "နေဝင် Lo-Fi",
    colors: [
      [20, 15, 36],
      [43, 29, 61],
      [88, 36, 78],
      [146, 51, 93],
      [190, 75, 110],
      [234, 109, 98],
      [251, 146, 60],
      [253, 186, 116],
      [253, 224, 71],
      [254, 243, 199],
    ],
  },
  {
    id: "gameboy-retro",
    nameEn: "GameBoy Retro",
    nameMy: "GameBoy Retro",
    colors: [
      [15, 56, 15],
      [48, 98, 48],
      [139, 172, 15],
      [155, 188, 15],
    ],
  },
];

const PALETTE_BY_ID = new Map<MvPhotoPixelPaletteId, MvPhotoPixelPaletteMeta>(
  MV_PHOTO_PIXEL_PALETTES.map((p) => [p.id, p]),
);

export function getPhotoPixelPalette(id: MvPhotoPixelPaletteId): MvPhotoPixelPaletteMeta {
  return PALETTE_BY_ID.get(id) ?? MV_PHOTO_PIXEL_PALETTES[0]!;
}

function clampByte(n: number): number {
  if (n <= 0) return 0;
  if (n >= 255) return 255;
  return Math.round(n);
}

/**
 * Maps an RGB triplet onto the target pixel palette deterministically.
 */
export function quantizeRgbPixel(
  r: number,
  g: number,
  b: number,
  paletteId: MvPhotoPixelPaletteId,
): [number, number, number] {
  const cr = clampByte(r);
  const cg = clampByte(g);
  const cb = clampByte(b);

  if (paletteId === "truecolor-16bit") {
    // 16-level quantized 12/16-bit crisp posterization per channel
    return [
      clampByte(Math.round(cr / 16) * 16),
      clampByte(Math.round(cg / 16) * 16),
      clampByte(Math.round(cb / 16) * 16),
    ];
  }

  const palette = getPhotoPixelPalette(paletteId).colors;
  if (paletteId === "gameboy-retro") {
    // Perceptual luminance mapping onto classic 4-shade DMG greens
    const luma = 0.299 * cr + 0.587 * cg + 0.114 * cb;
    const idx = luma < 64 ? 0 : luma < 128 ? 1 : luma < 192 ? 2 : 3;
    const c = palette[idx]!;
    return [c[0], c[1], c[2]];
  }

  let best = palette[0]!;
  let bestDist = Infinity;
  for (let i = 0; i < palette.length; i++) {
    const cand = palette[i]!;
    const dr = cr - cand[0];
    const dg = cg - cand[1];
    const db = cb - cand[2];
    const dist = dr * dr + dg * dg + db * db;
    if (dist < bestDist) {
      bestDist = dist;
      best = cand;
    }
  }
  return [best[0], best[1], best[2]];
}

/**
 * Pure pixelation + palette quantization + optional CRT scanlines over an RGBA Uint8ClampedArray.
 * Safe to invoke both in browser canvas contexts and Node/Vitest tests.
 */
export function quantizeImageDataToPixelArt(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  opts: {
    paletteId: MvPhotoPixelPaletteId;
    blockSize: number;
    crtScanlines?: boolean;
  },
): Uint8ClampedArray {
  const w = Math.max(1, Math.floor(width));
  const h = Math.max(1, Math.floor(height));
  const block = Math.max(1, Math.round(opts.blockSize));
  const out = new Uint8ClampedArray(w * h * 4);
  const scanlines = Boolean(opts.crtScanlines);

  for (let by = 0; by < h; by += block) {
    const bh = Math.min(block, h - by);
    for (let bx = 0; bx < w; bx += block) {
      const bw = Math.min(block, w - bx);
      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      let sumA = 0;
      let count = 0;

      for (let dy = 0; dy < bh; dy++) {
        const rowOff = (by + dy) * w;
        for (let dx = 0; dx < bw; dx++) {
          const idx = (rowOff + bx + dx) * 4;
          sumR += rgba[idx] ?? 0;
          sumG += rgba[idx + 1] ?? 0;
          sumB += rgba[idx + 2] ?? 0;
          sumA += rgba[idx + 3] ?? 255;
          count++;
        }
      }

      const denom = Math.max(1, count);
      const [qr, qg, qb] = quantizeRgbPixel(
        sumR / denom,
        sumG / denom,
        sumB / denom,
        opts.paletteId,
      );
      const qa = clampByte(sumA / denom);

      for (let dy = 0; dy < bh; dy++) {
        const y = by + dy;
        const rowOff = y * w;
        const scanFactor = scanlines && y % 2 === 1 ? 0.8 : 1;
        const sr = clampByte(qr * scanFactor);
        const sg = clampByte(qg * scanFactor);
        const sb = clampByte(qb * scanFactor);
        for (let dx = 0; dx < bw; dx++) {
          const idx = (rowOff + bx + dx) * 4;
          out[idx] = sr;
          out[idx + 1] = sg;
          out[idx + 2] = sb;
          out[idx + 3] = qa;
        }
      }
    }
  }

  return out;
}

/**
 * Browser-side helper: renders a loaded HTMLImageElement / HTMLCanvasElement into a
 * crisp pixelated PNG Data URL with zero server calls.
 */
export function pixelizeImageElementToDataUrl(
  source: CanvasImageSource,
  opts: {
    targetWidth?: number;
    targetHeight?: number;
    paletteId: MvPhotoPixelPaletteId;
    blockSize: number;
    crtScanlines?: boolean;
  },
): string {
  const srcW =
    (source as HTMLImageElement).naturalWidth ||
    (source as { width?: number }).width ||
    320;
  const srcH =
    (source as HTMLImageElement).naturalHeight ||
    (source as { height?: number }).height ||
    180;

  const targetW = Math.max(64, Math.round(opts.targetWidth ?? 320));
  const targetH = Math.max(64, Math.round(opts.targetHeight ?? Math.round((targetW * srcH) / Math.max(1, srcW))));

  if (typeof document === "undefined") {
    throw new Error("pixelizeImageElementToDataUrl requires a browser DOM canvas.");
  }

  const canvas = document.createElement("canvas");
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Could not acquire 2D canvas context.");
  }

  ctx.imageSmoothingEnabled = false;
  // Cover-crop onto target rectangle so aspect ratios match cleanly
  const scale = Math.max(targetW / Math.max(1, srcW), targetH / Math.max(1, srcH));
  const dw = srcW * scale;
  const dh = srcH * scale;
  ctx.drawImage(source, (targetW - dw) / 2, (targetH - dh) / 2, dw, dh);

  const imgData = ctx.getImageData(0, 0, targetW, targetH);
  const quantized = quantizeImageDataToPixelArt(imgData.data, targetW, targetH, {
    paletteId: opts.paletteId,
    blockSize: opts.blockSize,
    crtScanlines: opts.crtScanlines,
  });

  imgData.data.set(quantized);
  ctx.putImageData(imgData, 0, 0);
  return canvas.toDataURL("image/png");
}
