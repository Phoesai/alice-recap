import React from "react";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import en from "@alice/core/i18n/en.json";
import my from "@alice/core/i18n/my.json";
import { MusicVideoStudio } from "../components/MusicVideoStudio";
import { ToolHubDashboard } from "../components/ToolHubDashboard";
import { UnifiedNav } from "../components/UnifiedNav";
import {
  buildMvHandoffUrl,
  clearMvHandoff,
  MV_HANDOFF_STORAGE_KEY,
  readMvHandoff,
  saveMvHandoff,
  type HandoffStorageLike,
} from "../lib/mv-handoff";
import { createInitialTrackMeta } from "../lib/mv-metadata";
import {
  getMvPixelSceneById,
  getPixelBufferDimensions,
  MV_PIXEL_SCENES,
  renderPixelArtSceneFrame,
} from "../lib/mv-pixel-art";
import { createDefaultRenderConfig, drawMusicVideoFrame } from "../lib/mv-renderer";
import {
  buildThumbnailCreatorHandoffUrl,
  clearThumbnailHandoff,
  readThumbnailHandoff,
  saveThumbnailHandoff,
  THUMBNAIL_HANDOFF_STORAGE_KEY,
} from "../lib/thumbnail-handoff";
import { CREATOR_TOOLS, findToolByPath, getToolById } from "../lib/tool-registry";
import type { MvFrameEnergy } from "../lib/mv-types";

const webRequire = createRequire(new URL("../package.json", import.meta.url));
const { renderToStaticMarkup } = webRequire("react-dom/server") as typeof import("react-dom/server");

function createMemoryStorage(): HandoffStorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

function createPixelSpyContext() {
  const rects: Array<{ x: number; y: number; w: number; h: number; fill: string; alpha: number }> =
    [];
  const texts: string[] = [];
  const smoothingHistory: boolean[] = [];
  let smoothing = true;

  const gradStub = { addColorStop: () => undefined };
  const ctx = {
    fillStyle: "#000000",
    strokeStyle: "#ffffff",
    globalAlpha: 1,
    lineWidth: 1,
    lineCap: "butt",
    lineJoin: "miter",
    shadowColor: "transparent",
    shadowBlur: 0,
    font: "16px sans-serif",
    textAlign: "left",
    textBaseline: "alphabetic",
    get imageSmoothingEnabled() {
      return smoothing;
    },
    set imageSmoothingEnabled(val: boolean) {
      smoothing = val;
      smoothingHistory.push(val);
    },
    save: () => undefined,
    restore: () => undefined,
    beginPath: () => undefined,
    closePath: () => undefined,
    moveTo: () => undefined,
    lineTo: () => undefined,
    arc: () => undefined,
    quadraticCurveTo: () => undefined,
    rect: () => undefined,
    clip: () => undefined,
    fill: () => undefined,
    stroke: () => undefined,
    clearRect: () => undefined,
    drawImage: () => undefined,
    measureText: (s: string) => ({ width: Array.from(s).length * 14 }),
    createLinearGradient: () => gradStub,
    createRadialGradient: () => gradStub,
    fillRect: (x: number, y: number, w: number, h: number) => {
      rects.push({
        x,
        y,
        w,
        h,
        fill: String(ctx.fillStyle),
        alpha: Number(ctx.globalAlpha.toFixed(3)),
      });
    },
    fillText: (txt: string) => {
      texts.push(txt);
    },
  };

  return {
    ctx: ctx as unknown as CanvasRenderingContext2D,
    rects,
    texts,
    smoothingHistory,
  };
}

const SAMPLE_FRAME: MvFrameEnergy = {
  sub808: 0.72,
  punch: 0.61,
  vocal: 0.48,
  hihat: 0.39,
  rms: 0.56,
  bars: new Array<number>(64).fill(0.45),
};

