/**
 * ALICE Recap — Client-side HTML5 Canvas Thumbnail Engine ($0 server compute).
 * Pure state helpers, Burmese Unicode text layout hygiene, safe-zone overlays,
 * 1-click Movie Recap presets, and deterministic canvas renderer.
 */

export type ThumbnailAspectRatio = "16:9" | "9:16" | "4:5" | "1:1";

export type ThumbnailFontFamily =
  | "Pyidaungsu"
  | "Noto Sans Myanmar"
  | "Padauk"
  | "Impact / Arial Black"
  | "Inter";

export type ThumbnailLayerType = "text" | "badge";

export type ThumbnailPresetId =
  | "youtube-yellow-stroke"
  | "red-ep-white-bold"
  | "tiktok-vertical-hook"
  | "neon-glow-drama";

export type ThumbnailGradientId =
  | "crimson-noir"
  | "midnight-cyan"
  | "golden-cinema"
  | "neon-violet"
  | "emerald-thriller";

export type ThumbnailFilters = {
  brightness: number; // 50..150 (%)
  contrast: number; // 50..150 (%)
  saturation: number; // 0..200 (%)
  blur: number; // 0..20 (px)
  zoom: number; // 1..2 (scale multiplier)
  vignette: number; // 0..85 (%)
};

export type ThumbnailBackground = {
  hasImage: boolean;
  imageName: string | null;
  gradientId: ThumbnailGradientId;
  filters: ThumbnailFilters;
};

export type ThumbnailLayer = {
  id: string;
  type: ThumbnailLayerType;
  text: string;
  x: number; // 0..100 (% of canvas width)
  y: number; // 0..100 (% of canvas height)
  scale: number; // 0.4..2.5
  fontFamily: ThumbnailFontFamily;
  fontSize: number; // base px before scale
  bold: boolean;
  italic: boolean;
  color: string;
  strokeColor: string;
  strokeWidth: number;
  shadowColor: string;
  shadowBlur: number;
  shadowOffsetY: number;
  glowColor: string;
  glowBlur: number;
  bgColor: string;
  bgOpacity: number; // 0..1
  bgRadius: number;
  paddingX: number;
  paddingY: number;
  maxWidthPct: number; // 20..95
  lineHeight: number; // enforced >= 1.35 for Burmese diacritics
  textAlign: "left" | "center" | "right";
};

export type ThumbnailState = {
  aspectRatio: ThumbnailAspectRatio;
  background: ThumbnailBackground;
  imageOverlay: { imageName: string; x: number; y: number; scale: number; opacity: number } | null;
  layers: ThumbnailLayer[];
  selectedLayerId: string | null;
  showSafeZones: boolean;
  activePresetId: ThumbnailPresetId | null;
};

export type LayerHitBox = {
  layerId: string;
  x: number;
  y: number;
  width: number;
  height: number;
  centerX: number;
  centerY: number;
};

export type SafeZoneGuideBox = {
  id: string;
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
  kind: "margin" | "blocked";
};

export const THUMBNAIL_RATIOS: ReadonlyArray<{
  id: ThumbnailAspectRatio;
  width: number;
  height: number;
  shortLabel: string;
}> = [
  { id: "16:9", width: 1280, height: 720, shortLabel: "16:9" },
  { id: "9:16", width: 1080, height: 1920, shortLabel: "9:16" },
  { id: "4:5", width: 1080, height: 1350, shortLabel: "4:5" },
  { id: "1:1", width: 1080, height: 1080, shortLabel: "1:1" },
];

export const THUMBNAIL_FONT_FAMILIES: ReadonlyArray<{
  id: ThumbnailFontFamily;
  label: string;
  stack: string;
}> = [
  {
    id: "Pyidaungsu",
    label: "Pyidaungsu (Burmese Standard)",
    stack: 'Pyidaungsu, "Noto Sans Myanmar", Padauk, sans-serif',
  },
  {
    id: "Noto Sans Myanmar",
    label: "Noto Sans Myanmar",
    stack: '"Noto Sans Myanmar", Pyidaungsu, Padauk, sans-serif',
  },
  {
    id: "Padauk",
    label: "Padauk (Myanmar Bold)",
    stack: 'Padauk, "Noto Sans Myanmar", Pyidaungsu, sans-serif',
  },
  {
    id: "Impact / Arial Black",
    label: "Impact / Arial Black",
    stack: 'Impact, "Arial Black", "Noto Sans Myanmar", sans-serif',
  },
  {
    id: "Inter",
    label: "Inter (Clean Sans)",
    stack: 'Inter, ui-sans-serif, system-ui, "Noto Sans Myanmar", sans-serif',
  },
];

