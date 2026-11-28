import fs from "node:fs";
import path from "node:path";
import React from "react";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import {
  addThumbnailLayer,
  applyThumbnailPreset,
  buildCanvasFilterString,
  clampFilters,
  computeBurmeseTextLayout,
  createInitialThumbnailState,
  deleteThumbnailLayer,
  duplicateThumbnailLayer,
  findTopLayerAtPoint,
  getCanvasDimensions,
  getSafeZoneGuides,
  MIN_BURMESE_LINE_HEIGHT,
  moveThumbnailLayer,
  parseAspectRatio,
  renderThumbnailToCanvas,
  segmentGraphemes,
  updateThumbnailLayer,
  wrapTextLines,
} from "@/lib/thumbnail-canvas";
import { ThumbnailCreator } from "@/components/ThumbnailCreator";
import { dictionary } from "@/lib/i18n";

const webRequire = createRequire(new URL("../package.json", import.meta.url));
const { renderToStaticMarkup } = webRequire("react-dom/server") as typeof import("react-dom/server");

function createMockCanvasContext() {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const gradStub = { addColorStop: () => {} };
  const ctx = {
    font: "",
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    lineJoin: "miter",
    miterLimit: 10,
    shadowColor: "",
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    globalAlpha: 1,
    textBaseline: "alphabetic",
    textAlign: "start",
    filter: "none",
    save: () => calls.push({ method: "save", args: [] }),
    restore: () => calls.push({ method: "restore", args: [] }),
    clearRect: (...args: unknown[]) => calls.push({ method: "clearRect", args }),
    fillRect: (...args: unknown[]) => calls.push({ method: "fillRect", args }),
    strokeRect: (...args: unknown[]) => calls.push({ method: "strokeRect", args }),
    fillText: (...args: unknown[]) => calls.push({ method: "fillText", args }),
    strokeText: (...args: unknown[]) => calls.push({ method: "strokeText", args }),
    drawImage: (...args: unknown[]) => calls.push({ method: "drawImage", args }),
    beginPath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    quadraticCurveTo: () => {},
    closePath: () => {},
    fill: () => calls.push({ method: "fill", args: [] }),
    setLineDash: () => {},
    createLinearGradient: () => gradStub,
    createRadialGradient: () => gradStub,
    measureText: (text: string) => {
      const m = /(\d+(?:\.\d+)?)px/.exec(String(ctx.font));
      const px = m ? Number(m[1]) : 24;
      return { width: text.length * px * 0.56 };
    },
  } as unknown as CanvasRenderingContext2D;

  return { ctx, calls };
}

