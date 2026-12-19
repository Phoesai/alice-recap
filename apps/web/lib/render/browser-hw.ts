import { ApiError } from "@alice/core/errors";
import type { Look } from "@alice/core/look";
import {
  mapOutputTimeToSourceTime,
  resolveAudioMixPlan,
  resolveFontFamily,
  resolveRecapTimelinePlan,
} from "@alice/core/render";
import {
  muxMp4,
  type EncodedAudioSample,
  type EncodedVideoSample,
} from "./mp4-muxer-lite";
import type { BrowserRenderInput, BrowserRenderResult } from "./types";
import { drawAnimatedTextFrame } from "@/lib/editor/text-animations";

export type { BrowserRenderInput, BrowserRenderResult } from "./types";

export type EvenVideoDimensions = { width: number; height: number };

export function getEvenVideoDimensions(width: number, height: number): EvenVideoDimensions {
  return {
    width: Math.max(2, Math.floor(width / 2) * 2),
    height: Math.max(2, Math.floor(height / 2) * 2),
  };
}

const AVC_CODEC_FALLBACKS = ["avc1.4d002a", "avc1.420028", "avc1.640028", "avc1.42001f"] as const;
const VIDEO_HARDWARE_PREFERENCES = ["prefer-hardware", "no-preference"] as const;

type VideoEncoderConfigProbe = (config: VideoEncoderConfig) => Promise<VideoEncoderSupport>;

export async function resolveSupportedVideoEncoderConfig(
  width: number,
  height: number,
  probe: VideoEncoderConfigProbe = (config) => VideoEncoder.isConfigSupported(config),
  options: { bitrate?: number; framerate?: number } = {},
): Promise<VideoEncoderConfig | null> {
  const dimensions = getEvenVideoDimensions(width, height);
  const candidates = [dimensions];
  const isLandscape = dimensions.width >= dimensions.height;
  const exceeds720p = isLandscape
    ? dimensions.width > 1280 || dimensions.height > 720
    : dimensions.height > 1280 || dimensions.width > 720;
  if (exceeds720p) {
    candidates.push(isLandscape ? { width: 1280, height: 720 } : { width: 720, height: 1280 });
  }
  for (const candidate of candidates) {
    for (const codec of AVC_CODEC_FALLBACKS) {
      for (const hardwareAcceleration of VIDEO_HARDWARE_PREFERENCES) {
        const config: VideoEncoderConfig = {
          codec,
          ...candidate,
          bitrate: options.bitrate ?? 2_200_000,
          framerate: options.framerate ?? 24,
          hardwareAcceleration,
        };
        try {
          const support = await probe(config);
          if (support.supported) return config;
        } catch {
          // Continue through codec level, hardware acceleration, and 720p fallbacks.
        }
      }
    }
  }
  return null;
}

function isBrowserRenderEnabled(): boolean {
  return process.env.NEXT_PUBLIC_ENABLE_EXPERIMENTAL_BROWSER_RENDER !== "false";
}

async function resolveSupportedAacConfig(): Promise<{
  sampleRate: number;
  numberOfChannels: number;
  bitrate: number;
} | null> {
  if (typeof AudioEncoder !== "function" || typeof AudioData !== "function") {
    return null;
  }
  for (const sampleRate of [48_000, 44_100]) {
    try {
      const cfg = {
        codec: "mp4a.40.2",
        sampleRate,
        numberOfChannels: 2,
        bitrate: 128_000,
      };
      const res = await AudioEncoder.isConfigSupported(cfg);
      if (res.supported) return { sampleRate, numberOfChannels: 2, bitrate: 128_000 };
    } catch {
      // try next sample rate
    }
  }
  return null;
}

