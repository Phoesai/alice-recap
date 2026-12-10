import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import en from "@alice/core/i18n/en.json";
import my from "@alice/core/i18n/my.json";
import { DEFAULT_LOOK } from "@alice/core/look";
import { QuickModesDrawer } from "../components/QuickModesDrawer";
import { HeroInteractive } from "../components/HeroInteractive";
import { StudioPreviewStage } from "../components/StudioPreviewStage";
import { UnifiedNav } from "../components/UnifiedNav";
import { translate } from "../lib/i18n";
import { clampLogoPositionPct } from "../lib/look-preview";
import { HERO_STATIC_ART_SRC, HERO_VIDEO_FALLBACK_SRC, heroVideoSourceForTheme, nextHeroVideoFallback } from "../lib/hero-video";

const root = path.resolve(__dirname, "..");

describe("Quick Modes drawer and Alice hero playback", () => {
  it("renders bilingual workflow cards, correct direct mode links, and collage preset deep link", () => {
    const markup = renderToStaticMarkup(React.createElement(QuickModesDrawer, { open: true, onClose: () => {}, locale: "en" }));
    for (const id of ["subtitle", "ai", "pro", "dubbing", "collage"]) {
      expect(markup).toContain(`data-testid="quick-mode-${id}"`);
    }
    expect(markup).toContain("/studio?mode=SUBTITLE");
    expect(markup).toContain("/studio?mode=AI");
    expect(markup).toContain("/studio?mode=PRO");
    expect(markup).toContain("/studio?mode=DUBBING");
    expect(markup).toContain("/studio?mode=PRO&amp;preset=collage_3stack");
    expect(markup).toContain("Subtitle Only");
    expect(markup).toContain("စာတန်းထိုး သီးသန့်");
    expect(markup).toContain("3-Stack Viral Collage");
  });

  it("exposes the drawer from UnifiedNav in English and Burmese", () => {
    for (const locale of ["en", "my"] as const) {
      const navMarkup = renderToStaticMarkup(React.createElement(UnifiedNav, { initialLocale: locale, currentPathname: "/hub", initialToolsOpen: true }));
      expect(navMarkup).toContain('data-testid="nav-quick-modes-trigger"');
      expect(navMarkup).toContain(translate(locale, "quickModes.navLabel").replaceAll("&", "&amp;"));
    }
  });

  it("localizes drawer labels in Burmese and declares utility destinations", () => {
    const translationKeys = ["quickModes.navLabel", "quickModes.title", "quickModes.subtitle", "quickModes.close", "quickModes.tabsLabel", "quickModes.workflowTab", "quickModes.utilitiesTab", "quickModes.launch", "quickModes.utility.splitter", "quickModes.utility.splitterDesc", "quickModes.utility.fast", "quickModes.utility.webBridge", "quickModes.utility.webBridgeDesc", "quickModes.utility.bridge", "quickModes.utility.voice", "quickModes.utility.voiceDesc", "quickModes.utility.tts", "quickModes.utility.thumbnail", "quickModes.utility.thumbnailDesc", "quickModes.utility.design", "quickModes.utility.creator", "quickModes.utility.creatorDesc", "quickModes.utility.ai", "hero.audioOn", "hero.audioOff", "hero.audioBlocked", "hero.playVideo"] as const;
    for (const key of translationKeys) {
      expect(en[key]).not.toBe(key);
      expect(my[key]).not.toBe(key);
    }
    expect(translate("my", "quickModes.navLabel")).toBe("Mode များ / Preset များ");
    expect(translate("my", "quickModes.workflowTab")).not.toBe("quickModes.workflowTab");
    const source = fs.readFileSync(path.join(root, "components/QuickModesDrawer.tsx"), "utf8");
    for (const href of ["/splitter", "/web", "/tools/voice", "/thumbnail", "/creator"]) expect(source).toContain(`href: "${href}"`);
  });

  it("renders Alice in the portrait cottage window with only the listen toggle and autoplay retry", () => {
    const markup = renderToStaticMarkup(React.createElement(HeroInteractive, { locale: "en" }));
    expect(markup).toContain('data-testid="hero-cottage-window"');
    expect(markup).toContain("aspect-[4/5]");
    expect(markup).toContain("border-[10px]");
    expect(markup).toContain('data-testid="hero-window-mullions"');
    expect(markup).toContain('poster="/demo/alice-mascot-static.svg"');
    expect(markup).toContain('data-testid="hero-static-alice"');
    expect(markup).toContain('src="/demo/alice-welcome-night.mp4"');
    expect(markup).not.toContain("<audio");
    expect(markup).not.toContain("alice-welcome.mp3");
    expect(markup).toContain('playsInline=""');
    expect(markup).toContain("muted");
    expect(markup).toContain('preload="auto"');
    expect(markup).toContain("object-cover object-top");
    expect(markup).toContain('data-testid="hero-audio-toggle"');
    expect(markup).toContain("Listen to Alice");
    expect(markup).not.toContain('data-testid="hero-video-step"');
    expect(markup).not.toContain("2. Burmese Script");
    expect(markup).not.toContain("AI / BYOK");
    expect(markup).not.toContain("Natural Burmese recap &amp; subtitle translation");
    expect(markup).not.toContain("Auto-play: On");
    expect(markup.match(/data-testid="hero-audio-toggle"/g)).toHaveLength(1);
  });

  it("keeps dragged logo positions valid and fully visible at preview-frame edges", () => {
    const rect = { left: 10, top: 20, width: 200, height: 400 };
    expect(clampLogoPositionPct(-100, 1000, rect, 20)).toEqual({ xPct: 10, yPct: 95 });
    expect(clampLogoPositionPct(110, 220, rect, 20)).toEqual({ xPct: 50, yPct: 50 });
    expect(clampLogoPositionPct(0, 0, { ...rect, width: 0 }, 20)).toBeNull();
  });

  it("positions StudioPreviewStage subtitles on the source-blur band when that mode is enabled", () => {
    const look = {
      ...DEFAULT_LOOK,
      blurSourceSubs: true,
      blurBandY: 60,
      blurBandHeight: 20,
      captionStyle: { ...DEFAULT_LOOK.captionStyle, subOverBlur: true, subtitleYPercent: 20 },
    };
    const markup = renderToStaticMarkup(React.createElement(StudioPreviewStage, {
      locale: "en", filePreviewUrl: null, previewThumbUrl: null, sourceTab: "file", linkUrl: "", movieTitle: "",
      look, onChangeLook: () => {}, activeJob: null, progressPercent: null, clientProgressLogs: [], activeElapsedSec: 0,
    }));
    expect(markup).toContain('data-testid="preview-blur-band"');
    expect(markup).toContain('data-testid="preview-subtitle-overlay" style="top:70%;transform:translateY(-50%)"');
    const normalLook = {
      ...DEFAULT_LOOK,
      captionStyle: { ...DEFAULT_LOOK.captionStyle, verticalPct: 32, subtitleYPercent: 70 },
    };
    const normalMarkup = renderToStaticMarkup(React.createElement(StudioPreviewStage, {
      locale: "en", filePreviewUrl: null, previewThumbUrl: null, sourceTab: "file", linkUrl: "", movieTitle: "",
      look: normalLook, onChangeLook: () => {}, activeJob: null, progressPercent: null, clientProgressLogs: [], activeElapsedSec: 0,
    }));
    expect(normalMarkup).toContain('data-testid="preview-subtitle-overlay" style="top:32%;transform:translateY(-50%)"');
    const stageSource = fs.readFileSync(path.join(root, "components/StudioPreviewStage.tsx"), "utf8");
    expect(stageSource).toContain("verticalPct: nextSubY");
    expect(stageSource).toContain("const nextBandY");
  });

  it("chooses clean theme-specific hero URLs and falls back from themed to generic to static art", () => {
    expect(heroVideoSourceForTheme("urban-chic")).toBe("/demo/alice-welcome-day.mp4");
    expect(heroVideoSourceForTheme("coral-cream")).toBe("/demo/alice-welcome-day.mp4");
    expect(heroVideoSourceForTheme("midnight-crimson")).toBe("/demo/alice-welcome-night.mp4");
    expect(heroVideoSourceForTheme("obsidian-gold")).toBe("/demo/alice-welcome-night.mp4");
    expect(nextHeroVideoFallback("/demo/alice-welcome-day.mp4")).toBe(HERO_VIDEO_FALLBACK_SRC);
    expect(nextHeroVideoFallback(HERO_VIDEO_FALLBACK_SRC)).toBeNull();
    expect(HERO_STATIC_ART_SRC).toBe("/demo/alice-mascot-static.svg");
    const source = fs.readFileSync(path.join(root, "components/HeroInteractive.tsx"), "utf8");
    for (const attr of ["playsInline", "muted={!audioEnabled}", 'preload="auto"']) expect(source).toContain(attr);
    expect(source).toContain("video.currentTime = 0;");
    expect(source).toContain("video.muted = false;");
    expect(source).toContain("video.loop = false;");
    expect(source).toContain("onEnded={handleVideoEnded}");
    expect(source).toContain("onError={handleVideoError}");
    expect(source).not.toContain("<audio");
    expect(source).not.toContain(".mp3");
    expect(source).toContain("onLoadedData={() => setVideoHasData(true)}");
    expect(source).toContain("setVideoFailed(true)");
    expect(source).toContain("data-testid=\"hero-video-retry\"");
  });

  it("configures MP4 byte-range support and Studio preset handling", () => {
    const config = fs.readFileSync(path.join(root, "next.config.mjs"), "utf8");
    expect(config).toContain('source: "/demo/:path*"');
    expect(config).toContain('key: "Accept-Ranges", value: "bytes"');
    const dockerfile = fs.readFileSync(path.resolve(root, "../../Dockerfile.render"), "utf8");
    expect(dockerfile).toContain("COPY . .");
    for (const asset of ["alice-welcome-day.mp4", "alice-welcome-night.mp4", "alice-welcome.mp4", "alice-mascot-static.svg"]) {
      expect(fs.existsSync(path.join(root, "public/demo", asset))).toBe(true);
    }
    const studio = fs.readFileSync(path.join(root, "components/StudioWizard.tsx"), "utf8");
    const nav = fs.readFileSync(path.join(root, "components/UnifiedNav.tsx"), "utf8");
    expect(nav).toContain('data-testid="nav-quick-modes-trigger"');
    expect(nav).toContain('data-testid="mobile-quick-modes-trigger"');
    expect(studio).toContain('params.get("preset")');
    expect(studio).toContain('applyStudioLookPreset(current, qPreset)');
    expect(studio).toContain('data-testid="studio-quick-modes-trigger"');
  });
});