describe("Client-side Thumbnail Creator engine & UI", () => {
  it("computes exact canvas dimensions for 16:9, 9:16, and 1:1 presets", () => {
    expect(getCanvasDimensions("16:9")).toEqual({ width: 1280, height: 720 });
    expect(getCanvasDimensions("9:16")).toEqual({ width: 1080, height: 1920 });
    expect(getCanvasDimensions("1:1")).toEqual({ width: 1080, height: 1080 });

    expect(parseAspectRatio("9:16")).toBe("9:16");
    expect(parseAspectRatio("1:1")).toBe("1:1");
    expect(parseAspectRatio("invalid")).toBe("16:9");
  });

  it("creates initial state cleanly and respects URL pre-population parameters", () => {
    const def = createInitialThumbnailState({ locale: "en" });
    expect(def.aspectRatio).toBe("16:9");
    expect(def.layers.length).toBe(2);
    expect(def.selectedLayerId).toBe(def.layers[0]!.id);
    expect(def.showSafeZones).toBe(false);

    const populated = createInitialThumbnailState({
      title: "Secret Twist Recap",
      badge: "EP-05",
      ratio: "9:16",
      locale: "my",
    });
    expect(populated.aspectRatio).toBe("9:16");
    expect(populated.layers[0]!.text).toBe("Secret Twist Recap");
    expect(populated.layers[1]!.text).toBe("EP-05");
  });

  it("adds, updates, duplicates, reorders, and deletes layers cleanly", () => {
    let state = createInitialThumbnailState({ locale: "en" });
    const firstId = state.layers[0]!.id;
    const secondId = state.layers[1]!.id;

    // Add text layer
    state = addThumbnailLayer(state, "text", { text: "Third Layer" });
    expect(state.layers.length).toBe(3);
    const thirdId = state.layers[2]!.id;
    expect(state.selectedLayerId).toBe(thirdId);

    // Update clamps Burmese lineHeight >= 1.35 and coords 0..100
    state = updateThumbnailLayer(state, thirdId, {
      text: "Updated Line",
      lineHeight: 0.9,
      x: 140,
      y: -15,
      scale: 4,
    });
    const updated = state.layers.find((l) => l.id === thirdId)!;
    expect(updated.text).toBe("Updated Line");
    expect(updated.lineHeight).toBe(MIN_BURMESE_LINE_HEIGHT);
    expect(updated.x).toBe(100);
    expect(updated.y).toBe(0);
    expect(updated.scale).toBe(2.5);

    // Reorder backward/forward
    state = moveThumbnailLayer(state, thirdId, "backward");
    expect(state.layers.map((l) => l.id)).toEqual([firstId, thirdId, secondId]);
    state = moveThumbnailLayer(state, thirdId, "forward");
    expect(state.layers.map((l) => l.id)).toEqual([firstId, secondId, thirdId]);

    // Duplicate
    state = duplicateThumbnailLayer(state, thirdId);
    expect(state.layers.length).toBe(4);
    const dupId = state.selectedLayerId!;
    expect(dupId).not.toBe(thirdId);

    // Delete
    state = deleteThumbnailLayer(state, dupId);
    expect(state.layers.length).toBe(3);
    expect(state.layers.some((l) => l.id === dupId)).toBe(false);
  });

  it("applies all 4 1-click Movie Recap style presets", () => {
    const base = createInitialThumbnailState({ locale: "en" });

    const yellow = applyThumbnailPreset(base, "youtube-yellow-stroke");
    expect(yellow.activePresetId).toBe("youtube-yellow-stroke");
    expect(yellow.layers[0]!.color).toBe("#FACC15");
    expect(yellow.layers[0]!.strokeWidth).toBeGreaterThanOrEqual(8);

    const redEp = applyThumbnailPreset(base, "red-ep-white-bold");
    expect(redEp.activePresetId).toBe("red-ep-white-bold");
    expect(redEp.layers[0]!.color).toBe("#FFFFFF");
    expect(redEp.layers[1]!.bgColor).toBe("#DC2626");

    const tiktok = applyThumbnailPreset(base, "tiktok-vertical-hook");
    expect(tiktok.activePresetId).toBe("tiktok-vertical-hook");
    expect(tiktok.aspectRatio).toBe("9:16");
    expect(tiktok.layers[1]!.bgColor).toBe("#FACC15");

    const neon = applyThumbnailPreset(base, "neon-glow-drama");
    expect(neon.activePresetId).toBe("neon-glow-drama");
    expect(neon.layers[0]!.glowBlur).toBeGreaterThan(15);
    expect(neon.background.gradientId).toBe("neon-violet");
  });

  it("preserves Burmese Unicode grapheme clusters and enforces >= 1.35 line height & vertical padding", () => {
    const burmese = "မထင်မှတ်ထားတဲ့အလှည့်အပြောင်းကြီး ကျောင်းသား";
    const graphemes = segmentGraphemes(burmese);
    // Rejoining grapheme clusters must equal original string without splitting combining diacritics
    expect(graphemes.join("")).toBe(burmese);
    // "မှ", "ည့်", "ပြော", and "ကြီး" remain grouped without orphaned diacritics/tone marks
    expect(graphemes).toContain("မှ");
    expect(graphemes).toContain("ည့်");
    expect(graphemes).toContain("ပြော");
    expect(graphemes).toContain("ကြီး");

    // Multi-line wrapping across narrow width (line 0 fits within 360px while long Burmese line wraps cleanly)
    const wrapped = wrapTextLines(
      "ပထမစာကြောင်း\n" + burmese,
      360,
      (s) => s.length * 22,
    );
    expect(wrapped.length).toBeGreaterThanOrEqual(3);
    expect(wrapped[0]).toBe("ပထမစာကြောင်း");
    for (const line of wrapped) {
      expect(line).not.toMatch(/^[\u102B-\u1030\u1032\u1036-\u103A]/);
    }

    // Padding and lineHeight calculation prevent clipping upper/lower Myanmar diacritics
    const state = createInitialThumbnailState({ title: "ကြည့်ရှုရန်\nအပိုင်း(၁)", locale: "my" });
    const layer = { ...state.layers[0]!, lineHeight: 1.0, paddingY: 0, fontSize: 80, scale: 1 };
    const layout = computeBurmeseTextLayout(layer, 1280, 720, (line, px) => line.length * px * 0.5);

    expect(layout.effectiveLineHeight).toBe(MIN_BURMESE_LINE_HEIGHT);
    expect(layout.lineAdvance).toBeGreaterThanOrEqual(Math.round(80 * 1.35));
    expect(layout.topPad).toBeGreaterThanOrEqual(20);
    expect(layout.bottomPad).toBeGreaterThanOrEqual(22);
    expect(layout.boxHeight).toBe(
      layout.lines.length * layout.lineAdvance + layout.topPad + layout.bottomPad,
    );
  });

  it("renders deterministically, computes filter strings, hit-tests layers, and strips safe zones on export", () => {
    const filters = clampFilters({ brightness: 180, contrast: 30, saturation: 125, blur: 6 });
    expect(filters.brightness).toBe(150);
    expect(filters.contrast).toBe(50);
    expect(buildCanvasFilterString(filters)).toBe(
      "brightness(150%) contrast(50%) saturate(125%) blur(6px)",
    );

    const ytGuides = getSafeZoneGuides(1280, 720, "16:9");
    expect(ytGuides.some((g) => g.id === "yt-timestamp" && g.kind === "blocked")).toBe(true);
    const ttGuides = getSafeZoneGuides(1080, 1920, "9:16");
    expect(ttGuides.some((g) => g.id === "tt-actions")).toBe(true);
    expect(ttGuides.some((g) => g.id === "tt-caption")).toBe(true);

    const state = {
      ...createInitialThumbnailState({ locale: "en" }),
      showSafeZones: true,
    };

    const preview = createMockCanvasContext();
    const hitBoxes = renderThumbnailToCanvas(preview.ctx, state, {
      showSafeZones: true,
      forExport: false,
    });
    expect(hitBoxes.length).toBe(2);
    const firstBox = hitBoxes[0]!;
    expect(
      findTopLayerAtPoint(hitBoxes, firstBox.centerX, firstBox.centerY)?.layerId,
    ).toBe(firstBox.layerId);
    expect(preview.calls.some((c) => c.args[0] === "YouTube Timestamp (Avoid)")).toBe(true);

    // Export automatically suppresses safe-zone guides & selection outline
    const exported = createMockCanvasContext();
    renderThumbnailToCanvas(exported.ctx, state, {
      showSafeZones: true,
      forExport: true,
    });
    expect(exported.calls.some((c) => c.args[0] === "YouTube Timestamp (Avoid)")).toBe(false);
    expect(exported.calls.some((c) => c.method === "strokeRect")).toBe(false);
  });

  it("renders ThumbnailCreator UI cleanly in English & Burmese via SSR and links /thumbnail in Navbar", () => {
    const enDict = dictionary("en");
    const myDict = dictionary("my");

    const htmlEn = renderToStaticMarkup(
      React.createElement(ThumbnailCreator, {
        locale: "en",
        initialParams: { title: "Hero Finale", badge: "EP-09", ratio: "16:9" },
      }),
    );
    expect(htmlEn).toContain(enDict["thumbnail.title"]);
    expect(htmlEn).toContain("Hero Finale");
    expect(htmlEn).toContain("EP-09");
    expect(htmlEn).toContain("Pyidaungsu");
    expect(htmlEn).toContain("Noto Sans Myanmar");
    expect(htmlEn).toContain("Padauk");
    expect(htmlEn).toContain('data-testid="thumbnail-canvas"');
    expect(htmlEn).toContain('data-testid="export-png-btn"');
    expect(htmlEn).toContain('data-testid="export-jpg-btn"');
    expect(htmlEn).toContain(enDict["thumbnail.presetYellowStroke"]);
    expect(htmlEn).toContain(enDict["thumbnail.presetNeonDrama"]);

    const htmlMy = renderToStaticMarkup(
      React.createElement(ThumbnailCreator, {
        locale: "my",
        initialTab: "export",
      }),
    );
    expect(htmlMy).toContain(myDict["thumbnail.title"]);
    expect(htmlMy).toContain(myDict["thumbnail.safeZonesToggle"]);
    expect(htmlMy).toContain(myDict["thumbnail.downloadPng"]);
    expect(htmlMy).toContain(myDict["thumbnail.downloadJpg"]);

    // Verify top header Navbar includes /thumbnail navigation link alongside Studio & Splitter
    const navbarSource = fs.readFileSync(
      path.resolve(process.cwd(), "apps/web/components/Navbar.tsx"),
      "utf8",
    );
    expect(navbarSource).toContain('href="/thumbnail"');
    expect(navbarSource).toContain('t["nav.thumbnail"]');
  });
});
