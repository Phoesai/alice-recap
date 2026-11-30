import { getMvMoodById } from "./mv-moods";
import {
  getPixelBufferDimensions,
  renderPixelArtSceneFrame,
} from "./mv-pixel-art";
import { segmentBurmeseGraphemes, wrapGraphemeSafeLines } from "./mv-srt";
import {
  MV_DIMENSIONS,
  type MvAspectRatio,
  type MvAudioAnalysis,
  type MvFrameEnergy,
  type MvLyricSegment,
  type MvMoodPreset,
  type MvRenderConfig,
  type MvTrackMeta,
  type MvTypographyFont,
} from "./mv-types";

export interface MvDrawState {
  width: number;
  height: number;
  meta: MvTrackMeta;
  config: MvRenderConfig;
  analysis: MvAudioAnalysis | null;
  coverImage?: CanvasImageSource | null;
  pixelBackdropImage?: CanvasImageSource | null;
  backdropCache?: MvBackdropCache;
}

export interface MvBackdropCache {
  key: string;
  canvas: OffscreenCanvas | HTMLCanvasElement;
  pixelCanvas?: OffscreenCanvas | HTMLCanvasElement;
}

export interface MvRenderLayout {
  width: number;
  height: number;
  coverX: number;
  coverY: number;
  coverSize: number;
  titleX: number;
  titleY: number;
  artistY: number;
  lyricY: number;
  visX: number;
  visY: number;
  visWidth: number;
  visHeight: number;
  ringCenterX: number;
  ringCenterY: number;
  ringBaseRadius: number;
}

const FONT_STACKS: Record<MvTypographyFont, string> = {
  Padauk: '"Padauk", "Noto Sans Myanmar", "Pyidaungsu", ui-sans-serif, system-ui, sans-serif',
  "Noto Sans Myanmar":
    '"Noto Sans Myanmar", "Padauk", "Pyidaungsu", ui-sans-serif, system-ui, sans-serif',
  Pyidaungsu:
    '"Pyidaungsu", "Noto Sans Myanmar", "Padauk", ui-sans-serif, system-ui, sans-serif',
};

export function resolveMvFontStack(font: MvTypographyFont): string {
  return FONT_STACKS[font] ?? FONT_STACKS["Noto Sans Myanmar"];
}

export function computeRenderLayout(
  width: number,
  height: number,
  aspectRatio: MvAspectRatio,
): MvRenderLayout {
  if (aspectRatio === "9:16") {
    const coverSize = Math.round(width * 0.54);
    const coverX = Math.round((width - coverSize) / 2);
    const coverY = Math.round(height * 0.2);
    return {
      width,
      height,
      coverX,
      coverY,
      coverSize,
      titleX: Math.round(width / 2),
      titleY: Math.round(coverY + coverSize + height * 0.065),
      artistY: Math.round(coverY + coverSize + height * 0.115),
      lyricY: Math.round(height * 0.87),
      visX: Math.round(width * 0.09),
      visY: Math.round(height * 0.67),
      visWidth: Math.round(width * 0.82),
      visHeight: Math.round(height * 0.13),
      ringCenterX: Math.round(width / 2),
      ringCenterY: Math.round(coverY + coverSize / 2),
      ringBaseRadius: Math.round(coverSize * 0.61),
    };
  }

  if (aspectRatio === "1:1") {
    const coverSize = Math.round(width * 0.42);
    const coverX = Math.round((width - coverSize) / 2);
    const coverY = Math.round(height * 0.16);
    return {
      width,
      height,
      coverX,
      coverY,
      coverSize,
      titleX: Math.round(width / 2),
      titleY: Math.round(coverY + coverSize + height * 0.075),
      artistY: Math.round(coverY + coverSize + height * 0.135),
      lyricY: Math.round(height * 0.91),
      visX: Math.round(width * 0.1),
      visY: Math.round(height * 0.72),
      visWidth: Math.round(width * 0.8),
      visHeight: Math.round(height * 0.13),
      ringCenterX: Math.round(width / 2),
      ringCenterY: Math.round(coverY + coverSize / 2),
      ringBaseRadius: Math.round(coverSize * 0.62),
    };
  }

  // Default 16:9 landscape
  const coverSize = Math.round(height * 0.44);
  const coverX = Math.round((width - coverSize) / 2);
  const coverY = Math.round(height * 0.13);
  return {
    width,
    height,
    coverX,
    coverY,
    coverSize,
    titleX: Math.round(width / 2),
    titleY: Math.round(coverY + coverSize + height * 0.075),
    artistY: Math.round(coverY + coverSize + height * 0.132),
    lyricY: Math.round(height * 0.91),
    visX: Math.round(width * 0.12),
    visY: Math.round(height * 0.74),
    visWidth: Math.round(width * 0.76),
    visHeight: Math.round(height * 0.13),
    ringCenterX: Math.round(width / 2),
    ringCenterY: Math.round(coverY + coverSize / 2),
    ringBaseRadius: Math.round(coverSize * 0.64),
  };
}