export const BACKGROUND_GRADIENTS: ReadonlyArray<{
  id: ThumbnailGradientId;
  label: string;
  stops: [string, string, string];
  glow: string;
}> = [
  {
    id: "crimson-noir",
    label: "Crimson Noir",
    stops: ["#0b0509", "#3f0d22", "#090a14"],
    glow: "rgba(244, 63, 94, 0.32)",
  },
  {
    id: "midnight-cyan",
    label: "Midnight Thriller",
    stops: ["#040a14", "#0e2947", "#060b16"],
    glow: "rgba(56, 189, 248, 0.28)",
  },
  {
    id: "golden-cinema",
    label: "Golden Action",
    stops: ["#130a04", "#422408", "#0b090d"],
    glow: "rgba(250, 204, 21, 0.26)",
  },
  {
    id: "neon-violet",
    label: "Neon Drama",
    stops: ["#0d0518", "#350d54", "#0e081a"],
    glow: "rgba(217, 70, 239, 0.34)",
  },
  {
    id: "emerald-thriller",
    label: "Dark Mystery",
    stops: ["#04100d", "#0b362b", "#060b0d"],
    glow: "rgba(16, 185, 129, 0.25)",
  },
];

export const QUICK_RECAP_BADGES: ReadonlyArray<string> = [
  "EP-01",
  "FULL RECAP",
  "PART 1",
  "MUST WATCH",
  "🔥 VIRAL",
  "🎬 SPOILER",
  "😱 TWIST",
  "💔 DRAMA",
  "မြန်မာစာတန်းထိုး",
  "အပိုင်း (၁)",
];

export const DEFAULT_THUMBNAIL_FILTERS: ThumbnailFilters = {
  brightness: 100,
  contrast: 105,
  saturation: 110,
  blur: 0,
  zoom: 1,
  vignette: 35,
};

export const MIN_BURMESE_LINE_HEIGHT = 1.35;

export function parseAspectRatio(raw: unknown): ThumbnailAspectRatio {
  if (raw === "9:16" || raw === "4:5" || raw === "1:1" || raw === "16:9") return raw;
  return "16:9";
}

export function getCanvasDimensions(ratio: ThumbnailAspectRatio): {
  width: number;
  height: number;
} {
  const found = THUMBNAIL_RATIOS.find((r) => r.id === ratio);
  return found
    ? { width: found.width, height: found.height }
    : { width: 1280, height: 720 };
}

export function resolveFontStack(fontFamily: ThumbnailFontFamily): string {
  return (
    THUMBNAIL_FONT_FAMILIES.find((f) => f.id === fontFamily)?.stack ??
    'Pyidaungsu, "Noto Sans Myanmar", Padauk, sans-serif'
  );
}

export function clampFilters(input: Partial<ThumbnailFilters>): ThumbnailFilters {
  const clamp = (v: number, min: number, max: number) =>
    Math.min(max, Math.max(min, Number.isFinite(v) ? v : min));
  return {
    brightness: clamp(input.brightness ?? DEFAULT_THUMBNAIL_FILTERS.brightness, 50, 150),
    contrast: clamp(input.contrast ?? DEFAULT_THUMBNAIL_FILTERS.contrast, 50, 150),
    saturation: clamp(input.saturation ?? DEFAULT_THUMBNAIL_FILTERS.saturation, 0, 200),
    blur: clamp(input.blur ?? DEFAULT_THUMBNAIL_FILTERS.blur, 0, 20),
    zoom: clamp(input.zoom ?? DEFAULT_THUMBNAIL_FILTERS.zoom, 1, 2),
    vignette: clamp(input.vignette ?? DEFAULT_THUMBNAIL_FILTERS.vignette, 0, 85),
  };
}

export function buildCanvasFilterString(filters: ThumbnailFilters): string {
  const safe = clampFilters(filters);
  return `brightness(${safe.brightness}%) contrast(${safe.contrast}%) saturate(${safe.saturation}%) blur(${safe.blur}px)`;
}