export async function isWebCodecsSupported(
  width: number,
  height: number,
  _opts?: { needsAudio?: boolean },
): Promise<boolean> {
  if (!isBrowserRenderEnabled()) return false;
  if (typeof window === "undefined") return false;
  if (typeof VideoEncoder !== "function" || typeof VideoFrame !== "function") return false;

  // Audio is an optional mux track; AAC support must not disable VideoEncoder rendering.
  const supportedConfig = await resolveSupportedVideoEncoderConfig(width, height);
  return Boolean(supportedConfig);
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

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

/**
 * Copies a rectangular region from `ctx.canvas` onto a temporary offscreen canvas
 * and draws it back blurred. Using an offscreen buffer avoids Chromium/WebKit's
 * self-drawImage no-op bug where `ctx.drawImage(ctx.canvas, ...)` with a blur filter
 * leaves pixels unblurred.
 */
function applyCanvasRegionBlur(
  ctx: CanvasRenderingContext2D,
  bx: number,
  by: number,
  bw: number,
  bh: number,
  blurPx: number,
  brightness = 1,
) {
  if (bw <= 0 || bh <= 0 || typeof document === "undefined") return;
  const off = document.createElement("canvas");
  off.width = bw;
  off.height = bh;
  const offCtx = off.getContext("2d");
  if (!offCtx) return;

  offCtx.drawImage(ctx.canvas, bx, by, bw, bh, 0, 0, bw, bh);

  ctx.save();
  ctx.beginPath();
  ctx.rect(bx, by, bw, bh);
  ctx.clip();
  ctx.filter = brightness < 1 ? `blur(${blurPx}px) brightness(${brightness})` : `blur(${blurPx}px)`;
  ctx.drawImage(off, bx - blurPx, by - blurPx, bw + blurPx * 2, bh + blurPx * 2);
  ctx.filter = "none";
  ctx.restore();
}

function drawVideoFrameWithLook(
  ctx: CanvasRenderingContext2D,
  video: HTMLVideoElement,
  width: number,
  height: number,
  look: Look,
  collageTopImage: HTMLImageElement | null = null,
  collageBottomImage: HTMLImageElement | null = null,
  posterBackgroundImage: HTMLImageElement | null = null,
  elapsedSec = 0,
) {
  const vw = video.videoWidth || width;
  const vh = video.videoHeight || height;
  const zoom = Math.max(1, Math.min(1.5, look.zoom || 1));

  ctx.fillStyle = "#080b12";
  ctx.fillRect(0, 0, width, height);

  const drawTransformed = (
    dx: number,
    dy: number,
    dw: number,
    dh: number,
    clipRect?: { x: number; y: number; w: number; h: number },
  ) => {
    ctx.save();
    if (clipRect) {
      ctx.beginPath();
      ctx.rect(clipRect.x, clipRect.y, clipRect.w, clipRect.h);
      ctx.clip();
    }
    const cx = dx + dw / 2;
    const cy = dy + dh / 2;
    ctx.translate(cx, cy);
    if (look.mirror) ctx.scale(-zoom, zoom);
    else ctx.scale(zoom, zoom);
    ctx.drawImage(video, -dw / 2, -dh / 2, dw, dh);
    ctx.restore();
  };

  const applyBottomSubBlur = (region: { x: number; y: number; width: number; height: number }) => {
    if (!look.blurSourceSubs) return;
    const bandStartPct = Math.max(0, Math.min(98, look.blurBandY ?? 78)) / 100;
    const bandHeightPct = Math.max(
      2,
      Math.min(100 - bandStartPct * 100, look.blurBandHeight ?? 18),
    ) / 100;
    const bandY = Math.max(region.y, Math.min(region.y + region.height, Math.round(region.y + region.height * bandStartPct)));
    const bandBottom = Math.min(region.y + region.height, Math.round(region.y + region.height * (bandStartPct + bandHeightPct)));
    const bandH = Math.max(1, bandBottom - bandY);
    if (bandH <= 0 || region.width <= 0) return;
    ctx.save();
    ctx.beginPath();
    ctx.rect(region.x, bandY, region.width, bandH);
    ctx.clip();
    if (look.blurSourceSubsStyle === "solid") {
      ctx.fillStyle = "rgba(16, 19, 29, 0.92)";
      ctx.fillRect(region.x, bandY, region.width, bandH);
      ctx.strokeStyle = "rgba(250, 204, 21, 0.28)";
      ctx.lineWidth = Math.max(1, Math.round(width / 720));
      ctx.beginPath();
      ctx.moveTo(region.x, bandY + ctx.lineWidth / 2);
      ctx.lineTo(region.x + region.width, bandY + ctx.lineWidth / 2);
      ctx.moveTo(region.x, bandY + bandH - ctx.lineWidth / 2);
      ctx.lineTo(region.x + region.width, bandY + bandH - ctx.lineWidth / 2);
      ctx.stroke();
    } else {
      applyCanvasRegionBlur(ctx, region.x, bandY, region.width, bandH, 16, 0.78);
      ctx.fillStyle = "rgba(12, 16, 25, 0.14)";
      ctx.fillRect(region.x, bandY, region.width, bandH);
      ctx.strokeStyle = "rgba(255, 255, 255, 0.18)";
      ctx.lineWidth = Math.max(1, Math.round(width / 900));
      ctx.strokeRect(region.x, bandY, region.width, bandH);
    }
    ctx.restore();
  };

  const drawHookLine = (
    text: string,
    color: string,
    configuredSize: number,
    yPercent: number,
    backdrop: boolean,
    elapsedSec: number,
  ) => {
    const cleanText = text.trim();
    if (!cleanText) return;
    const hookFontSize = Math.round((width / 720) * configuredSize);
    // Align vertically with StudioPreviewStage (`top: ${yPercent}%`, `translateY(-10%)`)
    const centerY = Math.max(hookFontSize + 2, Math.min(height - 4, height * (Math.max(4, Math.min(92, yPercent)) / 100) + hookFontSize * 0.35));
    ctx.save();
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = `800 ${hookFontSize}px "${resolveFontFamily(look.fontId)}", "Noto Sans Myanmar", sans-serif`;
    const textWidth = Math.min(width - 48, ctx.measureText(cleanText).width);
    if (backdrop) {
      ctx.fillStyle = "rgba(0, 0, 0, 0.66)";
      ctx.fillRect((width - textWidth - 24) / 2, centerY - hookFontSize * 0.7, textWidth + 24, hookFontSize * 1.4);
    }
    drawAnimatedTextFrame(ctx, cleanText, look.textAnimation, elapsedSec, {
      x: width / 2,
      y: centerY,
      maxWidth: width - 48,
      font: `800 ${hookFontSize}px "${resolveFontFamily(look.fontId)}", "Noto Sans Myanmar", sans-serif`,
      fontSize: hookFontSize,
      color,
      strokeColor: "#000000",
      strokeWidth: Math.max(2, hookFontSize * 0.1),
      align: "center",
      baseline: "middle",
    });
    ctx.restore();
  };

  if (look.layout === "collage_3stack") {
    const topH = Math.round(height * 0.28);
    const midH = Math.round(height * 0.38);
    const bottomY = topH + midH;
    const drawCover = (source: CanvasImageSource, sw: number, sh: number, y: number, panelH: number, effect: "blur" | "bw" | "warm" | "zoom" | "none" = "none", mirror = false) => {
      const scale = Math.max(width / sw, panelH / sh) * (effect === "zoom" ? 1.25 : 1);
      const dw = sw * scale;
      const dh = sh * scale;
      ctx.save();
      ctx.beginPath(); ctx.rect(0, y, width, panelH); ctx.clip();
      ctx.filter = effect === "blur" ? "blur(14px) brightness(.65)" : effect === "bw" ? "grayscale(1) contrast(1.2)" : effect === "warm" ? "sepia(.35) saturate(1.2)" : "none";
      if (mirror) { ctx.translate(width, 0); ctx.scale(-1, 1); }
      ctx.drawImage(source, (width - dw) / 2, y + (panelH - dh) / 2, dw, dh);
      ctx.restore();
    };
    drawCover(look.fbPoster.topFill === "upload" && collageTopImage ? collageTopImage : video,
      look.fbPoster.topFill === "upload" && collageTopImage ? collageTopImage.naturalWidth : vw,
      look.fbPoster.topFill === "upload" && collageTopImage ? collageTopImage.naturalHeight : vh, 0, topH,
      look.fbPoster.topFill !== "upload" || !collageTopImage ? "blur" : "none");
    ctx.fillStyle = "rgba(0,0,0,.32)"; ctx.fillRect(0, 0, width, topH);
    const midEffect = look.fbPoster.collageClipStyle === "bw_contrast" ? "bw" : look.fbPoster.collageClipStyle === "warm_film" ? "warm" : look.fbPoster.collageClipStyle === "zoom_crop" ? "zoom" : "none";
    drawCover(video, vw, vh, topH, midH, midEffect, look.mirror);
    drawCover(look.fbPoster.bottomFill === "upload" && collageBottomImage ? collageBottomImage : video,
      look.fbPoster.bottomFill === "upload" && collageBottomImage ? collageBottomImage.naturalWidth : vw,
      look.fbPoster.bottomFill === "upload" && collageBottomImage ? collageBottomImage.naturalHeight : vh, bottomY, height - bottomY,
      look.fbPoster.bottomFill !== "upload" || !collageBottomImage ? "blur" : "none");
    ctx.fillStyle = "rgba(0,0,0,.2)"; ctx.fillRect(0, bottomY, width, height - bottomY);
    if (look.fbPoster.hookLinesEnabled !== false && look.fbPoster.hookLine1Enabled !== false) {
      drawHookLine(look.fbPoster.hookLine1, look.fbPoster.hookLine1Color, look.fbPoster.hookLine1Size, look.fbPoster.hookLine1YPercent, look.fbPoster.hookLine1Backdrop, elapsedSec);
    }
    if (look.fbPoster.hookLinesEnabled !== false && look.fbPoster.hookLine2Enabled !== false) {
      drawHookLine(look.fbPoster.hookLine2, look.fbPoster.hookLine2Color, look.fbPoster.hookLine2Size, look.fbPoster.hookLine2YPercent, look.fbPoster.hookLine2Backdrop, elapsedSec);
    }
    if (look.fbPoster.titleTagEnabled !== false && look.fbPoster.seriesTitle.trim()) {
      ctx.save();
      ctx.textAlign = "left";
      ctx.font = `700 ${Math.max(10, Math.round(width * 0.025))}px sans-serif`;
      ctx.fillStyle = "#FFFFFF";
      ctx.fillText(look.fbPoster.seriesTitle.trim(), 12, height - 12, width - 24);
      ctx.restore();
    }
    return;
  }

  if (look.layout === "fb_poster_bg") {
    const grad = ctx.createLinearGradient(0, 0, 0, height);
    grad.addColorStop(0, "#111827");
    grad.addColorStop(0.5, "#05070c");
    grad.addColorStop(1, "#111827");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);

    if (look.fbPoster.bgMode !== "auto_blur" && posterBackgroundImage) {
      ctx.save();
      const bgScale = Math.max(width / posterBackgroundImage.naturalWidth, height / posterBackgroundImage.naturalHeight);
      const bw = posterBackgroundImage.naturalWidth * bgScale;
      const bh = posterBackgroundImage.naturalHeight * bgScale;
      ctx.filter = `blur(${Math.max(0, Math.min(40, look.fbPoster.bgBlur))}px) brightness(${Math.max(0.15, 1 - look.fbPoster.bgDim)})`;
      ctx.drawImage(posterBackgroundImage, (width - bw) / 2, (height - bh) / 2, bw, bh);
      ctx.restore();
    } else if (look.fbPoster.bgMode === "auto_blur") {
      ctx.save();
      const bgScale = Math.max(width / vw, height / vh);
      const bw = vw * bgScale;
      const bh = vh * bgScale;
      ctx.filter = `blur(${Math.max(4, Math.min(24, look.fbPoster.bgBlur || 12))}px) brightness(${Math.max(0.25, 1 - (look.fbPoster.bgDim || 0.4))})`;
      ctx.drawImage(video, (width - bw) / 2, (height - bh) / 2, bw, bh);
      ctx.restore();
    }

    const stripH = Math.max(2, Math.floor((width * 9) / 16) & ~1);
    const stripY = Math.round((height - stripH) / 2);
    const stripScale = Math.max(width / vw, stripH / vh);
    const sw = vw * stripScale;
    const sh = vh * stripScale;
    drawTransformed((width - sw) / 2, stripY + (stripH - sh) / 2, sw, sh, {
      x: 0,
      y: stripY,
      w: width,
      h: stripH,
    });
    applyBottomSubBlur({ x: 0, y: stripY, width, height: stripH });

    if (look.fbPoster.hookLinesEnabled !== false && look.fbPoster.hookLine1Enabled !== false) {
      drawHookLine(look.fbPoster.hookLine1, look.fbPoster.hookLine1Color, look.fbPoster.hookLine1Size, look.fbPoster.hookLine1YPercent, look.fbPoster.hookLine1Backdrop, elapsedSec);
    }
    if (look.fbPoster.hookLinesEnabled !== false && look.fbPoster.hookLine2Enabled !== false) {
      drawHookLine(look.fbPoster.hookLine2, look.fbPoster.hookLine2Color, look.fbPoster.hookLine2Size, look.fbPoster.hookLine2YPercent, look.fbPoster.hookLine2Backdrop, elapsedSec);
    }
    if (look.fbPoster.titleTagEnabled !== false && look.fbPoster.titleTag.trim()) {
      const tSize = Math.max(18, Math.round((width / 720) * 24));
      ctx.save();
      ctx.font = `700 ${tSize}px "${resolveFontFamily(look.fontId)}", "Noto Sans Myanmar", sans-serif`;
      ctx.textAlign = "center";
      ctx.lineWidth = 4;
      ctx.strokeStyle = "#000000";
      ctx.fillStyle = "#FDE047";
      ctx.strokeText(look.fbPoster.titleTag.trim(), width / 2, stripY - 18, width - 64);
      ctx.fillText(look.fbPoster.titleTag.trim(), width / 2, stripY - 18, width - 64);
      ctx.restore();
    }
    return;
  }

  if (look.frameBg === "blur_fill") {
    ctx.save();
    const bgScale = Math.max(width / vw, height / vh);
    const bw = vw * bgScale;
    const bh = vh * bgScale;
    ctx.filter = `blur(${Math.max(4, Math.min(28, look.blurStrength || 14))}px) brightness(${Math.max(0.3, 1 - (look.frameDim || 0.38))})`;
    ctx.drawImage(video, (width - bw) / 2, (height - bh) / 2, bw, bh);
    ctx.restore();

    const fgScale = Math.min(width / vw, height / vh);
    const dw = vw * fgScale;
    const dh = vh * fgScale;
    const fgX = (width - dw) / 2;
    const fgY = (height - dh) / 2;
    drawTransformed(fgX, fgY, dw, dh);
    applyBottomSubBlur({ x: fgX, y: fgY, width: dw, height: dh });
    return;
  }

  const scale = Math.min(width / vw, height / vh);
  const dw = vw * scale;
  const dh = vh * scale;
  drawTransformed((width - dw) / 2, (height - dh) / 2, dw, dh);
  applyBottomSubBlur({ x: 0, y: 0, width, height });
}