const ZERO_BARS = new Array<number>(64).fill(0.08);

export function sampleFrameAtTime(
  analysis: MvAudioAnalysis | null,
  t: number,
): MvFrameEnergy {
  if (!analysis || analysis.frames.length === 0) {
    const idlePulse = 0.2 + 0.1 * Math.sin(t * 2.2);
    return {
      sub808: idlePulse,
      punch: 0.15,
      vocal: 0.12,
      hihat: 0.08,
      rms: idlePulse,
      bars: ZERO_BARS.map((_, i) =>
        Number((0.08 + 0.12 * Math.abs(Math.sin(t * 2.4 + i * 0.22))).toFixed(3)),
      ),
    };
  }

  const fps = analysis.fps || 30;
  const exactIdx = Math.max(0, Math.min(analysis.frames.length - 1, t * fps));
  const i0 = Math.floor(exactIdx);
  const i1 = Math.min(analysis.frames.length - 1, i0 + 1);
  const frac = exactIdx - i0;
  const f0 = analysis.frames[i0]!;
  const f1 = analysis.frames[i1]!;
  if (frac <= 0.001 || i0 === i1) return f0;

  const lerp = (a: number, b: number) => a + (b - a) * frac;
  const bars = f0.bars.map((val, idx) => lerp(val, f1.bars[idx] ?? val));
  return {
    sub808: lerp(f0.sub808, f1.sub808),
    punch: lerp(f0.punch, f1.punch),
    vocal: lerp(f0.vocal, f1.vocal),
    hihat: lerp(f0.hihat, f1.hihat),
    rms: lerp(f0.rms, f1.rms),
    bars,
  };
}

