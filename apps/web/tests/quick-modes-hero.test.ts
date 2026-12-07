import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import en from "@alice/core/i18n/en.json";
import my from "@alice/core/i18n/my.json";
import { QuickModesDrawer } from "../components/QuickModesDrawer";
import { UnifiedNav } from "../components/UnifiedNav";
import { translate } from "../lib/i18n";
import { HERO_AUDIO_SYNC_SECONDS, HERO_STATIC_ART_SRC, HERO_VIDEO_FALLBACK_SRC, heroVideoSourceForTheme, nextHeroVideoFallback } from "../lib/hero-video";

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
    const translationKeys = ["quickModes.navLabel", "quickModes.title", "quickModes.subtitle", "quickModes.close", "quickModes.tabsLabel", "quickModes.workflowTab", "quickModes.utilitiesTab", "quickModes.launch", "quickModes.utility.splitter", "quickModes.utility.splitterDesc", "quickModes.utility.fast", "quickModes.utility.webBridge", "quickModes.utility.webBridgeDesc", "quickModes.utility.bridge", "quickModes.utility.voice", "quickModes.utility.voiceDesc", "quickModes.utility.tts", "quickModes.utility.thumbnail", "quickModes.utility.thumbnailDesc", "quickModes.utility.design", "quickModes.utility.creator", "quickModes.utility.creatorDesc", "quickModes.utility.ai", "hero.audioOn", "hero.audioOff", "hero.audioBlocked"] as const;
    for (const key of translationKeys) {
      expect(en[key]).not.toBe(key);
      expect(my[key]).not.toBe(key);
    }
    expect(translate("my", "quickModes.navLabel")).toBe("Mode များ / Preset များ");
    expect(translate("my", "quickModes.workflowTab")).not.toBe("quickModes.workflowTab");
    const source = fs.readFileSync(path.join(root, "components/QuickModesDrawer.tsx"), "utf8");
    for (const href of ["/splitter", "/web", "/tools/voice", "/thumbnail", "/creator"]) expect(source).toContain(`href: "${href}"`);
  });

  it("chooses clean theme-specific hero URLs and falls back from themed to generic to static art", () => {
    expect(heroVideoSourceForTheme("urban-chic")).toBe("/demo/alice-welcome-day.mp4");
    expect(heroVideoSourceForTheme("coral-cream")).toBe("/demo/alice-welcome-day.mp4");
    expect(heroVideoSourceForTheme("midnight-crimson")).toBe("/demo/alice-welcome-night.mp4");
    expect(heroVideoSourceForTheme("obsidian-gold")).toBe("/demo/alice-welcome-night.mp4");
    expect(nextHeroVideoFallback("/demo/alice-welcome-day.mp4")).toBe(HERO_VIDEO_FALLBACK_SRC);
    expect(nextHeroVideoFallback(HERO_VIDEO_FALLBACK_SRC)).toBeNull();
    expect(HERO_STATIC_ART_SRC).toBe("/demo/alice-mascot-static.svg");
    expect(HERO_AUDIO_SYNC_SECONDS).toBe(4.25);
    const source = fs.readFileSync(path.join(root, "components/HeroInteractive.tsx"), "utf8");
    for (const attr of ["playsInline", "muted", 'preload="auto"', 'src="/demo/alice-welcome.mp3"']) expect(source).toContain(attr);
    expect(source).toContain("onError={handleVideoError}");
    expect(source).toContain("setVideoFailed(true)");
  });

  it("configures MP4 byte-range support and Studio preset handling", () => {
    const config = fs.readFileSync(path.join(root, "next.config.mjs"), "utf8");
    expect(config).toContain('source: "/demo/:path*"');
    expect(config).toContain('key: "Accept-Ranges", value: "bytes"');
    const studio = fs.readFileSync(path.join(root, "components/StudioWizard.tsx"), "utf8");
    const nav = fs.readFileSync(path.join(root, "components/UnifiedNav.tsx"), "utf8");
    expect(nav).toContain('data-testid="nav-quick-modes-trigger"');
    expect(nav).toContain('data-testid="mobile-quick-modes-trigger"');
    expect(studio).toContain('params.get("preset")');
    expect(studio).toContain('applyStudioLookPreset(current, qPreset)');
    expect(studio).toContain('data-testid="studio-quick-modes-trigger"');
  });
});