describe("Music Video Module 3 — Pixel Art Loop Engine, Cross-Tool Handoffs & Hub Registration", () => {
  it("exposes exact offscreen pixel dimensions and 5 deterministic audio-reactive Hip-Hop pixel scenes", () => {
    expect(getPixelBufferDimensions("16:9")).toEqual({ width: 320, height: 180 });
    expect(getPixelBufferDimensions("9:16")).toEqual({ width: 180, height: 320 });
    expect(getPixelBufferDimensions("1:1")).toEqual({ width: 240, height: 240 });

    expect(MV_PIXEL_SCENES).toHaveLength(5);
    const expectedIds = [
      "rainy-yangon",
      "cyberpunk-alley",
      "lofi-rooftop",
      "underground-subway",
      "firefly-forest",
    ];
    expect(MV_PIXEL_SCENES.map((s) => s.id)).toEqual(expectedIds);

    for (const scene of MV_PIXEL_SCENES) {
      expect(getMvPixelSceneById(scene.id).id).toBe(scene.id);

      const spyA1 = createPixelSpyContext();
      const spyA2 = createPixelSpyContext();
      const spyB = createPixelSpyContext();

      renderPixelArtSceneFrame(spyA1.ctx, {
        width: 320,
        height: 180,
        sceneId: scene.id,
        frame: SAMPLE_FRAME,
        t: 4.25,
        showCrtScanlines: true,
      });
      renderPixelArtSceneFrame(spyA2.ctx, {
        width: 320,
        height: 180,
        sceneId: scene.id,
        frame: SAMPLE_FRAME,
        t: 4.25,
        showCrtScanlines: true,
      });
      renderPixelArtSceneFrame(spyB.ctx, {
        width: 320,
        height: 180,
        sceneId: scene.id,
        frame: SAMPLE_FRAME,
        t: 7.75,
        showCrtScanlines: true,
      });

      // Strictly deterministic at identical timestamp t
      expect(spyA1.rects).toEqual(spyA2.rects);
      expect(spyA1.rects.length).toBeGreaterThan(80);
      // Animated across distinct timestamps
      expect(spyA1.rects).not.toEqual(spyB.rects);
      // All pixel-buffer rectangles are integer-aligned
      for (const r of spyA1.rects) {
        expect(Number.isInteger(r.x)).toBe(true);
        expect(Number.isInteger(r.y)).toBe(true);
      }
    }
  });

  it("upscales pixel loop frames via nearest-neighbor (imageSmoothingEnabled = false) in drawMusicVideoFrame", () => {
    const spy = createPixelSpyContext();
    const meta = {
      ...createInitialTrackMeta(),
      title: "ရန်ကုန် Pixel Night",
      artist: "ALICE",
      durationSec: 120,
    };
    const config = {
      ...createDefaultRenderConfig(),
      visualMode: "pixel-loop" as const,
      pixelSceneId: "rainy-yangon" as const,
      pixelCrtScanlines: true,
      lyrics: [
        { id: "l1", startSec: 1, endSec: 6, text: "မိုးစက်တွေကြားထဲက 808", isHook: true },
      ],
    };

    drawMusicVideoFrame(
      spy.ctx,
      {
        width: 1920,
        height: 1080,
        meta,
        config,
        analysis: null,
        coverImage: null,
      },
      3.0,
    );

    expect(spy.smoothingHistory).toContain(false);
    expect(spy.texts).toContain("ရန်ကုန် Pixel Night");
    expect(spy.texts.some((txt) => txt.includes("မိုးစက်တွေကြားထဲက"))).toBe(true);
  });

  it("round-trips cross-tool handoffs (alice_mv_handoff_v1 & alice_thumbnail_handoff_v1)", () => {
    const storage = createMemoryStorage();
    const dummyImg = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB";

    expect(buildMvHandoffUrl("images")).toBe("/music-video?source=images");
    expect(
      saveMvHandoff(
        {
          imageDataUrl: dummyImg,
          prompt: "rainy yangon neon alley, no text",
          title: "Midnight Bar",
          artist: "MC Yangon",
          source: "images",
        },
        storage,
      ),
    ).toBe(true);

    const loadedMv = readMvHandoff(storage);
    expect(loadedMv?.imageDataUrl).toBe(dummyImg);
    expect(loadedMv?.title).toBe("Midnight Bar");
    expect(loadedMv?.source).toBe("images");

    clearMvHandoff(storage);
    expect(readMvHandoff(storage)).toBeNull();

    // Malformed storage resilience
    storage.setItem(MV_HANDOFF_STORAGE_KEY, "{invalid-json");
    expect(readMvHandoff(storage)).toBeNull();

    // Thumbnail handoff
    expect(
      buildThumbnailCreatorHandoffUrl({
        source: "images",
        ratio: "16:9",
        title: "Midnight Bar",
        badge: "Yangon Boom-Bap",
      }),
    ).toBe(
      "/thumbnail?source=images&ratio=16%3A9&title=Midnight+Bar&badge=Yangon+Boom-Bap",
    );

    expect(
      saveThumbnailHandoff(
        {
          imageDataUrl: dummyImg,
          title: "Midnight Bar",
          badge: "Yangon Boom-Bap",
          ratio: "16:9",
          source: "music-video",
        },
        storage,
      ),
    ).toBe(true);
    const loadedThumb = readThumbnailHandoff(storage);
    expect(loadedThumb?.imageDataUrl).toBe(dummyImg);
    expect(loadedThumb?.badge).toBe("Yangon Boom-Bap");
    clearThumbnailHandoff(storage);
    storage.setItem(THUMBNAIL_HANDOFF_STORAGE_KEY, "{}");
    expect(readThumbnailHandoff(storage)).toBeNull();
  });

  it("registers /music-video in CREATOR_TOOLS, UnifiedNav, and ToolHubDashboard", () => {
    const mvTool = getToolById("music-video");
    expect(mvTool).not.toBeNull();
    expect(mvTool?.href).toBe("/music-video");
    expect(mvTool?.category).toBe("video");
    expect(mvTool?.badge).toBe("$0");
    expect(CREATOR_TOOLS.some((t) => t.href === "/music-video")).toBe(true);
    expect(findToolByPath("/music-video")?.id).toBe("music-video");

    const hubHtml = renderToStaticMarkup(
      React.createElement(ToolHubDashboard, { locale: "my" }),
    );
    expect(hubHtml).toContain('data-testid="hub-tool-card-music-video"');
    expect(hubHtml).toContain('href="/music-video"');

    const navHtml = renderToStaticMarkup(
      React.createElement(UnifiedNav, {
        initialLocale: "en",
        currentPathname: "/music-video",
        initialToolsOpen: true,
      }),
    );
    expect(navHtml).toContain('href="/music-video"');
    expect(navHtml).toContain("Hip-Hop Music Video Studio");
  });

  it("maintains strict 1:1 EN/MY i18n parity for Module 3 keys and SSR renders Visual Mode + handoff controls", () => {
    const enKeys = Object.keys(en).filter(
      (k) => k.startsWith("mv.") || k.startsWith("hub.tool."),
    );
    const myKeys = Object.keys(my).filter(
      (k) => k.startsWith("mv.") || k.startsWith("hub.tool."),
    );
    expect(enKeys).toEqual(myKeys);
    expect(enKeys).toContain("mv.visualMode.pixelLoop");
    expect(enKeys).toContain("mv.pixel.sceneLabel");
    expect(enKeys).toContain("mv.handoff.openThumbnailBtn");
    expect(enKeys).toContain("hub.tool.music-video.title");

    const htmlEn = renderToStaticMarkup(React.createElement(MusicVideoStudio, { locale: "en" }));
    const htmlMy = renderToStaticMarkup(React.createElement(MusicVideoStudio, { locale: "my" }));

    expect(htmlEn).toContain("mv-visual-mode-cover-spectrum");
    expect(htmlEn).toContain("mv-visual-mode-pixel-loop");
    expect(htmlEn).toContain("mv-open-thumbnail-btn");
    expect(htmlEn).toContain("Open in Thumbnail Creator");
    expect(htmlMy).toContain("Thumbnail Creator တွင် ဖွင့်မည်");
  });
});