export function findActiveLyric(
  lyrics: readonly MvLyricSegment[],
  t: number,
): MvLyricSegment | null {
  for (const seg of lyrics) {
    if (t >= seg.startSec && t <= seg.endSec && seg.text.trim()) {
      return seg;
    }
  }
  return null;
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const rad = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

function createOffscreenSurface(
  width: number,
  height: number,
): OffscreenCanvas | HTMLCanvasElement | null {
  if (typeof OffscreenCanvas === "function") {
    return new OffscreenCanvas(width, height);
  }
  if (typeof document !== "undefined") {
    const el = document.createElement("canvas");
    el.width = width;
    el.height = height;
    return el;
  }
  return null;
}

function getOrBuildBackdropCache(
  cache: MvBackdropCache | undefined,
  width: number,
  height: number,
  mood: MvMoodPreset,
  coverImage: CanvasImageSource | null | undefined,
  coverKey: string,
): MvBackdropCache | null {
  const key = `${width}x${height}:${mood.id}:${coverKey}`;
  if (cache && cache.key === key) {
    return cache;
  }

  const surface = createOffscreenSurface(width, height);
  if (!surface) return null;

  const bctx = surface.getContext("2d") as
    | CanvasRenderingContext2D
    | OffscreenCanvasRenderingContext2D
    | null;
  if (!bctx) return null;

  const grad = bctx.createLinearGradient(0, 0, width, height);
  grad.addColorStop(0, mood.palette.bgPrimary);
  grad.addColorStop(1, mood.palette.bgSecondary);
  bctx.fillStyle = grad;
  bctx.fillRect(0, 0, width, height);

  if (coverImage) {
    const imgW =
      (coverImage as HTMLImageElement).naturalWidth ||
      (coverImage as { width?: number }).width ||
      width;
    const imgH =
      (coverImage as HTMLImageElement).naturalHeight ||
      (coverImage as { height?: number }).height ||
      height;
    const scale = Math.max(width / Math.max(1, imgW), height / Math.max(1, imgH)) * 1.18;
    const dw = imgW * scale;
    const dh = imgH * scale;
    const dx = (width - dw) / 2;
    const dy = (height - dh) / 2;

    bctx.save();
    if (typeof bctx.filter === "string") {
      bctx.filter = "blur(36px) saturate(1.25) brightness(0.55)";
    } else {
      bctx.globalAlpha = 0.42;
    }
    bctx.drawImage(coverImage, dx, dy, dw, dh);
    bctx.restore();

    // Color-grade tint wash over blurred cover
    bctx.fillStyle = mood.palette.bgPrimary;
    bctx.globalAlpha = 0.45;
    bctx.fillRect(0, 0, width, height);
    bctx.globalAlpha = 1;
  }

  // Ambient accent spotlight
  const radial = bctx.createRadialGradient(
    width * 0.5,
    height * 0.36,
    width * 0.04,
    width * 0.5,
    height * 0.45,
    Math.max(width, height) * 0.65,
  );
  radial.addColorStop(0, mood.palette.accentGlow);
  radial.addColorStop(1, mood.palette.vignetteColor);
  bctx.globalAlpha = 0.55;
  bctx.fillStyle = radial;
  bctx.fillRect(0, 0, width, height);
  bctx.globalAlpha = 1;

  return { key, canvas: surface };
}

function drawDefaultArtworkPlaceholder(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  mood: MvMoodPreset,
  sub808: number,
) {
  const g = ctx.createLinearGradient(x, y, x + size, y + size);
  g.addColorStop(0, mood.palette.bgSecondary);
  g.addColorStop(1, mood.palette.bgPrimary);
  ctx.fillStyle = g;
  ctx.fillRect(x, y, size, size);

  // Concentric vinyl/808 rings inside cover card when no custom image uploaded yet
  const cx = x + size / 2;
  const cy = y + size / 2;
  for (let ring = 1; ring <= 4; ring++) {
    ctx.beginPath();
    ctx.arc(cx, cy, size * (0.12 * ring + sub808 * 0.015), 0, Math.PI * 2);
    ctx.strokeStyle = mood.palette.accent;
    ctx.globalAlpha = 0.22 - ring * 0.035;
    ctx.lineWidth = Math.max(1.5, size * 0.008);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
}

function drawVisualizer(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  layout: MvRenderLayout,
  frame: MvFrameEnergy,
  mood: MvMoodPreset,
  style: MvRenderConfig["visualizer"],
  t: number,
) {
  if (style === "none") return;

  const bars = frame.bars.length > 0 ? frame.bars : ZERO_BARS;
  const count = bars.length;

  ctx.save();
  ctx.fillStyle = mood.palette.accent;
  ctx.strokeStyle = mood.palette.accent;

  if (style === "bars-64") {
    const slotW = layout.visWidth / count;
    const barW = Math.max(2, slotW * 0.68);
    const baseY = layout.visY + layout.visHeight;
    for (let i = 0; i < count; i++) {
      const mag = Math.max(0.04, bars[i]!);
      const barH = Math.max(4, mag * layout.visHeight);
      const x = layout.visX + i * slotW;
      ctx.globalAlpha = 0.45 + mag * 0.55;
      drawRoundedRectPath(ctx, x, baseY - barH, barW, barH, Math.min(4, barW / 2));
      ctx.fill();
    }
  } else if (style === "dual-mirror") {
    const slotW = layout.visWidth / count;
    const barW = Math.max(2, slotW * 0.64);
    const midY = layout.visY + layout.visHeight / 2;
    for (let i = 0; i < count; i++) {
      const mag = Math.max(0.05, bars[i]!);
      const halfH = Math.max(3, mag * (layout.visHeight * 0.5));
      const x = layout.visX + i * slotW;
      ctx.globalAlpha = 0.5 + mag * 0.5;
      drawRoundedRectPath(ctx, x, midY - halfH, barW, halfH * 2, Math.min(4, barW / 2));
      ctx.fill();
    }
  } else if (style === "circular-ring") {
    const cx = layout.ringCenterX;
    const cy = layout.ringCenterY;
    const baseR = layout.ringBaseRadius + frame.sub808 * 14;
    const maxLen = Math.max(18, Math.round(layout.coverSize * 0.24));
    ctx.lineCap = "round";
    ctx.lineWidth = Math.max(2.5, Math.round(layout.width * 0.0032));
    for (let i = 0; i < count; i++) {
      const angle = (i / count) * Math.PI * 2 - Math.PI / 2 + t * 0.15;
      const mag = Math.max(0.05, bars[i]!);
      const r0 = baseR;
      const r1 = baseR + mag * maxLen;
      ctx.globalAlpha = 0.48 + mag * 0.52;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(angle) * r0, cy + Math.sin(angle) * r0);
      ctx.lineTo(cx + Math.cos(angle) * r1, cy + Math.sin(angle) * r1);
      ctx.stroke();
    }
  } else if (style === "waveline") {
    const midY = layout.visY + layout.visHeight / 2;
    ctx.lineWidth = Math.max(3, Math.round(layout.height * 0.004));
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.globalAlpha = 0.9;
    ctx.beginPath();
    for (let i = 0; i < count; i++) {
      const x = layout.visX + (i / (count - 1)) * layout.visWidth;
      const amp = bars[i]! * (layout.visHeight * 0.48);
      const wave = Math.sin(t * 7.5 + i * 0.42) * amp;
      const y = midY + wave;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  ctx.restore();
}

function drawFilmGrain(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  width: number,
  height: number,
  t: number,
) {
  const seedBase = Math.floor(t * 30) + 1;
  ctx.save();
  ctx.fillStyle = "#ffffff";
  const count = 90;
  for (let i = 0; i < count; i++) {
    const h1 = Math.sin((i + 1) * 12.9898 + seedBase * 78.233) * 43758.5453;
    const h2 = Math.sin((i + 7) * 93.9898 + seedBase * 19.133) * 24634.6345;
    const rx = h1 - Math.floor(h1);
    const ry = h2 - Math.floor(h2);
    ctx.globalAlpha = 0.035;
    ctx.fillRect(Math.floor(rx * width), Math.floor(ry * height), 2, 2);
  }
  ctx.restore();
}

/**
 * Deterministic Music Video Frame Renderer ($0 server compute).
 * Safe on Browser Canvas, OffscreenCanvas, and Node mock contexts.
 */
export function drawMusicVideoFrame(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  state: MvDrawState,
  t: number,
): void {
  const {
    width,
    height,
    meta,
    config,
    analysis,
    coverImage,
    pixelBackdropImage,
    backdropCache,
  } = state;
  const mood = getMvMoodById(config.moodId);
  const layout = computeRenderLayout(width, height, config.aspectRatio);
  const frame = sampleFrameAtTime(analysis, t);
  const visualMode = config.visualMode ?? "cover-spectrum";
  const isPixelLoop = visualMode === "pixel-loop";

  if (isPixelLoop) {
    const pxDims = getPixelBufferDimensions(config.aspectRatio);
    let pixelSurface = backdropCache?.pixelCanvas ?? null;
    if (
      !pixelSurface ||
      pixelSurface.width !== pxDims.width ||
      pixelSurface.height !== pxDims.height
    ) {
      pixelSurface = createOffscreenSurface(pxDims.width, pxDims.height);
      if (backdropCache && pixelSurface) {
        backdropCache.pixelCanvas = pixelSurface;
      }
    }

    const pctx = pixelSurface
      ? (pixelSurface.getContext("2d") as
          | CanvasRenderingContext2D
          | OffscreenCanvasRenderingContext2D
          | null)
      : null;

    if (pixelSurface && pctx) {
      pctx.clearRect(0, 0, pxDims.width, pxDims.height);
      renderPixelArtSceneFrame(pctx, {
        width: pxDims.width,
        height: pxDims.height,
        sceneId: config.pixelSceneId ?? "rainy-yangon",
        frame,
        t,
        showCrtScanlines: config.pixelCrtScanlines ?? true,
        motionPreset: config.pixelMotionPreset ?? "rapper-bounce",
        loopSpeed: config.pixelLoopSpeed ?? 1,
        paletteId: config.pixelPaletteId ?? "scene-default",
        customBackdropImage: pixelBackdropImage ?? null,
      });

      ctx.save();
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(pixelSurface, 0, 0, width, height);
      ctx.restore();
    } else {
      // Fallback for headless Node test mocks without OffscreenCanvas/DOM canvas
      ctx.save();
      ctx.imageSmoothingEnabled = false;
      renderPixelArtSceneFrame(ctx, {
        width,
        height,
        sceneId: config.pixelSceneId ?? "rainy-yangon",
        frame,
        t,
        showCrtScanlines: config.pixelCrtScanlines ?? true,
        motionPreset: config.pixelMotionPreset ?? "rapper-bounce",
        loopSpeed: config.pixelLoopSpeed ?? 1,
        paletteId: config.pixelPaletteId ?? "scene-default",
        customBackdropImage: pixelBackdropImage ?? null,
      });
      ctx.restore();
    }
  } else {
    // 1. Cached blurred/color-graded cover backdrop + Ken Burns motion (zero per-frame blur!)
    const cached = getOrBuildBackdropCache(
      backdropCache,
      width,
      height,
      mood,
      coverImage,
      config.coverImageUrl || "none",
    );
    if (cached && state.backdropCache && state.backdropCache !== cached) {
      state.backdropCache.key = cached.key;
      state.backdropCache.canvas = cached.canvas;
    }

    ctx.save();
    ctx.fillStyle = mood.palette.bgPrimary;
    ctx.fillRect(0, 0, width, height);

    if (cached) {
      let zoom = 1.03;
      let panX = 0;
      let panY = 0;
      if (mood.motionStyle === "zoom-pulse") {
        zoom = 1.04 + frame.sub808 * 0.045;
      } else if (mood.motionStyle === "pan-slow") {
        zoom = 1.08;
        panX = Math.sin(t * 0.22) * width * 0.025;
      } else if (mood.motionStyle === "drift-diagonal") {
        zoom = 1.09;
        panX = Math.sin(t * 0.28) * width * 0.022;
        panY = Math.cos(t * 0.24) * height * 0.02;
      } else if (mood.motionStyle === "shake-808") {
        zoom = 1.04 + frame.punch * 0.03;
        panX = Math.sin(t * 42) * frame.sub808 * 6;
        panY = Math.cos(t * 37) * frame.sub808 * 4;
      } else {
        zoom = 1.02 + Math.sin(t * 0.4) * 0.02;
      }
      const dw = width * zoom;
      const dh = height * zoom;
      ctx.drawImage(cached.canvas, (width - dw) / 2 + panX, (height - dh) / 2 + panY, dw, dh);
    } else {
      const grad = ctx.createLinearGradient(0, 0, width, height);
      grad.addColorStop(0, mood.palette.bgPrimary);
      grad.addColorStop(1, mood.palette.bgSecondary);
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, width, height);
    }
    ctx.restore();

    // 2. Circular visualizer draws behind/around center cover card if selected
    if (config.visualizer === "circular-ring") {
      drawVisualizer(ctx, layout, frame, mood, "circular-ring", t);
    }

    // 3. 808-reactive center cover art card
    const pulseScale = 1 + frame.sub808 * 0.045 + frame.punch * 0.015;
    const cardSize = layout.coverSize * pulseScale;
    const cardX = layout.coverX - (cardSize - layout.coverSize) / 2;
    const cardY = layout.coverY - (cardSize - layout.coverSize) / 2;
    const cornerRadius = Math.round(cardSize * 0.06);

    ctx.save();
    ctx.shadowColor = mood.palette.accentGlow;
    ctx.shadowBlur = Math.round(24 + frame.sub808 * 40);
    drawRoundedRectPath(ctx, cardX, cardY, cardSize, cardSize, cornerRadius);
    ctx.clip();

    if (coverImage) {
      const imgW =
        (coverImage as HTMLImageElement).naturalWidth ||
        (coverImage as { width?: number }).width ||
        cardSize;
      const imgH =
        (coverImage as HTMLImageElement).naturalHeight ||
        (coverImage as { height?: number }).height ||
        cardSize;
      const coverScale = Math.max(cardSize / Math.max(1, imgW), cardSize / Math.max(1, imgH));
      const dw = imgW * coverScale;
      const dh = imgH * coverScale;
      ctx.drawImage(
        coverImage,
        cardX + (cardSize - dw) / 2,
        cardY + (cardSize - dh) / 2,
        dw,
        dh,
      );
    } else {
      drawDefaultArtworkPlaceholder(ctx, cardX, cardY, cardSize, mood, frame.sub808);
    }
    ctx.restore();

    // Cover card crisp accent border
    ctx.save();
    ctx.strokeStyle = mood.palette.accent;
    ctx.globalAlpha = 0.45 + frame.sub808 * 0.45;
    ctx.lineWidth = Math.max(2, Math.round(width * 0.0025));
    drawRoundedRectPath(ctx, cardX, cardY, cardSize, cardSize, cornerRadius);
    ctx.stroke();
    ctx.restore();
  }

  // 4. Staggered Burmese/English Typography (with Myanmar diacritic headroom)
  const fontStack = resolveMvFontStack(config.fontFamily);
  const titleFontSize = Math.round(
    config.aspectRatio === "9:16" ? width * 0.056 : width * 0.036,
  );
  const artistFontSize = Math.round(titleFontSize * 0.56);
  const badgeFontSize = Math.round(Math.max(16, width * 0.0145));

  const titleAlpha = Math.min(1, Math.max(0.15, (t + 0.1) / 0.55));
  const artistAlpha = Math.min(1, Math.max(0.15, (t - 0.05) / 0.65));

  const titleText = meta.title.trim() || "Untitled Track";
  const artistBase = meta.artist.trim() || "Independent Artist";
  const artistLine = meta.featuring.trim()
    ? `${artistBase} ft. ${meta.featuring.trim()}`
    : artistBase;

  const titleDrawY = isPixelLoop ? Math.round(height * 0.14) : layout.titleY;
  const artistDrawY = isPixelLoop
    ? Math.round(titleDrawY + titleFontSize * 1.15)
    : layout.artistY;

  ctx.save();
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  // Track Title
  ctx.globalAlpha = titleAlpha;
  ctx.font = `700 ${titleFontSize}px ${fontStack}`;
  ctx.shadowColor = "rgba(0,0,0,0.72)";
  ctx.shadowBlur = 16;
  ctx.fillStyle = mood.palette.textPrimary;
  ctx.fillText(titleText, layout.titleX, titleDrawY, Math.round(width * 0.88));

  // Artist + Featuring Line
  ctx.globalAlpha = artistAlpha;
  ctx.font = `600 ${artistFontSize}px ${fontStack}`;
  ctx.fillStyle = mood.palette.textMuted;
  ctx.fillText(artistLine, layout.titleX, artistDrawY, Math.round(width * 0.84));

  // Top-left Channel Watermark + Top-right BPM Badge
  const padX = Math.round(width * 0.045);
  const padY = Math.round(height * 0.05);
  ctx.globalAlpha = 0.78;
  ctx.font = `600 ${badgeFontSize}px ${fontStack}`;
  ctx.textAlign = "left";
  ctx.fillStyle = mood.palette.textPrimary;
  if (meta.channelName.trim()) {
    ctx.fillText(meta.channelName.trim().toUpperCase(), padX, padY);
  }

  if (config.showBpmBadge) {
    const activeBpm = meta.bpmOverride ?? analysis?.bpm ?? null;
    if (activeBpm) {
      ctx.textAlign = "right";
      ctx.fillStyle = mood.palette.accent;
      ctx.fillText(`${activeBpm} BPM · ${mood.nameEn}`, width - padX, padY);
    }
  }

  // Optional active timed karaoke lyric overlay (Burmese grapheme-safe + diacritic headroom)
  const activeLyric = findActiveLyric(config.lyrics, t);
  if (activeLyric) {
    const lyricFontSize = Math.round(artistFontSize * 0.96);
    const lineHeightPx = Math.round(lyricFontSize * 1.48);
    ctx.font = `700 ${lyricFontSize}px ${fontStack}`;

    const measureFn = (s: string) =>
      typeof (ctx as { measureText?: (t: string) => TextMetrics }).measureText === "function"
        ? (ctx as CanvasRenderingContext2D).measureText(s).width
        : s.length * lyricFontSize * 0.56;

    const lines = wrapGraphemeSafeLines(activeLyric.text, measureFn, Math.round(width * 0.84)).slice(
      0,
      2,
    );
    const totalBoxH = lines.length * lineHeightPx + Math.round(lyricFontSize * 0.65);
    const maxLineW = Math.max(...lines.map((l) => measureFn(l)), lyricFontSize * 4);
    const boxW = Math.min(Math.round(width * 0.92), Math.round(maxLineW + lyricFontSize * 1.8));
    const boxX = Math.round(layout.titleX - boxW / 2);
    const boxY = Math.round(layout.lyricY - totalBoxH / 2);

    ctx.save();
    ctx.globalAlpha = activeLyric.isHook ? 0.72 : 0.58;
    ctx.fillStyle = mood.palette.bgPrimary;
    drawRoundedRectPath(ctx, boxX, boxY, boxW, totalBoxH, Math.round(lyricFontSize * 0.55));
    ctx.fill();

    if (activeLyric.isHook) {
      ctx.globalAlpha = 0.65;
      ctx.strokeStyle = mood.palette.accent;
      ctx.lineWidth = Math.max(1.5, Math.round(width * 0.0018));
      ctx.stroke();
    }
    ctx.restore();

    const lyricDur = Math.max(0.2, activeLyric.endSec - activeLyric.startSec);
    const progress = Math.max(0, Math.min(1, (t - activeLyric.startSec) / lyricDur));
    const totalGraphemes = lines.reduce(
      (sum, line) => sum + segmentBurmeseGraphemes(line).length,
      0,
    );
    let remainingActive = Math.round(progress * totalGraphemes);

    const firstLineY = boxY + (totalBoxH - (lines.length - 1) * lineHeightPx) / 2;

    for (let li = 0; li < lines.length; li++) {
      const line = lines[li]!;
      const lineY = Math.round(firstLineY + li * lineHeightPx);
      const lineWidth = measureFn(line);
      const lineLeft = layout.titleX - lineWidth / 2;
      const lineGraphemes = segmentBurmeseGraphemes(line);
      const activeInLine = Math.max(0, Math.min(lineGraphemes.length, remainingActive));
      remainingActive -= activeInLine;
      const activePrefix = lineGraphemes.slice(0, activeInLine).join("");
      const highlightW = activeInLine === lineGraphemes.length ? lineWidth : measureFn(activePrefix);

      // Base unhighlighted lyric line (preserves full Burmese glyph shaping)
      ctx.save();
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.globalAlpha = 0.74;
      ctx.fillStyle = activeLyric.isHook ? mood.palette.textMuted : mood.palette.textPrimary;
      ctx.fillText(line, layout.titleX, lineY, Math.round(width * 0.86));
      ctx.restore();

      // Clipped grapheme-aligned karaoke sweep pass
      if (highlightW > 0.5 && typeof ctx.rect === "function" && typeof ctx.clip === "function") {
        ctx.save();
        ctx.beginPath();
        ctx.rect(
          lineLeft - 6,
          lineY - lineHeightPx * 0.55,
          highlightW + 12,
          lineHeightPx * 1.1,
        );
        ctx.clip();
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.globalAlpha = 0.99;
        ctx.shadowColor = mood.palette.accentGlow;
        ctx.shadowBlur = activeLyric.isHook ? 18 : 10;
        ctx.fillStyle = activeLyric.isHook ? mood.palette.accent : mood.palette.textPrimary;
        ctx.fillText(line, layout.titleX, lineY, Math.round(width * 0.86));
        ctx.restore();
      }
    }
  }
  ctx.restore();

  // 5. Linear visualizers (64-Bar Classic, Dual-Mirror Trap, Waveline)
  if (config.visualizer !== "circular-ring" && config.visualizer !== "none") {
    drawVisualizer(ctx, layout, frame, mood, config.visualizer, t);
  }

  // 6. Subtle deterministic film grain (in Cover Art mode; pixel loop uses crisp CRT scanlines)
  if (!isPixelLoop && config.showFilmGrain) {
    drawFilmGrain(ctx, width, height, t);
  }

  // 7. Intro & Outro smooth black fades
  const duration = meta.durationSec > 0 ? meta.durationSec : analysis?.durationSec ?? 0;
  let fadeAlpha = 0;
  if (config.introFadeSec > 0 && t < config.introFadeSec) {
    fadeAlpha = Math.max(fadeAlpha, 1 - t / config.introFadeSec);
  }
  if (config.outroFadeSec > 0 && duration > 0 && t > duration - config.outroFadeSec) {
    fadeAlpha = Math.max(fadeAlpha, 1 - (duration - t) / config.outroFadeSec);
  }
  if (fadeAlpha > 0.005) {
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, fadeAlpha));
    ctx.fillStyle = "#000000";
    ctx.fillRect(0, 0, width, height);
    ctx.restore();
  }
}

