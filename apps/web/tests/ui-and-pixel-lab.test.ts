import fs from "node:fs/promises";
import path from "node:path";
import React from "react";
import { createRequire } from "node:module";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "@alice/core/i18n/en.json";
import my from "@alice/core/i18n/my.json";

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
    refresh: vi.fn(),
    replace: vi.fn(),
  }),
}));

vi.mock("@alice/db", () => ({
  prisma: {
    session: {
      findUnique: vi.fn(async () => null),
      deleteMany: vi.fn(async () => ({ count: 0 })),
    },
    plan: {
      findUnique: vi.fn(async () => null),
    },
    setting: {
      findUnique: vi.fn(async () => null),
    },
  },
}));

import { POST as generateImagePOST } from "@/app/api/images/generate/route";
import { POST as promptTranslatePOST } from "@/app/api/music-video/prompt/route";
import { AuthForm } from "@/components/AuthForm";
import { Footer } from "@/components/Footer";
import { MusicVideoStudio } from "@/components/MusicVideoStudio";
import { StudioWizard } from "@/components/StudioWizard";
import { HeroInteractive } from "@/components/HeroInteractive";
import {
  quantizeImageDataToPixelArt,
  quantizeRgbPixel,
} from "@/lib/mv-photo-to-pixel";
import {
  clampPixelLoopSpeed,
  derivePixelSceneFromPrompt,
  MV_PIXEL_MOTIONS,
  renderPixelArtSceneFrame,
} from "@/lib/mv-pixel-art";
import { encodeGif89aFromRgbaFrames } from "@/lib/mv-pixel-gif";
import { translateIdeaToPromptOffline } from "@/lib/mv-prompt";
import type { MvFrameEnergy } from "@/lib/mv-types";
import { CSRF_COOKIE, CSRF_HEADER } from "@/lib/session";

const webRequire = createRequire(new URL("../package.json", import.meta.url));
const { renderToStaticMarkup } = webRequire("react-dom/server") as typeof import("react-dom/server");

const CSRF = "0123456789abcdef0123456789abcdef";

function createPixelSpyContext() {
  const rects: Array<{ x: number; y: number; w: number; h: number; fill: string; alpha: number }> =
    [];
  const ctx = {
    fillStyle: "#000000",
    strokeStyle: "#ffffff",
    globalAlpha: 1,
    lineWidth: 1,
    imageSmoothingEnabled: true,
    save: () => undefined,
    restore: () => undefined,
    clearRect: () => undefined,
    drawImage: () => undefined,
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
  };
  return {
    ctx: ctx as unknown as CanvasRenderingContext2D,
    rects,
  };
}

const SAMPLE_FRAME: MvFrameEnergy = {
  sub808: 0.78,
  punch: 0.64,
  vocal: 0.52,
  hihat: 0.44,
  rms: 0.6,
  bars: new Array(64).fill(0.5),
};