function drawEditorHookLines(
  ctx: CanvasRenderingContext2D,
  hookLines: BrowserRenderInput["editorHookLines"],
  width: number,
  height: number,
) {
  if (!hookLines) return;
  for (const line of [hookLines.line1, hookLines.line2]) {
    const text = line.text.trim();
    if (!line.enabled || !text) continue;
    const fontSize = Math.max(14, Math.round((width / 720) * line.size));
    const y = Math.max(fontSize + 2, Math.min(height - 4, height * (line.yPercent / 100)));
    ctx.save();
    ctx.font = `800 ${fontSize}px "Noto Sans Myanmar", sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const textWidth = Math.min(width - 48, ctx.measureText(text).width);
    if (line.backdrop) {
      ctx.fillStyle = "rgba(0,0,0,.66)";
      ctx.fillRect((width - textWidth - 24) / 2, y - fontSize * 0.7, textWidth + 24, fontSize * 1.4);
    }
    ctx.lineWidth = Math.max(2, fontSize * 0.1);
    ctx.strokeStyle = "#000000";
    ctx.fillStyle = line.color;
    ctx.strokeText(text, width / 2, y, width - 48);
    ctx.fillText(text, width / 2, y, width - 48);
    ctx.restore();
  }
}

function drawCaptionFrame(
  ctx: CanvasRenderingContext2D,
  text: string,
  width: number,
  height: number,
  look: Look,
  outTimeSec: number,
  totalSec: number,
  captionElapsedSec: number,
) {
  const fontFamily = resolveFontFamily(look.fontId);

  if (look.logo.enabled) {
    const logoText = look.logo.text.trim() || "ALICE Recap";
    const logoSize = Math.max(16, Math.round((Math.min(width, height) / 720) * 20));
    ctx.save();
    ctx.globalAlpha = Math.max(0.15, Math.min(1, look.logo.opacity));
    ctx.font = `700 ${logoSize}px "${fontFamily}", sans-serif`;
    ctx.fillStyle = "#FFFFFF";
    ctx.strokeStyle = "rgba(0,0,0,0.85)";
    ctx.lineWidth = 3;
    const isRight = look.logo.corner === "tr" || look.logo.corner === "br";
    const isBottom = look.logo.corner === "bl" || look.logo.corner === "br";
    ctx.textAlign = isRight ? "right" : "left";
    const lx = isRight ? width - 24 : 24;
    const ly = isBottom ? height - 28 : 34;
    ctx.strokeText(logoText, lx, ly);
    ctx.fillText(logoText, lx, ly);
    ctx.restore();
  } else if (look.watermark) {
    ctx.save();
    ctx.font = "600 18px sans-serif";
    ctx.fillStyle = "rgba(255,255,255,0.68)";
    ctx.textAlign = "right";
    ctx.fillText("ALICE Recap", width - 24, 38);
    ctx.restore();
  }

  if (look.introText.trim() && outTimeSec <= 2.5) {
    ctx.save();
    const px = Math.round((height / 720) * 26);
    ctx.font = `700 ${px}px "${fontFamily}", "Noto Sans Myanmar", sans-serif`;
    ctx.textAlign = "center";
    ctx.lineWidth = 4;
    ctx.strokeStyle = "#000000";
    ctx.fillStyle = "#FFFFFF";
    ctx.strokeText(look.introText.trim(), width / 2, height * 0.1, width - 48);
    ctx.fillText(look.introText.trim(), width / 2, height * 0.1, width - 48);
    ctx.restore();
  }

  if (look.outroText.trim() && totalSec > 2.5 && outTimeSec >= totalSec - 2.5) {
    ctx.save();
    const px = Math.round((height / 720) * 26);
    ctx.font = `700 ${px}px "${fontFamily}", "Noto Sans Myanmar", sans-serif`;
    ctx.textAlign = "center";
    ctx.lineWidth = 4;
    ctx.strokeStyle = "#000000";
    ctx.fillStyle = "#FFFFFF";
    ctx.strokeText(look.outroText.trim(), width / 2, height * 0.5, width - 48);
    ctx.fillText(look.outroText.trim(), width / 2, height * 0.5, width - 48);
    ctx.restore();
  }

  if (look.subtitleLang === "none" || !text.trim()) return;

  const isPosterBg = look.layout === "fb_poster_bg";
  // Match StudioPreviewStage font scaling (~16px at 100% in ~270px preview width)
  const scaleFactor = Math.max(0.65, Math.min(1.6, (look.captionStyle.size ?? 100) / 100));
  const basePx = isPosterBg
    ? Math.max(18, Math.round((width / 720) * 34 * scaleFactor))
    : Math.max(18, Math.round((Math.min(width, height) / 720) * 38 * scaleFactor));
  const weight = look.captionStyle.bold === false ? "500" : "700";

  ctx.save();
  ctx.font = `${weight} ${basePx}px "${fontFamily}", "Noto Sans Myanmar", "Noto Sans Thai", sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  const blurBandY = Math.max(0, Math.min(98, look.blurBandY ?? 78));
  const blurBandH = Math.max(2, Math.min(100 - blurBandY, look.blurBandHeight ?? 18));
  const subtitleY = look.captionStyle.verticalPct ?? look.captionStyle.subtitleYPercent;
  const configuredY =
    typeof subtitleY === "number" && Number.isFinite(subtitleY)
      ? height * (Math.max(8, Math.min(92, subtitleY)) / 100)
      : look.captionStyle.position === "top"
        ? height * 0.14
        : look.captionStyle.position === "middle"
          ? height * 0.5
          : isPosterBg
            ? height * 0.82
            : height * 0.87;
  const y =
    look.blurSourceSubs && look.captionStyle.subOverBlur
      ? height * (Math.max(4, Math.min(96, blurBandY + blurBandH / 2)) / 100)
      : configuredY;

  const formatted = look.captionStyle.uppercase ? text.toUpperCase() : text;
  const lines = formatted.split("\n").slice(0, look.captionStyle.maxLines);

  if (look.captionStyle.boxBg && lines.length > 0) {
    const maxLineW = Math.min(
      width - 36,
      Math.max(...lines.map((l) => ctx.measureText(l).width)) + 28,
    );
    const boxH = lines.length * (basePx * 1.25) + 14;
    ctx.fillStyle = "rgba(0, 0, 0, 0.56)";
    drawRoundedRect(ctx, (width - maxLineW) / 2, y - basePx * 0.68, maxLineW, boxH, 10);
    ctx.fill();
  }

  lines.forEach((line, idx) => {
    const lineY = y + idx * (basePx * 1.25);
    const strokeW = look.captionStyle.strokeWidth ?? 4;
    drawAnimatedTextFrame(ctx, line, look.textAnimation, captionElapsedSec, {
      x: width / 2,
      y: lineY,
      maxWidth: width - 48,
      font: `${weight} ${basePx}px "${fontFamily}", "Noto Sans Myanmar", "Noto Sans Thai", sans-serif`,
      fontSize: basePx,
      color: look.captionStyle.color,
      strokeColor: look.captionStyle.strokeColor,
      strokeWidth: strokeW > 0 ? Math.max(2.5, strokeW * 1.6) : 0,
      align: "center",
      baseline: "middle",
    });
  });
  ctx.restore();
}

async function fetchAudioWithRetry(
  url: string,
  signal?: AbortSignal,
): Promise<{ res: Response | null; lastReason?: string }> {
  const attempts: RequestInit[] = [
    { credentials: "same-origin", cache: "no-store", signal },
    { mode: "cors", credentials: "omit", cache: "no-store", signal },
    { credentials: "omit", cache: "no-store", signal },
  ];
  let lastReason = "network error";
  for (let i = 0; i < attempts.length; i += 1) {
    try {
      const res = await fetch(url, attempts[i]);
      if (res.ok) return { res };
      lastReason = `HTTP ${res.status}`;
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") throw err;
      lastReason = err instanceof Error ? err.message : "CORS/network error";
    }
    if (i < attempts.length - 1) {
      await new Promise((r) => setTimeout(r, 800 * (i + 1)));
    }
  }
  return { res: null, lastReason };
}

async function decodeAndMixAudioToAacSamples(opts: {
  input: BrowserRenderInput;
  timeline: ReturnType<typeof resolveRecapTimelinePlan>;
  aacCfg: { sampleRate: number; numberOfChannels: number; bitrate: number };
}): Promise<{ samples: EncodedAudioSample[]; narrationDurationSec: number | null }> {
  const { input, timeline, aacCfg } = opts;
  const mix = resolveAudioMixPlan({
    mode: input.mode,
    look: input.look,
    hasSourceAudio: true,
    hasNarration: Boolean(input.audioUrl),
  });
  const sourceGain = Math.max(0, Math.min(1, input.audioGains?.source ?? mix.sourceGain));
  const narrationGain = Math.max(0, Math.min(1, input.audioGains?.narration ?? mix.narrationGain));
  const bgmGain = Math.max(0, Math.min(1, input.audioGains?.bgm ?? 0));

  if (sourceGain <= 0 && narrationGain <= 0 && (!input.bgmUrl || bgmGain <= 0)) {
    return { samples: [], narrationDurationSec: null };
  }

  if (typeof OfflineAudioContext === "undefined") {
    throw new ApiError("RENDER_UNSUPPORTED_BROWSER", "OfflineAudioContext unavailable");
  }

  const totalSamples = Math.max(
    aacCfg.sampleRate,
    Math.ceil(timeline.totalDurationSec * aacCfg.sampleRate),
  );
  const offline = new OfflineAudioContext(
    aacCfg.numberOfChannels,
    totalSamples,
    aacCfg.sampleRate,
  );

  let hasAnyScheduledAudio = false;
  let narrationDurationSec: number | null = null;

  if (narrationGain > 0 && input.audioUrl) {
    const narFetch = await fetchAudioWithRetry(input.audioUrl, input.signal);
    if (narFetch.res) {
      try {
        const narBuf = await narFetch.res.arrayBuffer();
        const decodedNar = await offline.decodeAudioData(narBuf);
        narrationDurationSec =
          Number.isFinite(decodedNar.duration) && decodedNar.duration > 0
            ? decodedNar.duration
            : null;
        const narSrc = offline.createBufferSource();
        narSrc.buffer = decodedNar;
        const narGain = offline.createGain();
        narGain.gain.value = narrationGain;
        narSrc.connect(narGain);
        narGain.connect(offline.destination);
        narSrc.start(0);
        hasAnyScheduledAudio = true;
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") throw err;
        input.onProgress?.(13, "Narration audio could not be decoded — continuing without it");
      }
    } else {
      input.onProgress?.(
        13,
        `Narration audio fetch failed (${narFetch.lastReason ?? "CORS/network"}) — continuing without it`,
      );
    }
  }

  if (sourceGain > 0 && input.videoUrl) {
    let decodedVideoAudio: AudioBuffer | null = null;
    try {
      const vidRes = await fetch(input.videoUrl, {
        credentials: "same-origin",
        signal: input.signal,
      });
      if (vidRes.ok) {
        const cl = Number(vidRes.headers.get("content-length") || "0");
        // Protect browser heap from multi-hundred-MB full decode if file is huge
        if (cl > 350 * 1024 * 1024) {
          throw new ApiError(
            "RENDER_UNSUPPORTED_BROWSER",
            "Video too large for in-memory WebAudio decode — trying next render tier",
          );
        }
        const vidBuf = await vidRes.arrayBuffer();
        if (vidBuf.byteLength > 350 * 1024 * 1024) {
          throw new ApiError(
            "RENDER_UNSUPPORTED_BROWSER",
            "Video too large for in-memory WebAudio decode — trying next render tier",
          );
        }
        decodedVideoAudio = await offline.decodeAudioData(vidBuf).catch(() => null);
      }
    } catch (err) {
      if (err instanceof ApiError) throw err;
      if (err instanceof DOMException && err.name === "AbortError") throw err;
      decodedVideoAudio = null;
    }

    if (decodedVideoAudio) {
      const srcGainNode = offline.createGain();
      srcGainNode.gain.value = sourceGain;
      srcGainNode.connect(offline.destination);

      if (timeline.isClipped) {
        for (const clip of timeline.clips) {
          if (clip.srcStart >= decodedVideoAudio.duration) continue;
          const availDur = Math.min(
            clip.srcEnd - clip.srcStart,
            decodedVideoAudio.duration - clip.srcStart,
          );
          if (availDur <= 0.05) continue;
          const segSrc = offline.createBufferSource();
          segSrc.buffer = decodedVideoAudio;
          segSrc.playbackRate.value = clip.speed;
          segSrc.connect(srcGainNode);
          segSrc.start(clip.outStart, clip.srcStart, availDur);
          hasAnyScheduledAudio = true;
        }
      } else {
        const srcNode = offline.createBufferSource();
        srcNode.buffer = decodedVideoAudio;
        srcNode.playbackRate.value = Math.max(0.5, Math.min(2, input.look.speed || 1));
        srcNode.connect(srcGainNode);
        srcNode.start(0);
        hasAnyScheduledAudio = true;
      }
    } else if (!hasAnyScheduledAudio && narrationGain <= 0 && (!input.bgmUrl || bgmGain <= 0)) {
      // If source video has no audio track (silent clip) and no narration is needed, return empty audio
      return { samples: [], narrationDurationSec };
    }
  }

  if (input.bgmUrl && bgmGain > 0) {
    const bgmFetch = await fetchAudioWithRetry(input.bgmUrl, input.signal);
    if (bgmFetch.res) {
      try {
        const decodedBgm = await offline.decodeAudioData(await bgmFetch.res.arrayBuffer());
        const bgmSrc = offline.createBufferSource();
        bgmSrc.buffer = decodedBgm;
        bgmSrc.loop = true;
        const bgmGainNode = offline.createGain();
        bgmGainNode.gain.value = bgmGain;
        bgmSrc.connect(bgmGainNode);
        bgmGainNode.connect(offline.destination);
        bgmSrc.start(0);
        hasAnyScheduledAudio = true;
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") throw err;
        input.onProgress?.(13, "BGM track could not be decoded — continuing without it");
      }
    } else {
      input.onProgress?.(
        13,
        `BGM track fetch failed (${bgmFetch.lastReason ?? "CORS/network"}) — continuing without it`,
      );
    }
  }

  if (!hasAnyScheduledAudio) return { samples: [], narrationDurationSec };

  const rendered = await offline.startRendering();
  const encodedAudio: EncodedAudioSample[] = [];
  let audioErr: unknown = null;

  const aEncoder = new AudioEncoder({
    output: (chunk, meta) => {
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      const ascConfig = meta?.decoderConfig?.description
        ? new Uint8Array(meta.decoderConfig.description as ArrayBuffer)
        : undefined;
      encodedAudio.push({
        data,
        timestampUs: chunk.timestamp,
        durationUs: chunk.duration ?? Math.round((1024 / aacCfg.sampleRate) * 1_000_000),
        ascConfig,
      });
    },
    error: (err) => {
      audioErr = err;
    },
  });

  aEncoder.configure({
    codec: "mp4a.40.2",
    sampleRate: aacCfg.sampleRate,
    numberOfChannels: aacCfg.numberOfChannels,
    bitrate: aacCfg.bitrate,
  });

  try {
    const ch0 = rendered.getChannelData(0);
    const ch1 = rendered.numberOfChannels > 1 ? rendered.getChannelData(1) : ch0;
    const frameChunk = 1024;
    for (let offset = 0; offset < rendered.length; offset += frameChunk) {
      if (input.signal?.aborted) throw new DOMException("Cancelled", "AbortError");
      if (audioErr) throw new ApiError("RENDER_OOM", "Browser AAC encoder error");

      const count = Math.min(frameChunk, rendered.length - offset);
      const planar = new Float32Array(count * 2);
      planar.set(ch0.subarray(offset, offset + count), 0);
      planar.set(ch1.subarray(offset, offset + count), count);

      const audioData = new AudioData({
        format: "f32-planar",
        sampleRate: aacCfg.sampleRate,
        numberOfFrames: count,
        numberOfChannels: 2,
        timestamp: Math.round((offset / aacCfg.sampleRate) * 1_000_000),
        data: planar,
      });
      try {
        aEncoder.encode(audioData);
      } finally {
        audioData.close();
      }
      if (aEncoder.encodeQueueSize > 16) {
        await aEncoder.flush();
      }
    }
    await aEncoder.flush();
  } finally {
    if (aEncoder.state !== "closed") aEncoder.close();
  }

  return { samples: encodedAudio, narrationDurationSec };
}

export async function renderWithBrowserWebCodecs(
  input: BrowserRenderInput,
): Promise<BrowserRenderResult> {
  if (!isBrowserRenderEnabled()) {
    throw new ApiError(
      "RENDER_UNSUPPORTED_BROWSER",
      "Browser WebCodecs rendering is disabled",
    );
  }

  const mixPlan = resolveAudioMixPlan({
    mode: input.mode,
    look: input.look,
    hasSourceAudio: true,
    hasNarration: Boolean(input.audioUrl),
  });
  const needsAudio =
    (input.audioGains?.source ?? mixPlan.sourceGain) > 0 ||
    (input.audioGains?.narration ?? mixPlan.narrationGain) > 0 ||
    Boolean(input.bgmUrl && (input.audioGains?.bgm ?? 0) > 0);
  const requestedDimensions = getEvenVideoDimensions(input.width, input.height);
  const fps = 24;
  const videoEncoderConfig = typeof VideoEncoder === "function"
    ? await resolveSupportedVideoEncoderConfig(requestedDimensions.width, requestedDimensions.height, undefined, {
        bitrate: 2_200_000,
        framerate: fps,
      })
    : null;
  const outputDimensions = videoEncoderConfig
    ? getEvenVideoDimensions(videoEncoderConfig.width, videoEncoderConfig.height)
    : requestedDimensions;
  // Continue with video-only output when AAC is unsupported; do not couple the
  // availability of VideoEncoder to the platform's optional AudioEncoder.
  const aacCfg = needsAudio ? await resolveSupportedAacConfig() : null;
  if (!videoEncoderConfig || typeof VideoFrame !== "function") {
    throw new ApiError(
      "RENDER_UNSUPPORTED_BROWSER",
      "WebCodecs H.264 video encoder unavailable",
    );
  }

  if (!input.videoUrl) {
    throw new ApiError("RENDER_UNSUPPORTED_BROWSER", "Missing source video URL for browser render");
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
  canvas.width = outputDimensions.width;
  canvas.height = outputDimensions.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new ApiError("RENDER_UNSUPPORTED_BROWSER", "2D Canvas context unavailable");
  }

  const videoDur =
    Number.isFinite(video.duration) && video.duration > 0
      ? video.duration
      : input.sourceVideoSeconds ?? input.durationSeconds;

  const timeline = resolveRecapTimelinePlan({
    mode: input.mode,
    durationSeconds: input.durationSeconds || videoDur,
    sourceVideoSeconds: input.sourceVideoSeconds ?? videoDur,
    look: input.look,
    recap: input.recap,
    recapClips: input.recapClips,
  });

  let encodedAudio: EncodedAudioSample[] = [];
  let narrationDurationSec: number | null = null;
  if (needsAudio && aacCfg) {
    input.onProgress?.(12, "Mixing aligned audio track in browser...");
    const audioResult = await decodeAndMixAudioToAacSamples({
      input,
      timeline,
      aacCfg,
    });
    encodedAudio = audioResult.samples;
    narrationDurationSec = audioResult.narrationDurationSec;
  }

  const totalSec = Math.max(
    1,
    narrationDurationSec &&
      narrationDurationSec > 1 &&
      narrationDurationSec < timeline.totalDurationSec - 1
      ? narrationDurationSec
      : timeline.totalDurationSec,
  );
  const totalFrames = Math.max(24, Math.min(3_600 * fps, Math.round(totalSec * fps)));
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

  const assertEncoderConfigured = () => {
    if (encoderError || encoder.state !== "configured") {
      const callbackMessage =
        encoderError && typeof encoderError === "object" && "message" in encoderError &&
        typeof encoderError.message === "string"
          ? encoderError.message
          : encoderError == null
            ? null
            : String(encoderError);
      throw new ApiError(
        "RENDER_UNSUPPORTED_BROWSER",
        callbackMessage ?? `VideoEncoder is not configured (state: ${encoder.state})`,
      );
    }
  };

  encoder.configure(videoEncoderConfig);
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  assertEncoderConfigured();

  const loadCollageImage = async (assetPath: string | null | undefined): Promise<HTMLImageElement | null> => {
    if (!assetPath) return null;
    const image = new Image();
    image.crossOrigin = "anonymous";
    image.src = `/api/look/poster?path=${encodeURIComponent(assetPath)}`;
    try {
      await new Promise<void>((resolve, reject) => {
        image.onload = () => resolve();
        image.onerror = () => reject(new Error("Collage image unavailable"));
      });
      return image;
    } catch { return null; }
  };
  const collageTopImage = input.look.layout === "collage_3stack" && input.look.fbPoster.topFill === "upload" ? await loadCollageImage(input.look.fbPoster.topImagePath) : null;
  const collageBottomImage = input.look.layout === "collage_3stack" && input.look.fbPoster.bottomFill === "upload" ? await loadCollageImage(input.look.fbPoster.bottomImagePath) : null;
  const posterBackgroundImage = input.look.layout === "fb_poster_bg" && input.look.fbPoster.bgMode !== "auto_blur" ? await loadCollageImage(input.look.fbPoster.bgImagePath) : null;
  let thumbBase64 = "";

  try {
    for (let i = 0; i < totalFrames; i += 1) {
      if (input.signal?.aborted) throw new DOMException("Cancelled", "AbortError");
      assertEncoderConfigured();
      await waitWhileTabHidden(input.signal);

      const outTimeSec = i / fps;
      const mapped = mapOutputTimeToSourceTime(timeline, outTimeSec);

      if (Number.isFinite(video.duration) && video.duration > 0) {
        const targetSeek = Math.min(video.duration - 0.01, Math.max(0, mapped.srcTimeSec));
        if (Math.abs(video.currentTime - targetSeek) > 0.005) {
          video.currentTime = targetSeek;
          await new Promise<void>((r) => {
            video.addEventListener("seeked", () => r(), { once: true });
            setTimeout(r, 150);
          });
        }
      }

      drawVideoFrameWithLook(ctx, video, outputDimensions.width, outputDimensions.height, input.look, collageTopImage, collageBottomImage, posterBackgroundImage, outTimeSec);
      if (input.blurBoxes && input.blurBoxes.length > 0) {
        for (const box of input.blurBoxes) {
          const bx = Math.round((Math.max(0, Math.min(100, box.xPct)) / 100) * outputDimensions.width);
          const by = Math.round((Math.max(0, Math.min(100, box.yPct)) / 100) * outputDimensions.height);
          const bw = Math.max(4, Math.round((Math.max(1, Math.min(100, box.wPct)) / 100) * outputDimensions.width));
          const bh = Math.max(4, Math.round((Math.max(1, Math.min(100, box.hPct)) / 100) * outputDimensions.height));
          const blurPx = Math.max(2, Math.min(40, box.blurPx || 14));
          applyCanvasRegionBlur(ctx, bx, by, bw, bh, blurPx, 1);
        }
      }
      drawEditorHookLines(ctx, input.editorHookLines, outputDimensions.width, outputDimensions.height);

      const activeSeg = input.segments.find((s) => outTimeSec >= s.start && outTimeSec <= s.end);
      const caption = activeSeg ? activeSeg.translated ?? activeSeg.text : "";
      drawCaptionFrame(
        ctx,
        caption,
        outputDimensions.width,
        outputDimensions.height,
        input.look,
        outTimeSec,
        totalSec,
        activeSeg ? Math.max(0, outTimeSec - activeSeg.start) : 0,
      );

      if (i === Math.min(12, Math.floor(totalFrames / 4))) {
        thumbBase64 = canvas.toDataURL("image/jpeg", 0.85);
      }

      assertEncoderConfigured();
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
        input.onProgress?.(
          15 + Math.round((i / totalFrames) * 72),
          `Encoding frame ${i}/${totalFrames}`,
        );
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

  input.onProgress?.(92, "Muxing MP4 container (video + audio)");
  const mp4Bytes = muxMp4({
    width: outputDimensions.width,
    height: outputDimensions.height,
    videoSamples: encodedVideo,
    audioSamples: encodedAudio,
    audioSampleRate: aacCfg?.sampleRate,
    audioChannels: aacCfg?.numberOfChannels,
  });

  return {
    blob: new Blob([mp4Bytes.buffer as ArrayBuffer], { type: "video/mp4" }),
    thumbBase64,
    durationSeconds: totalSec,
    engine: "browser-hw",
  };
}

/** Direct Canvas + WebCodecs renderer; intentionally independent of ffmpeg.wasm assets. */
export async function renderInBrowserCanvas(
  input: BrowserRenderInput,
): Promise<BrowserRenderResult> {
  return renderWithBrowserWebCodecs(input);
}
