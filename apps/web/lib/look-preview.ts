export type PreviewFrameRect = Pick<DOMRect, "left" | "top" | "width" | "height">;

/** Clamp a dragged square logo to the visible preview frame, even outside captured pointer bounds. */
export function clampLogoPositionPct(
  clientX: number,
  clientY: number,
  rect: PreviewFrameRect,
  sizePct: number,
): { xPct: number; yPct: number } | null {
  if (![clientX, clientY, rect.left, rect.top, rect.width, rect.height, sizePct].every(Number.isFinite)) return null;
  if (rect.width <= 0 || rect.height <= 0) return null;

  const safeSizePct = Math.max(0, Math.min(100, sizePct));
  const logoSizePx = rect.width * (safeSizePct / 100);
  const halfWidthPct = safeSizePct / 2;
  const halfHeightPct = Math.min(50, (logoSizePx / rect.height) * 50);
  const clamp = (value: number, halfSize: number) =>
    Math.round(Math.max(halfSize, Math.min(100 - halfSize, value)));

  return {
    xPct: clamp(((clientX - rect.left) / rect.width) * 100, halfWidthPct),
    yPct: clamp(((clientY - rect.top) / rect.height) * 100, halfHeightPct),
  };
}