describe("UI Polish, Studio Mobile Pills, Footer & Pixel Lab", () => {
  const originalAiMock = process.env.AI_MOCK;
  const originalLocalSolo = process.env.LOCAL_SOLO_MODE;

  beforeEach(() => {
    process.env.AI_MOCK = "true";
  });

  afterEach(() => {
    if (originalAiMock === undefined) delete process.env.AI_MOCK;
    else process.env.AI_MOCK = originalAiMock;
    if (originalLocalSolo === undefined) delete process.env.LOCAL_SOLO_MODE;
    else process.env.LOCAL_SOLO_MODE = originalLocalSolo;
  });

  describe("1. Clean Google Sign-In UI on /login & /register", () => {
    it("never leaks GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET in i18n or AuthForm SSR", () => {
      expect(en["auth.googleNotConfigured"]).not.toContain("GOOGLE_CLIENT_ID");
      expect(en["auth.googleNotConfigured"]).not.toContain("GOOGLE_CLIENT_SECRET");
      expect(my["auth.googleNotConfigured"]).not.toContain("GOOGLE_CLIENT_ID");
      expect(my["auth.googleNotConfigured"]).not.toContain("GOOGLE_CLIENT_SECRET");

      const mutedEn = renderToStaticMarkup(
        React.createElement(AuthForm, {
          mode: "login",
          locale: "en",
          googleEnabled: false,
        }),
      );
      expect(mutedEn).toContain("google-signin-muted-note");
      expect(mutedEn).not.toContain("GOOGLE_CLIENT_ID");
      expect(mutedEn).toContain("use Email &amp; Password below");

      const mutedMy = renderToStaticMarkup(
        React.createElement(AuthForm, {
          mode: "login",
          locale: "my",
          googleEnabled: false,
        }),
      );
      expect(mutedMy).toContain("google-signin-muted-note");
      expect(mutedMy).not.toContain("GOOGLE_CLIENT_ID");

      const enabledEn = renderToStaticMarkup(
        React.createElement(AuthForm, {
          mode: "login",
          locale: "en",
          googleEnabled: true,
        }),
      );
      expect(enabledEn).toContain("google-signin-btn");
      expect(enabledEn).toContain("Continue with Google");
      expect(enabledEn).toContain("/api/auth/google/start");
    });
  });

  describe("2. Studio 3-step pills without mobile truncation", () => {
    it("uses short concise labels in EN & MY and removes ellipsis truncation from StudioWizard step pills", () => {
      expect(en["studio.wizardStep1"]).toBe("1. Upload");
      expect(en["studio.wizardStep2"]).toBe("2. Mode");
      expect(en["studio.wizardStep3"]).toBe("3. Export");
      expect(my["studio.wizardStep1"]).toBe("၁. ဖိုင်တင်");
      expect(my["studio.wizardStep2"]).toBe("၂. ပုံစံရွေး");
      expect(my["studio.wizardStep3"]).toBe("၃. ထုတ်ယူ");

      const htmlEn = renderToStaticMarkup(
        React.createElement(StudioWizard, { locale: "en" }),
      );
      const htmlMy = renderToStaticMarkup(
        React.createElement(StudioWizard, { locale: "my" }),
      );

      expect(htmlEn).toContain('data-testid="studio-wizard-steps"');
      expect(htmlEn).toContain("order-1 lg:order-1 lg:col-span-6");
      expect(htmlEn).toContain("order-2 lg:order-2 lg:col-span-6");
      expect(htmlEn).toContain("whitespace-nowrap");
      expect(htmlEn).toContain("Upload &amp; Mode");
      expect(htmlEn).toContain("Video Options");
      expect(htmlEn).toContain("Start processing");
      expect(htmlMy).toContain("Upload &amp; Mode");
      expect(htmlMy).toContain("Video Options");
      expect(htmlMy).toContain("Start processing");

      const stepsMatch = htmlEn.match(
        /data-testid="studio-wizard-steps"[\s\S]*?<\/div>\s*<div/,
      );
      expect(stepsMatch?.[0] ?? "").not.toContain("truncate");
    });
  });

  describe("3. Footer language label cleanup (MY / EN only, zero TH)", () => {
    it("renders MY / EN in Footer SSR and removes TH from layout.tsx", async () => {
      const footerEn = renderToStaticMarkup(React.createElement(Footer, { locale: "en" }));
      const footerMy = renderToStaticMarkup(React.createElement(Footer, { locale: "my" }));

      const footerTextEn = footerEn.replace(/<[^>]+>/g, "");
      const footerTextMy = footerMy.replace(/<[^>]+>/g, "");
      expect(footerTextEn).toContain("ALICE Recap");
      expect(footerTextEn).toContain("MY / EN");
      expect(footerEn).not.toContain("TH");
      expect(footerTextMy).toContain("ALICE Recap");
      expect(footerTextMy).toContain("MY / EN");
      expect(footerMy).not.toContain("TH");

      const layoutSrc = await fs.readFile(
        path.resolve(process.cwd(), "apps/web/app/layout.tsx"),
        "utf8",
      );
      expect(layoutSrc).not.toContain("MY / TH / EN");
      expect(layoutSrc).not.toContain("Thai");
    });
  });

  describe("4. Burmese-to-Prompt API, Image Generation API & Offline Fallback", () => {
    it("translates Burmese hip-hop scene ideas deterministically offline", () => {
      const cover = translateIdeaToPromptOffline({
        idea: "ရန်ကုန်ညဘက် မိုးရွာထဲမှာ ဟူဒီဝတ်ထားတဲ့ လူငယ်တစ်ယောက်",
        moodId: "yangon-boombap",
        title: "Midnight Bar",
        target: "cover",
      });
      expect(cover.prompt.toLowerCase()).toContain("yangon");
      expect(cover.prompt.toLowerCase()).toContain("rain");
      expect(cover.prompt.toLowerCase()).toContain("hoodie");
      expect(cover.prompt).toContain("NO text");

      const pixel = translateIdeaToPromptOffline({
        idea: "နီယွန်မီးရောင် မိုးရွာည ခေါင်မိုး",
        moodId: "cyberpunk-night",
        target: "pixel",
      });
      expect(pixel.prompt.toLowerCase()).toContain("pixel art");
      expect(pixel.pixelSuggestion?.sceneId).toBe("cyberpunk-alley");
      expect(pixel.pixelSuggestion?.paletteId).toBe("cyberpunk-neon");
    });

    it("handles POST /api/music-video/prompt and POST /api/images/generate with CSRF under AI_MOCK=true", async () => {
      delete process.env.LOCAL_SOLO_MODE;
      const unauthenticatedPrompt = await promptTranslatePOST(
        new NextRequest("http://localhost:3000/api/music-video/prompt", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            cookie: `${CSRF_COOKIE}=${CSRF}`,
            [CSRF_HEADER]: CSRF,
          },
          body: JSON.stringify({ idea: "Rainy Yangon" }),
        }),
      );
      expect(unauthenticatedPrompt.status).toBe(401);
      expect((await unauthenticatedPrompt.json()).code).toBe("AUTH_REQUIRED");

      const missingCsrfPrompt = await promptTranslatePOST(
        new NextRequest("http://localhost:3000/api/music-video/prompt", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ idea: "Rainy Yangon" }),
        }),
      );
      expect(missingCsrfPrompt.status).toBe(403);
      expect((await missingCsrfPrompt.json()).code).toBe("AUTH_INVALID");

      process.env.LOCAL_SOLO_MODE = "true";
      const promptReq = new NextRequest("http://localhost:3000/api/music-video/prompt", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: `${CSRF_COOKIE}=${CSRF}`,
          [CSRF_HEADER]: CSRF,
        },
        body: JSON.stringify({
          idea: "ရန်ကုန်ညဘက် မိုးရွာထဲမှာ ဟူဒီဝတ်ထားတဲ့ လူငယ်တစ်ယောက်",
          moodId: "yangon-boombap",
          title: "Rainy Bars",
          target: "cover",
        }),
      });
      const promptRes = await promptTranslatePOST(promptReq);
      expect(promptRes.status).toBe(200);
      const promptJson = (await promptRes.json()) as {
        prompt: string;
        provider: string;
        target: string;
      };
      expect(promptJson.target).toBe("cover");
      expect(promptJson.provider).toBe("mock");
      expect(promptJson.prompt.toLowerCase()).toContain("yangon");

      const imgReq = new NextRequest("http://localhost:3000/api/images/generate", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: `${CSRF_COOKIE}=${CSRF}`,
          [CSRF_HEADER]: CSRF,
        },
        body: JSON.stringify({
          prompt: promptJson.prompt,
          moodId: "yangon-boombap",
          title: "Rainy Bars",
        }),
      });
      const imgRes = await generateImagePOST(imgReq);
      expect(imgRes.status).toBe(200);
      const imgJson = (await imgRes.json()) as {
        imageDataUrl: string;
        mimeType: string;
        provider: string;
      };
      expect(imgJson.mimeType).toBe("image/png");
      expect(imgJson.imageDataUrl.startsWith("data:image/png;base64,")).toBe(true);
      const pngBuf = Buffer.from(imgJson.imageDataUrl.split(",")[1]!, "base64");
      // Check PNG magic bytes (89 50 4E 47)
      expect(pngBuf.subarray(0, 4)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    });
  });

  describe("5. Photo -> Pixel Art Quantization & Animated GIF89a Loop Determinism", () => {
    it("quantizes RGB pixels accurately across GameBoy, Cyberpunk Neon, Sunset Lo-Fi, and 16-bit palettes", () => {
      // Pure dark pixel -> darkest GameBoy DMG shade [15, 56, 15]
      expect(quantizeRgbPixel(10, 10, 10, "gameboy-retro")).toEqual([15, 56, 15]);
      // Bright white pixel -> lightest GameBoy DMG shade [155, 188, 15]
      expect(quantizeRgbPixel(250, 250, 250, "gameboy-retro")).toEqual([155, 188, 15]);
      // Cyan pixel -> Cyberpunk Neon cyan [34, 211, 238] or [103, 232, 249]
      const neonCyan = quantizeRgbPixel(20, 220, 245, "cyberpunk-neon");
      expect(neonCyan[2]).toBeGreaterThan(200);
      // 16-bit rounding
      expect(quantizeRgbPixel(130, 62, 249, "truecolor-16bit")).toEqual([128, 64, 255]);
    });

    it("pixelates blocks uniformly and applies CRT scanlines on odd rows", () => {
      const w = 12;
      const h = 12;
      const rgba = new Uint8ClampedArray(w * h * 4);
      for (let i = 0; i < w * h; i++) {
        rgba[i * 4] = 240;
        rgba[i * 4 + 1] = 150;
        rgba[i * 4 + 2] = 60;
        rgba[i * 4 + 3] = 255;
      }

      const crisp = quantizeImageDataToPixelArt(rgba, w, h, {
        paletteId: "sunset-lofi",
        blockSize: 6,
        crtScanlines: false,
      });
      // Every pixel inside first 6x6 block shares identical RGB
      for (let y = 0; y < 6; y++) {
        for (let x = 0; x < 6; x++) {
          const idx = (y * w + x) * 4;
          expect([crisp[idx], crisp[idx + 1], crisp[idx + 2]]).toEqual([
            crisp[0],
            crisp[1],
            crisp[2],
          ]);
        }
      }

      const withCrt = quantizeImageDataToPixelArt(rgba, w, h, {
        paletteId: "sunset-lofi",
        blockSize: 6,
        crtScanlines: true,
      });
      // Row 1 (odd scanline) is darkened by 0.8 compared to row 0 (even)
      expect(withCrt[w * 4]!).toBeLessThan(withCrt[0]!);
    });

    it("renders deterministic pixel loop frames across all 5 motion presets and loop speeds", () => {
      expect(MV_PIXEL_MOTIONS).toHaveLength(5);
      expect(clampPixelLoopSpeed(0.5)).toBe(0.75);
      expect(clampPixelLoopSpeed(2.0)).toBe(1.5);
      expect(derivePixelSceneFromPrompt("forest fireflies 808").motionPreset).toBe("808-shockwave");

      for (const motion of MV_PIXEL_MOTIONS) {
        const spyA = createPixelSpyContext();
        const spyA2 = createPixelSpyContext();
        const spyB = createPixelSpyContext();

        renderPixelArtSceneFrame(spyA.ctx, {
          width: 320,
          height: 180,
          sceneId: "rainy-yangon",
          frame: SAMPLE_FRAME,
          t: 1.5,
          motionPreset: motion.id,
          loopSpeed: 1.25,
          paletteId: "cyberpunk-neon",
        });
        renderPixelArtSceneFrame(spyA2.ctx, {
          width: 320,
          height: 180,
          sceneId: "rainy-yangon",
          frame: SAMPLE_FRAME,
          t: 1.5,
          motionPreset: motion.id,
          loopSpeed: 1.25,
          paletteId: "cyberpunk-neon",
        });
        renderPixelArtSceneFrame(spyB.ctx, {
          width: 320,
          height: 180,
          sceneId: "rainy-yangon",
          frame: SAMPLE_FRAME,
          t: 3.1,
          motionPreset: motion.id,
          loopSpeed: 1.25,
          paletteId: "cyberpunk-neon",
        });

        expect(spyA.rects).toEqual(spyA2.rects);
        expect(spyA.rects).not.toEqual(spyB.rects);
      }
    });

    it("encodes valid looping GIF89a bytes with NETSCAPE2.0 application extension and trailer", () => {
      const w = 16;
      const h = 16;
      const frame1 = new Uint8ClampedArray(w * h * 4).fill(255);
      const frame2 = new Uint8ClampedArray(w * h * 4);
      for (let i = 0; i < w * h; i++) {
        frame2[i * 4] = 34;
        frame2[i * 4 + 1] = 211;
        frame2[i * 4 + 2] = 238;
        frame2[i * 4 + 3] = 255;
      }

      const gifBytes = encodeGif89aFromRgbaFrames(
        [
          { width: w, height: h, rgba: frame1 },
          { width: w, height: h, rgba: frame2 },
        ],
        8,
      );

      // GIF89a signature
      expect(Buffer.from(gifBytes.subarray(0, 6)).toString("ascii")).toBe("GIF89a");
      // Contains NETSCAPE2.0 infinite loop header
      expect(Buffer.from(gifBytes).includes(Buffer.from("NETSCAPE2.0", "ascii"))).toBe(true);
      // Ends with GIF trailer byte 0x3B
      expect(gifBytes[gifBytes.length - 1]).toBe(0x3b);
    });
  });

  describe("6. MusicVideoStudio EN & MY SSR parity with new Prompt Lab & Pixel Lab tabs", () => {
    it("enforces strict 1:1 EN/MY i18n parity across all keys and renders new UI controls", () => {
      expect(Object.keys(en)).toEqual(Object.keys(my));

      const htmlEn = renderToStaticMarkup(React.createElement(MusicVideoStudio, { locale: "en" }));
      const htmlMy = renderToStaticMarkup(React.createElement(MusicVideoStudio, { locale: "my" }));

      for (const html of [htmlEn, htmlMy]) {
        expect(html).toContain('data-testid="mv-idea-input"');
        expect(html).toContain('data-testid="mv-translate-idea-btn"');
        expect(html).toContain('data-testid="mv-editable-prompt"');
        expect(html).toContain('data-testid="mv-generate-cover-btn"');
        expect(html).toContain('data-testid="mv-pixel-custom-prompt-input"');
        expect(html).toContain('data-testid="mv-pixel-tab-presets"');
        expect(html).toContain('data-testid="mv-pixel-tab-photo"');
        expect(html).toContain('data-testid="mv-pixel-tab-gif"');
      }

      expect(htmlEn).toContain("Translate Idea → AI Prompt");
      expect(htmlEn).toContain("Generate Cover Artwork");
      expect(htmlMy).toContain("Idea → AI Prompt ပြောင်းမည်");
      expect(htmlMy).toContain("Cover ပုံ တိုက်ရိုက်ထုတ်မည်");
    });
  });

  describe("7. Cottage Window Alice hero", () => {
    it("uses the portrait wood window, themed video crop, and one audio pill without pipeline overlays", () => {
      const html = renderToStaticMarkup(React.createElement(HeroInteractive, { locale: "en" }));
      expect(html).toContain('data-testid="hero-cottage-window"');
      expect(html).toContain("aspect-[4/5]");
      expect(html).toContain("border-[10px]");
      expect(html).toContain("object-cover object-top");
      expect(html).toContain('data-testid="hero-window-mullions"');
      expect(html).toContain('data-testid="hero-audio-toggle"');
      expect(html).toContain("Listen to Alice");
      expect(html).not.toContain("2. Burmese Script");
      expect(html).not.toContain("AI / BYOK");
      expect(html).not.toContain("1. Upload or Link");
      expect(html).not.toContain("Natural Burmese recap &amp; subtitle translation");
      expect(html).not.toContain("Auto-play: On");
      expect(html.match(/data-testid="hero-audio-toggle"/g)).toHaveLength(1);
    });
  });
});