export function parseMvLyricsText(
  raw: string,
  totalDurationSec = 300,
): MvLyricSegment[] {
  const rows = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const parsed: Array<{ startSec: number; text: string }> = [];
  for (const row of rows) {
    const m = row.match(/^(\d{1,2}):(\d{2})(?:\.(\d{1,2}))?\s*\|\s*(.+)$/);
    if (!m) continue;
    const mins = Number(m[1]);
    const secs = Number(m[2]);
    const frac = m[3] ? Number(`0.${m[3]}`) : 0;
    const startSec = mins * 60 + secs + frac;
    const text = m[4]!.trim();
    if (Number.isFinite(startSec) && text) {
      parsed.push({ startSec, text });
    }
  }

  parsed.sort((a, b) => a.startSec - b.startSec);

  return parsed.map((entry, idx) => {
    const nextStart = parsed[idx + 1]?.startSec;
    const defaultEnd = entry.startSec + 6;
    const endSec =
      nextStart !== undefined
        ? Math.max(entry.startSec + 0.5, Math.min(defaultEnd, nextStart - 0.05))
        : Math.max(entry.startSec + 1, Math.min(defaultEnd, totalDurationSec || defaultEnd));
    return {
      id: `lyric-${idx + 1}`,
      startSec: entry.startSec,
      endSec,
      text: entry.text,
    };
  });
}

export function createDefaultRenderConfig(): MvRenderConfig {
  return {
    aspectRatio: "16:9",
    moodId: "yangon-boombap",
    visualMode: "cover-spectrum",
    pixelSceneId: "rainy-yangon",
    pixelCrtScanlines: true,
    pixelMotionPreset: "rapper-bounce",
    pixelLoopSpeed: 1,
    pixelPaletteId: "scene-default",
    pixelCustomBackdropUrl: null,
    pixelCustomPrompt: "",
    visualizer: "bars-64",
    fontFamily: "Noto Sans Myanmar",
    normalizeToMinus14Lufs: true,
    fps: 30,
    videoBitrate: MV_DIMENSIONS["16:9"].width > 0 ? 8_000_000 : 8_000_000,
    audioBitrate: 192_000,
    showFilmGrain: true,
    showBpmBadge: true,
    introFadeSec: 0.75,
    outroFadeSec: 1.25,
    lyrics: [],
    coverImageUrl: null,
  };
}
