export const TEXT_ANIMATION_PRESETS = [
  "none",
  "typewriter",
  "word-stagger",
  "marker-highlight",
  "pop-bounce",
  "rgb-glitch",
  "slide-reveal",
  "neon-pulse",
] as const;

export type TextAnimationPreset = (typeof TEXT_ANIMATION_PRESETS)[number];

export const TEXT_ANIMATION_OPTIONS: ReadonlyArray<{ value: TextAnimationPreset; label: string }> = [
  { value: "none", label: "Static Clean" },
  { value: "typewriter", label: "Typewriter Reveal" },
  { value: "word-stagger", label: "Word-by-Word Stagger Pop" },
  { value: "marker-highlight", label: "Kinetic Marker Highlight Sweep" },
  { value: "pop-bounce", label: "Spring Pop & Bounce" },
  { value: "rgb-glitch", label: "Cyberpunk RGB Glitch Shift" },
  { value: "slide-reveal", label: "Masked Upward Slide Reveal" },
  { value: "neon-pulse", label: "Cinema Neon Glow Pulse" },
];

const ANIMATION_DURATION_SEC: Record<TextAnimationPreset, number> = {
  none: 0,
  typewriter: 0.78,
  "word-stagger": 1.12,
  "marker-highlight": 0.88,
  "pop-bounce": 0.76,
  "rgb-glitch": 0.82,
  "slide-reveal": 0.7,
  "neon-pulse": 1.25,
};

const clamp01 = (value: number) => Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));

/** A stable, timestamp-driven animation phase shared by preview and exported frames. */
export function getTextAnimationProgress(
  preset: TextAnimationPreset,
  elapsedSec: number,
): number {
  if (preset === "none") return 1;
  return clamp01(Math.max(0, elapsedSec) / ANIMATION_DURATION_SEC[preset]);
}

export function getTextAnimationCssClass(preset: TextAnimationPreset): string {
  return preset === "none" ? "" : `kinetic-text kinetic-text-${preset}`;
}

/** Freeze a CSS keyframe animation at the same elapsed timestamp used by Canvas export. */
export function getTextAnimationCssTiming(
  preset: TextAnimationPreset,
  elapsedSec: number,
): Record<string, string> {
  if (preset === "none") return {};
  const durationSec = ANIMATION_DURATION_SEC[preset];
  const time = Math.max(0, Math.min(durationSec, Number.isFinite(elapsedSec) ? elapsedSec : 0));
  return {
    animationDelay: `-${time.toFixed(4)}s`,
    animationPlayState: "paused",
    animationFillMode: "both",
  };
}

export type AnimatedTextCanvasStyle = {
  x?: number;
  y?: number;
  maxWidth?: number;
  font?: string;
  fontSize?: number;
  color?: string;
  strokeColor?: string;
  strokeWidth?: number;
  align?: CanvasTextAlign;
  baseline?: CanvasTextBaseline;
  lineHeight?: number;
  markerColor?: string;
  backdrop?: boolean;
  backdropColor?: string;
};

function drawText(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, maxWidth: number | undefined) {
  if (maxWidth && maxWidth > 0) {
    if (ctx.lineWidth > 0) ctx.strokeText(text, x, y, maxWidth);
    ctx.fillText(text, x, y, maxWidth);
  } else {
    if (ctx.lineWidth > 0) ctx.strokeText(text, x, y);
    ctx.fillText(text, x, y);
  }
}

/**
 * Draw a deterministic kinetic text frame. No timers, randomness, DOM, server APIs,
 * or mutable animation state are used; callers can render any timestamp directly.
 */