let layerCounter = 1;
export function nextLayerId(prefix: ThumbnailLayerType = "text"): string {
  layerCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${layerCounter}`;
}

export function createTextLayer(overrides?: Partial<ThumbnailLayer>): ThumbnailLayer {
  return {
    id: overrides?.id ?? nextLayerId("text"),
    type: "text",
    text: "သစ္စာဖောက်တဲ့ ညတစ်ည\nTHE LAST BETRAYAL",
    x: 50,
    y: 72,
    scale: 1,
    fontFamily: "Pyidaungsu",
    fontSize: 74,
    bold: true,
    italic: false,
    color: "#FACC15",
    strokeColor: "#050507",
    strokeWidth: 10,
    shadowColor: "rgba(0, 0, 0, 0.85)",
    shadowBlur: 18,
    shadowOffsetY: 6,
    glowColor: "#FACC15",
    glowBlur: 0,
    bgColor: "#000000",
    bgOpacity: 0,
    bgRadius: 18,
    paddingX: 28,
    paddingY: 16,
    maxWidthPct: 86,
    lineHeight: 1.42,
    textAlign: "center",
    ...overrides,
  };
}

export function createBadgeLayer(overrides?: Partial<ThumbnailLayer>): ThumbnailLayer {
  return {
    id: overrides?.id ?? nextLayerId("badge"),
    type: "badge",
    text: "FULL RECAP",
    x: 20,
    y: 14,
    scale: 1,
    fontFamily: "Inter",
    fontSize: 38,
    bold: true,
    italic: false,
    color: "#FFFFFF",
    strokeColor: "#000000",
    strokeWidth: 0,
    shadowColor: "rgba(0, 0, 0, 0.65)",
    shadowBlur: 14,
    shadowOffsetY: 4,
    glowColor: "#F43F5E",
    glowBlur: 0,
    bgColor: "#E11D48",
    bgOpacity: 0.96,
    bgRadius: 16,
    paddingX: 26,
    paddingY: 12,
    maxWidthPct: 76,
    lineHeight: 1.38,
    textAlign: "center",
    ...overrides,
  };
}

export function createInitialThumbnailState(opts?: {
  title?: string | null;
  badge?: string | null;
  ratio?: string | null;
  locale?: "my" | "en";
}): ThumbnailState {
  const aspectRatio = parseAspectRatio(opts?.ratio);
  const badgeText = opts?.badge?.trim() || "FULL RECAP";
  const titleText =
    opts?.title?.trim() ||
    (opts?.locale === "en"
      ? "ONE NIGHT THAT CHANGED EVERYTHING\nFULL MOVIE RECAP"
      : "လူတိုင်းမထင်မှတ်ထားတဲ့ အလှည့်အပြောင်း\nMOVIE RECAP");

  const badgeLayer = createBadgeLayer({
    id: "badge-initial",
    text: badgeText,
    x: aspectRatio === "9:16" ? 50 : 21,
    y: aspectRatio === "9:16" ? 18 : 14,
  });

  const headlineLayer = createTextLayer({
    id: "text-initial",
    text: titleText,
    x: 50,
    y: aspectRatio === "9:16" ? 58 : 70,
    fontSize: aspectRatio === "9:16" ? 66 : 74,
    maxWidthPct: aspectRatio === "9:16" ? 80 : 86,
  });

  return {
    aspectRatio,
    background: {
      hasImage: false,
      imageName: null,
      gradientId: "crimson-noir",
      filters: { ...DEFAULT_THUMBNAIL_FILTERS },
    },
    imageOverlay: null,
    layers: [headlineLayer, badgeLayer],
    selectedLayerId: headlineLayer.id,
    showSafeZones: false,
    activePresetId: "youtube-yellow-stroke",
  };
}

export function addThumbnailLayer(
  state: ThumbnailState,
  type: ThumbnailLayerType,
  overrides?: Partial<ThumbnailLayer>,
): ThumbnailState {
  const count = state.layers.length;
  const offset = (count % 4) * 5;
  const layer =
    type === "badge"
      ? createBadgeLayer({
          x: Math.min(82, 24 + offset),
          y: Math.min(82, 16 + offset),
          ...overrides,
        })
      : createTextLayer({
          text: state.layers.length === 0 ? "HEADLINE TEXT" : "New Caption",
          x: 50,
          y: Math.min(84, 42 + offset),
          ...overrides,
        });
  return {
    ...state,
    layers: [...state.layers, layer],
    selectedLayerId: layer.id,
  };
}

export function updateThumbnailLayer(
  state: ThumbnailState,
  layerId: string,
  patch: Partial<ThumbnailLayer>,
): ThumbnailState {
  return {
    ...state,
    layers: state.layers.map((layer) => {
      if (layer.id !== layerId) return layer;
      const merged: ThumbnailLayer = {
        ...layer,
        ...patch,
      };
      // Enforce Burmese rendering hygiene bounds
      merged.lineHeight = Math.max(MIN_BURMESE_LINE_HEIGHT, merged.lineHeight);
      merged.scale = Math.min(2.5, Math.max(0.4, merged.scale));
      merged.x = Math.min(100, Math.max(0, merged.x));
      merged.y = Math.min(100, Math.max(0, merged.y));
      merged.bgOpacity = Math.min(1, Math.max(0, merged.bgOpacity));
      return merged;
    }),
  };
}

export function duplicateThumbnailLayer(state: ThumbnailState, layerId: string): ThumbnailState {
  const source = state.layers.find((l) => l.id === layerId);
  if (!source) return state;
  const copy: ThumbnailLayer = {
    ...source,
    id: nextLayerId(source.type),
    x: Math.min(92, source.x + 4),
    y: Math.min(92, source.y + 5),
  };
  const idx = state.layers.findIndex((l) => l.id === layerId);
  const next = [...state.layers];
  next.splice(idx + 1, 0, copy);
  return {
    ...state,
    layers: next,
    selectedLayerId: copy.id,
  };
}

export function deleteThumbnailLayer(state: ThumbnailState, layerId: string): ThumbnailState {
  const next = state.layers.filter((l) => l.id !== layerId);
  const selectedLayerId =
    state.selectedLayerId === layerId ? (next[next.length - 1]?.id ?? null) : state.selectedLayerId;
  return {
    ...state,
    layers: next,
    selectedLayerId,
  };
}

export function moveThumbnailLayer(
  state: ThumbnailState,
  layerId: string,
  direction: "forward" | "backward",
): ThumbnailState {
  const idx = state.layers.findIndex((l) => l.id === layerId);
  if (idx === -1) return state;
  const targetIdx = direction === "forward" ? idx + 1 : idx - 1;
  if (targetIdx < 0 || targetIdx >= state.layers.length) return state;
  const next = [...state.layers];
  const [item] = next.splice(idx, 1);
  if (!item) return state;
  next.splice(targetIdx, 0, item);
  return {
    ...state,
    layers: next,
  };
}

export function applyThumbnailPreset(
  state: ThumbnailState,
  presetId: ThumbnailPresetId,
): ThumbnailState {
  let nextAspectRatio = state.aspectRatio;
  let nextGradient = state.background.gradientId;

  const layers = state.layers.map((layer) => {
    if (presetId === "youtube-yellow-stroke") {
      if (layer.type === "badge") {
        return {
          ...layer,
          color: "#FFFFFF",
          bgColor: "#E11D48",
          bgOpacity: 0.96,
          strokeWidth: 0,
          glowBlur: 0,
          fontFamily: "Inter" as ThumbnailFontFamily,
          bold: true,
        };
      }
      return {
        ...layer,
        color: "#FACC15",
        strokeColor: "#000000",
        strokeWidth: 11,
        shadowColor: "rgba(0, 0, 0, 0.9)",
        shadowBlur: 20,
        glowBlur: 0,
        bgOpacity: 0,
        fontFamily: "Pyidaungsu" as ThumbnailFontFamily,
        bold: true,
        lineHeight: Math.max(MIN_BURMESE_LINE_HEIGHT, layer.lineHeight),
      };
    }

    if (presetId === "red-ep-white-bold") {
      nextGradient = "crimson-noir";
      if (layer.type === "badge") {
        return {
          ...layer,
          color: "#FFFFFF",
          bgColor: "#DC2626",
          bgOpacity: 1,
          bgRadius: 12,
          strokeWidth: 0,
          glowBlur: 0,
          fontFamily: "Impact / Arial Black" as ThumbnailFontFamily,
          bold: true,
        };
      }
      return {
        ...layer,
        color: "#FFFFFF",
        strokeColor: "#0A0A0F",
        strokeWidth: 9,
        shadowColor: "rgba(0, 0, 0, 0.92)",
        shadowBlur: 22,
        glowBlur: 0,
        bgColor: "#000000",
        bgOpacity: 0.45,
        bgRadius: 16,
        fontFamily: "Pyidaungsu" as ThumbnailFontFamily,
        bold: true,
        lineHeight: Math.max(MIN_BURMESE_LINE_HEIGHT, layer.lineHeight),
      };
    }

    if (presetId === "tiktok-vertical-hook") {
      nextAspectRatio = "9:16";
      nextGradient = "midnight-cyan";
      if (layer.type === "badge") {
        return {
          ...layer,
          x: 46,
          y: 22,
          color: "#090A0F",
          bgColor: "#FACC15",
          bgOpacity: 0.98,
          bgRadius: 999,
          strokeWidth: 0,
          glowBlur: 12,
          glowColor: "#FACC15",
          bold: true,
        };
      }
      return {
        ...layer,
        x: 46,
        y: 52,
        maxWidthPct: 76,
        color: "#FFFFFF",
        strokeColor: "#0F172A",
        strokeWidth: 6,
        bgColor: "#090D16",
        bgOpacity: 0.84,
        bgRadius: 24,
        glowColor: "#38BDF8",
        glowBlur: 10,
        fontFamily: "Noto Sans Myanmar" as ThumbnailFontFamily,
        bold: true,
        lineHeight: Math.max(1.45, layer.lineHeight),
      };
    }

    // "neon-glow-drama"
    nextGradient = "neon-violet";
    if (layer.type === "badge") {
      return {
        ...layer,
        color: "#F8FAFC",
        bgColor: "#9333EA",
        bgOpacity: 0.9,
        bgRadius: 16,
        glowColor: "#E879F9",
        glowBlur: 20,
        strokeColor: "#F472B6",
        strokeWidth: 2,
        bold: true,
      };
    }
    return {
      ...layer,
      color: "#FDF2F8",
      strokeColor: "#4C0519",
      strokeWidth: 5,
      glowColor: "#EC4899",
      glowBlur: 28,
      shadowColor: "rgba(56, 189, 248, 0.75)",
      shadowBlur: 16,
      bgOpacity: 0,
      fontFamily: "Padauk" as ThumbnailFontFamily,
      bold: true,
      lineHeight: Math.max(MIN_BURMESE_LINE_HEIGHT, layer.lineHeight),
    };
  });

  return {
    ...state,
    aspectRatio: nextAspectRatio,
    background: {
      ...state.background,
      gradientId: nextGradient,
    },
    layers,
    activePresetId: presetId,
  };
}

/**
 * Splits text into grapheme clusters without splitting Myanmar consonant +
 * virama + medial + upper/lower vowel/tone combinations so wrapped lines never
 * begin with an orphaned trailing Burmese diacritic or tone mark.
 */
const TRAILING_MYANMAR_MARKS = /^[\u102B-\u1030\u1032\u1036-\u103A\u103C-\u103E\u1087-\u108D]+$/;

export function segmentGraphemes(text: string): string[] {
  if (!text) return [];
  const raw =
    typeof Intl !== "undefined" && "Segmenter" in Intl
      ? Array.from(
          new Intl.Segmenter("my", { granularity: "grapheme" }).segment(text),
          (seg) => seg.segment,
        )
      : (text.match(/.\p{M}*/gu) ?? Array.from(text));

  const merged: string[] = [];
  for (const g of raw) {
    if (merged.length > 0 && TRAILING_MYANMAR_MARKS.test(g)) {
      merged[merged.length - 1] += g;
    } else {
      merged.push(g);
    }
  }
  return merged;
}

/**
 * Word-wraps text cleanly, falling back to grapheme-safe splitting only when
 * a continuous token (e.g. unspaced Burmese phrase) exceeds maxWidthPx.
 */
export function wrapTextLines(
  text: string,
  maxWidthPx: number,
  measureWidth: (candidate: string) => number,
): string[] {
  const safeMax = Math.max(40, maxWidthPx);
  const paragraphs = text.replace(/\r\n/g, "\n").split("\n");
  const lines: string[] = [];

  for (const para of paragraphs) {
    if (para.length === 0) {
      lines.push("");
      continue;
    }

    const words = para.split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      lines.push("");
      continue;
    }

    let current = "";
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (measureWidth(candidate) <= safeMax) {
        current = candidate;
        continue;
      }

      if (current) {
        lines.push(current);
        current = "";
      }

      if (measureWidth(word) <= safeMax) {
        current = word;
      } else {
        // Continuous Burmese/Latin token longer than line width: wrap by grapheme cluster
        const graphemes = segmentGraphemes(word);
        let chunk = "";
        for (const g of graphemes) {
          const nextChunk = chunk + g;
          if (chunk && measureWidth(nextChunk) > safeMax) {
            lines.push(chunk);
            chunk = g;
          } else {
            chunk = nextChunk;
          }
        }
        current = chunk;
      }
    }

    if (current) {
      lines.push(current);
    }
  }

  return lines.length > 0 ? lines : [""];
}

export type ComputedTextLayout = {
  lines: string[];
  scaledFontSize: number;
  effectiveLineHeight: number;
  lineAdvance: number;
  topPad: number;
  bottomPad: number;
  sidePad: number;
  maxTextWidth: number;
  boxWidth: number;
  boxHeight: number;
  boxX: number;
  boxY: number;
  centerX: number;
  centerY: number;
};

/**
 * Computes generous bounding boxes and Burmese-safe line spacing (>= 1.35)
 * so upper/lower Myanmar diacritics (ေ, ိ, ီ, ု, ူ, ြ, ွ) are never clipped.
 */
export function computeBurmeseTextLayout(
  layer: ThumbnailLayer,
  canvasWidth: number,
  canvasHeight: number,
  measureWidth: (line: string, fontSizePx: number) => number,
): ComputedTextLayout {
  const scaledFontSize = Math.max(12, Math.round(layer.fontSize * layer.scale));
  const effectiveLineHeight = Math.max(MIN_BURMESE_LINE_HEIGHT, layer.lineHeight);
  const lineAdvance = Math.round(scaledFontSize * effectiveLineHeight);
  const maxWrapWidth = Math.max(
    120,
    Math.round(canvasWidth * (Math.min(95, Math.max(20, layer.maxWidthPct)) / 100)),
  );

  const lines = wrapTextLines(layer.text, maxWrapWidth, (candidate) =>
    measureWidth(candidate, scaledFontSize),
  );

  let maxTextWidth = 0;
  for (const line of lines) {
    maxTextWidth = Math.max(maxTextWidth, measureWidth(line || " ", scaledFontSize));
  }

  // Generous vertical padding specifically protecting Myanmar tall ascenders & descenders
  const topPad = Math.round(layer.paddingY * layer.scale + scaledFontSize * 0.28);
  const bottomPad = Math.round(layer.paddingY * layer.scale + scaledFontSize * 0.30);
  const sidePad = Math.round(layer.paddingX * layer.scale);

  const textBlockHeight = lines.length * lineAdvance;
  const boxWidth = Math.max(48, Math.round(maxTextWidth + sidePad * 2));
  const boxHeight = Math.max(36, Math.round(textBlockHeight + topPad + bottomPad));

  const centerX = Math.round((layer.x / 100) * canvasWidth);
  const centerY = Math.round((layer.y / 100) * canvasHeight);
  const boxX = Math.round(centerX - boxWidth / 2);
  const boxY = Math.round(centerY - boxHeight / 2);

  return {
    lines,
    scaledFontSize,
    effectiveLineHeight,
    lineAdvance,
    topPad,
    bottomPad,
    sidePad,
    maxTextWidth,
    boxWidth,
    boxHeight,
    boxX,
    boxY,
    centerX,
    centerY,
  };
}

export function getSafeZoneGuides(
  width: number,
  height: number,
  ratio: ThumbnailAspectRatio,
): SafeZoneGuideBox[] {
  if (ratio === "16:9") {
    const padX = Math.round(width * 0.05);
    const padY = Math.round(height * 0.06);
    return [
      {
        id: "yt-margin",
        label: "16:9 Safe Margin",
        x: padX,
        y: padY,
        width: width - padX * 2,
        height: height - padY * 2,
        kind: "margin",
      },
      {
        id: "yt-timestamp",
        label: "YouTube Timestamp (Avoid)",
        x: Math.round(width * 0.84),
        y: Math.round(height * 0.86),
        width: Math.round(width * 0.14),
        height: Math.round(height * 0.1),
        kind: "blocked",
      },
    ];
  }

  if (ratio === "9:16") {
    return [
      {
        id: "tt-top",
        label: "Top Status / Following Bar",
        x: 0,
        y: 0,
        width,
        height: Math.round(height * 0.11),
        kind: "blocked",
      },
      {
        id: "tt-actions",
        label: "Like / Comment / Share",
        x: Math.round(width * 0.82),
        y: Math.round(height * 0.44),
        width: Math.round(width * 0.18),
        height: Math.round(height * 0.36),
        kind: "blocked",
      },
      {
        id: "tt-caption",
        label: "Bottom Caption & Sound Zone",
        x: 0,
        y: Math.round(height * 0.78),
        width,
        height: Math.round(height * 0.22),
        kind: "blocked",
      },
    ];
  }

  const padX = Math.round(width * 0.06);
  const padY = Math.round(height * 0.06);
  return [
    {
      id: ratio === "4:5" ? "portrait-margin" : "square-margin",
      label: ratio === "4:5" ? "4:5 Safe Margin" : "1:1 Safe Margin",
      x: padX,
      y: padY,
      width: width - padX * 2,
      height: height - padY * 2,
      kind: "margin",
    },
  ];
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
) {
  const r = Math.max(0, Math.min(radius, Math.min(w, h) / 2));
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

export function findTopLayerAtPoint(
  hitBoxes: LayerHitBox[],
  canvasX: number,
  canvasY: number,
): LayerHitBox | null {
  for (let i = hitBoxes.length - 1; i >= 0; i -= 1) {
    const box = hitBoxes[i]!;
    if (
      canvasX >= box.x &&
      canvasX <= box.x + box.width &&
      canvasY >= box.y &&
      canvasY <= box.y + box.height
    ) {
      return box;
    }
  }
  return null;
}

export function renderThumbnailToCanvas(
  ctx: CanvasRenderingContext2D,
  state: ThumbnailState,
  options?: {
    image?: CanvasImageSource | null;
    overlayImage?: CanvasImageSource | null;
    overlayImageNaturalWidth?: number;
    overlayImageNaturalHeight?: number;
    themePrimaryColor?: string;
    imageNaturalWidth?: number;
    imageNaturalHeight?: number;
    showSafeZones?: boolean;
    forExport?: boolean;
    selectedLayerId?: string | null;
  },
): LayerHitBox[] {
  const { width, height } = getCanvasDimensions(state.aspectRatio);
  const filters = clampFilters(state.background.filters);
  const forExport = options?.forExport === true;
  const showSafeZones = !forExport && (options?.showSafeZones ?? state.showSafeZones);
  const selectedId = !forExport ? (options?.selectedLayerId ?? state.selectedLayerId) : null;

  ctx.save();
  ctx.clearRect(0, 0, width, height);

  // 1. Background image (cover-cropped + zoom + CSS filters) or cinematic gradient
  const filterStr = buildCanvasFilterString(filters);
  const hasDrawableImage =
    state.background.hasImage &&
    options?.image &&
    (options.imageNaturalWidth ?? 0) > 0 &&
    (options.imageNaturalHeight ?? 0) > 0;

  if (hasDrawableImage && options?.image) {
    ctx.save();
    if ("filter" in ctx) {
      ctx.filter = filterStr;
    }
    const iw = options.imageNaturalWidth ?? width;
    const ih = options.imageNaturalHeight ?? height;
    const baseScale = Math.max(width / iw, height / ih) * filters.zoom;
    const drawW = iw * baseScale;
    const drawH = ih * baseScale;
    const drawX = (width - drawW) / 2;
    const drawY = (height - drawH) / 2;
    ctx.drawImage(options.image, drawX, drawY, drawW, drawH);
    ctx.restore();
  } else {
    const preset =
      BACKGROUND_GRADIENTS.find((g) => g.id === state.background.gradientId) ??
      BACKGROUND_GRADIENTS[0]!;
    ctx.save();
    if ("filter" in ctx) {
      ctx.filter = filterStr;
    }
    const grad = ctx.createLinearGradient(0, 0, width, height);
    grad.addColorStop(0, preset.stops[0]);
    grad.addColorStop(0.55, preset.stops[1]);
    grad.addColorStop(1, preset.stops[2]);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);

    const radial = ctx.createRadialGradient(
      width * 0.5,
      height * 0.35,
      width * 0.05,
      width * 0.5,
      height * 0.35,
      width * 0.72,
    );
    radial.addColorStop(0, preset.glow);
    radial.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = radial;
    ctx.fillRect(0, 0, width, height);
    ctx.restore();
  }

  // 2. Dark cinematic vignette for high-CTR text legibility
  if (filters.vignette > 0) {
    const alpha = Math.min(0.92, filters.vignette / 100);
    const vig = ctx.createRadialGradient(
      width / 2,
      height / 2,
      Math.min(width, height) * 0.28,
      width / 2,
      height / 2,
      Math.max(width, height) * 0.76,
    );
    vig.addColorStop(0, "rgba(0, 0, 0, 0)");
    vig.addColorStop(1, `rgba(0, 0, 0, ${alpha.toFixed(2)})`);
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, width, height);
  }

  // 3. Optional uploaded image overlay, positioned independently from the background.
  const overlay = state.imageOverlay;
  if (overlay && options?.overlayImage && (options.overlayImageNaturalWidth ?? 0) > 0 && (options.overlayImageNaturalHeight ?? 0) > 0) {
    const naturalWidth = options.overlayImageNaturalWidth ?? 0;
    const naturalHeight = options.overlayImageNaturalHeight ?? 0;
    const maxWidth = width * 0.42 * overlay.scale;
    const maxHeight = height * 0.42 * overlay.scale;
    const aspect = naturalWidth / naturalHeight;
    const drawWidth = Math.min(maxWidth, maxHeight * aspect);
    const drawHeight = drawWidth / aspect;
    const left = (overlay.x / 100) * width - drawWidth / 2;
    const top = (overlay.y / 100) * height - drawHeight / 2;
    ctx.save();
    ctx.globalAlpha = Math.min(1, Math.max(0.05, overlay.opacity));
    ctx.drawImage(options.overlayImage, left, top, drawWidth, drawHeight);
    if (!forExport && selectedId === "image-overlay" && options?.themePrimaryColor) {
      ctx.strokeStyle = options.themePrimaryColor;
      ctx.lineWidth = Math.max(3, width / 640);
      ctx.setLineDash([10, 6]);
      ctx.strokeRect(left - 4, top - 4, drawWidth + 8, drawHeight + 8);
    }
    ctx.restore();
  }

  // 4. Render multi-layer text & badge elements
  const hitBoxes: LayerHitBox[] = [];

  for (const layer of state.layers) {
    const fontStack = resolveFontStack(layer.fontFamily);
    const stylePrefix = `${layer.italic ? "italic " : ""}${layer.bold ? "700 " : "500 "}`;
    const layout = computeBurmeseTextLayout(layer, width, height, (line, fontSizePx) => {
      ctx.font = `${stylePrefix}${fontSizePx}px ${fontStack}`;
      return ctx.measureText(line).width;
    });

    hitBoxes.push({
      layerId: layer.id,
      x: layout.boxX,
      y: layout.boxY,
      width: layout.boxWidth,
      height: layout.boxHeight,
      centerX: layout.centerX,
      centerY: layout.centerY,
    });

    ctx.save();
    ctx.font = `${stylePrefix}${layout.scaledFontSize}px ${fontStack}`;
    ctx.textBaseline = "middle";
    ctx.textAlign = layer.textAlign;

    // Optional background pill/box (with neon glow if enabled)
    if (layer.bgOpacity > 0.01) {
      ctx.save();
      ctx.globalAlpha = layer.bgOpacity;
      if (layer.glowBlur > 0) {
        ctx.shadowColor = layer.glowColor;
        ctx.shadowBlur = layer.glowBlur * layer.scale;
      } else if (layer.shadowBlur > 0) {
        ctx.shadowColor = layer.shadowColor;
        ctx.shadowBlur = layer.shadowBlur * layer.scale;
        ctx.shadowOffsetY = layer.shadowOffsetY * layer.scale;
      }
      ctx.fillStyle = layer.bgColor;
      drawRoundedRectPath(
        ctx,
        layout.boxX,
        layout.boxY,
        layout.boxWidth,
        layout.boxHeight,
        layer.bgRadius * layer.scale,
      );
      ctx.fill();
      ctx.restore();
    }

    const textStartY = layout.boxY + layout.topPad + layout.lineAdvance / 2;
    const textAnchorX =
      layer.textAlign === "left"
        ? layout.boxX + layout.sidePad
        : layer.textAlign === "right"
          ? layout.boxX + layout.boxWidth - layout.sidePad
          : layout.centerX;

    layout.lines.forEach((line, idx) => {
      const ly = textStartY + idx * layout.lineAdvance;

      // Optional neon outer glow pass
      if (layer.glowBlur > 0) {
        ctx.save();
        ctx.shadowColor = layer.glowColor;
        ctx.shadowBlur = layer.glowBlur * layer.scale;
        ctx.shadowOffsetX = 0;
        ctx.shadowOffsetY = 0;
        ctx.fillStyle = layer.color;
        ctx.fillText(line, textAnchorX, ly);
        ctx.restore();
      }

      // Drop shadow + Stroke outline pass
      if (layer.strokeWidth > 0) {
        ctx.save();
        ctx.lineJoin = "round";
        ctx.miterLimit = 2;
        ctx.lineWidth = layer.strokeWidth * layer.scale;
        ctx.strokeStyle = layer.strokeColor;
        if (layer.shadowBlur > 0) {
          ctx.shadowColor = layer.shadowColor;
          ctx.shadowBlur = layer.shadowBlur * layer.scale;
          ctx.shadowOffsetY = layer.shadowOffsetY * layer.scale;
        }
        ctx.strokeText(line, textAnchorX, ly);
        ctx.restore();
      }

      // Crisp foreground text pass
      ctx.save();
      if (layer.strokeWidth === 0 && layer.shadowBlur > 0 && layer.glowBlur === 0) {
        ctx.shadowColor = layer.shadowColor;
        ctx.shadowBlur = layer.shadowBlur * layer.scale;
        ctx.shadowOffsetY = layer.shadowOffsetY * layer.scale;
      }
      ctx.fillStyle = layer.color;
      ctx.fillText(line, textAnchorX, ly);
      ctx.restore();
    });

    // Interactive preview selection box (never rendered into exported image)
    if (selectedId === layer.id) {
      ctx.save();
      ctx.strokeStyle = "#38BDF8";
      ctx.lineWidth = 3;
      ctx.setLineDash([10, 6]);
      ctx.strokeRect(
        layout.boxX - 4,
        layout.boxY - 4,
        layout.boxWidth + 8,
        layout.boxHeight + 8,
      );
      ctx.restore();
    }

    ctx.restore();
  }

  // 5. Optional Safe-Zone Guides (automatically omitted when forExport=true)
  if (showSafeZones) {
    const guides = getSafeZoneGuides(width, height, state.aspectRatio);
    for (const g of guides) {
      ctx.save();
      ctx.fillStyle =
        g.kind === "blocked" ? "rgba(244, 63, 94, 0.22)" : "rgba(56, 189, 248, 0.04)";
      ctx.strokeStyle =
        g.kind === "blocked" ? "rgba(251, 113, 133, 0.85)" : "rgba(56, 189, 248, 0.65)";
      ctx.lineWidth = 2.5;
      ctx.setLineDash([12, 8]);
      ctx.fillRect(g.x, g.y, g.width, g.height);
      ctx.strokeRect(g.x, g.y, g.width, g.height);

      ctx.setLineDash([]);
      ctx.font = '600 20px Inter, ui-sans-serif, system-ui, sans-serif';
      ctx.fillStyle = "rgba(255, 255, 255, 0.92)";
      ctx.textBaseline = "top";
      ctx.textAlign = "left";
      ctx.fillText(g.label, g.x + 12, g.y + 10);
      ctx.restore();
    }
  }

  ctx.restore();
  return hitBoxes;
}