export function drawAnimatedTextFrame(
  ctx: CanvasRenderingContext2D,
  text: string,
  preset: TextAnimationPreset,
  elapsedSec: number,
  style: AnimatedTextCanvasStyle = {},
): void {
  const content = text.trim();
  if (!content) return;
  const progress = getTextAnimationProgress(preset, elapsedSec);
  if (progress <= 0 && preset !== "rgb-glitch" && preset !== "neon-pulse") return;

  const x = style.x ?? ctx.canvas.width / 2;
  const y = style.y ?? ctx.canvas.height / 2;
  const align = style.align ?? "center";
  const baseline = style.baseline ?? "middle";
  const fontSize = Math.max(1, style.fontSize ?? 42);
  const maxWidth = style.maxWidth;
  const lines = content.split("\n");
  const lineHeight = style.lineHeight ?? fontSize * 1.2;
  const firstY = y - ((lines.length - 1) * lineHeight) / 2;

  ctx.save();
  ctx.font = style.font ?? `700 ${fontSize}px sans-serif`;
  ctx.textAlign = align;
  ctx.textBaseline = baseline;
  ctx.fillStyle = style.color ?? "#FFFFFF";
  ctx.strokeStyle = style.strokeColor ?? "#000000";
  ctx.lineWidth = Math.max(0, style.strokeWidth ?? 0);

  const measuredWidth = Math.min(maxWidth ?? Number.POSITIVE_INFINITY, Math.max(...lines.map((line) => ctx.measureText(line).width)));
  if (style.backdrop) {
    ctx.fillStyle = style.backdropColor ?? "rgba(0,0,0,.66)";
    ctx.fillRect(x - measuredWidth / 2 - 12, firstY - fontSize * 0.7, measuredWidth + 24, lines.length * lineHeight + fontSize * 0.4);
    ctx.fillStyle = style.color ?? "#FFFFFF";
  }

  const centeredX = align === "center" ? x : align === "right" ? x - measuredWidth / 2 : x + measuredWidth / 2;
  const centerY = y;

  if (preset === "marker-highlight") {
    const sweepWidth = measuredWidth * progress;
    ctx.save();
    ctx.fillStyle = style.markerColor ?? "rgba(250,204,21,.48)";
    ctx.fillRect(x - measuredWidth / 2, firstY - fontSize * 0.58, sweepWidth, lines.length * lineHeight);
    ctx.restore();
  }

  if (preset === "pop-bounce") {
    const spring = Math.exp(-7.5 * progress) * Math.sin(progress * 15);
    const scale = progress >= 1 ? 1 : Math.max(0.35, 0.78 + 0.3 * progress + 0.16 * spring);
    ctx.translate(centeredX, centerY);
    ctx.scale(scale, scale);
    ctx.translate(-centeredX, -centerY + (1 - progress) * fontSize * 0.7 - spring * fontSize * 0.12);
  }

  if (preset === "slide-reveal" || preset === "typewriter") {
    ctx.save();
    const maxLineWidth = maxWidth ?? measuredWidth + fontSize;
    const top = firstY - fontSize;
    const clipHeight = preset === "slide-reveal" ? lines.length * lineHeight * progress : lines.length * lineHeight + fontSize;
    const clipWidth = preset === "typewriter" ? maxLineWidth * progress : maxLineWidth;
    ctx.beginPath();
    ctx.rect(x - maxLineWidth / 2, preset === "slide-reveal" ? top + (1 - progress) * lineHeight : top, clipWidth, clipHeight);
    ctx.clip();
    const slideY = preset === "slide-reveal" ? (1 - progress) * lineHeight : 0;
    lines.forEach((line, index) => drawText(ctx, line, x, firstY + index * lineHeight + slideY, maxWidth));
    ctx.restore();
  } else if (preset === "word-stagger") {
    const words = content.split(/(\s+)/).filter(Boolean);
    const totalWidth = ctx.measureText(content).width;
    let cursor = x - totalWidth / 2;
    for (let index = 0; index < words.length; index += 1) {
      const word = words[index]!;
      const wordWidth = ctx.measureText(word).width;
      if (!/^\s+$/.test(word)) {
        const wordProgress = clamp01((progress - index * 0.09) / Math.max(0.15, 1 - Math.max(0, words.length - 1) * 0.09));
        if (wordProgress > 0) {
          ctx.save();
          const pop = 0.82 + 0.18 * wordProgress + Math.sin(wordProgress * Math.PI) * 0.1;
          ctx.translate(cursor + wordWidth / 2, y + (1 - wordProgress) * fontSize * 0.35);
          ctx.scale(pop, pop);
          drawText(ctx, word, 0, 0, undefined);
          ctx.restore();
        }
      }
      cursor += wordWidth;
    }
  } else if (preset === "rgb-glitch") {
    const tick = Math.floor(Math.max(0, elapsedSec) * 18);
    const strength = tick % 5 < 2 ? Math.max(1, Math.round(fontSize * 0.055)) : 0;
    if (strength > 0) {
      ctx.save();
      ctx.globalAlpha = 0.72;
      ctx.fillStyle = "#00E5FF";
      lines.forEach((line, index) => ctx.fillText(line, x - strength, firstY + index * lineHeight, maxWidth));
      ctx.fillStyle = "#FF1744";
      lines.forEach((line, index) => ctx.fillText(line, x + strength, firstY + index * lineHeight, maxWidth));
      ctx.restore();
    }
    lines.forEach((line, index) => drawText(ctx, line, x, firstY + index * lineHeight, maxWidth));
  } else if (preset === "neon-pulse") {
    ctx.save();
    const pulse = 0.5 + 0.5 * Math.sin(Math.max(0, elapsedSec) * Math.PI * 3);
    ctx.shadowColor = style.color ?? "#67E8F9";
    ctx.shadowBlur = 8 + pulse * fontSize * 0.35;
    ctx.globalAlpha = 0.78 + pulse * 0.22;
    lines.forEach((line, index) => drawText(ctx, line, x, firstY + index * lineHeight, maxWidth));
    ctx.restore();
  } else {
    lines.forEach((line, index) => drawText(ctx, line, x, firstY + index * lineHeight, maxWidth));
  }

  ctx.restore();
}
