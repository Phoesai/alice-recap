import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import en from "@alice/core/i18n/en.json";
import my from "@alice/core/i18n/my.json";
import { HelpCenter } from "../components/HelpCenter";
import { LandingShowcase } from "../components/LandingShowcase";
import { BackToTopButton, MagneticButton, ScrollReveal, SpotlightCard, TiltCard } from "../components/ui/MotionPrimitives";
import { MobileHomeHub } from "../components/MobileHomeHub";
import { ToolHubDashboard } from "../components/ToolHubDashboard";
import { UnifiedNav } from "../components/UnifiedNav";
import { translate } from "../lib/i18n";
import {
  CREATOR_TOOL_IDS,
  CREATOR_TOOLS,
  filterToolsByCategory,
  findToolByPath,
  getRecentTools,
  getToolById,
  groupToolsByCategory,
  isRouteActive,
  MAX_RECENT_TOOLS,
  readRecentToolIds,
  RECENT_TOOLS_STORAGE_KEY,
  recordRecentTool,
  TOOL_CATEGORIES,
  type RecentToolsStorageLike,
} from "../lib/tool-registry";

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function createMemoryStorage(): RecentToolsStorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

describe("Unified Creator Tool Registry & Hub", () => {
  it("defines all 9 creator tools with valid routes, categories, badges, handoffs, and EN/MY i18n keys", () => {
    expect(CREATOR_TOOLS).toHaveLength(10);
    expect(CREATOR_TOOLS.map((t) => t.id)).toEqual([...CREATOR_TOOL_IDS]);

    const seenHrefs = new Set<string>();
    for (const tool of CREATOR_TOOLS) {
      expect(tool.href.startsWith("/")).toBe(true);
      expect(seenHrefs.has(tool.href)).toBe(false);
      seenHrefs.add(tool.href);

      expect(TOOL_CATEGORIES).toContain(tool.category);
      expect(["$0", "BYOK", "Core", "Free"]).toContain(tool.badge);
      expect(tool.nextSteps.length).toBeGreaterThanOrEqual(1);

      for (const next of tool.nextSteps) {
        const target = getToolById(next.toolId);
        expect(target).not.toBeNull();
        expect(target?.href).toBe(next.href);
        expect(target?.i18nTitleKey).toBe(next.i18nTitleKey);
      }

      const enTitle = translate("en", tool.i18nTitleKey);
      const myTitle = translate("my", tool.i18nTitleKey);
      const enDesc = translate("en", tool.i18nDescKey);
      const myDesc = translate("my", tool.i18nDescKey);

      expect(enTitle).not.toBe(tool.i18nTitleKey);
      expect(myTitle).not.toBe(tool.i18nTitleKey);
      expect(enDesc).not.toBe(tool.i18nDescKey);
      expect(myDesc).not.toBe(tool.i18nDescKey);
      expect((en as unknown as Record<string, unknown>)[tool.i18nTitleKey]).toBe(enTitle);
      expect((my as unknown as Record<string, unknown>)[tool.i18nTitleKey]).toBe(myTitle);
    }
  });

  it("filters and groups tools accurately across all 4 categories", () => {
    expect(filterToolsByCategory("all")).toHaveLength(10);
    expect(filterToolsByCategory("video").map((t) => t.id)).toEqual([
      "studio",
      "music-video",
      "splitter",
      "analyzer",
    ]);
    expect(filterToolsByCategory("audio").map((t) => t.id)).toEqual(["voices"]);
    expect(filterToolsByCategory("visual").map((t) => t.id)).toEqual([
      "thumbnail",
      "images",
      "creator",
    ]);
    expect(filterToolsByCategory("workspace").map((t) => t.id)).toEqual(["web", "library"]);

    const grouped = groupToolsByCategory();
    const flattened = [
      ...grouped.video,
      ...grouped.audio,
      ...grouped.visual,
      ...grouped.workspace,
    ];
    expect(flattened).toHaveLength(10);
    expect(new Set(flattened.map((t) => t.id)).size).toBe(10);
  });

  it("tracks recently used tools in localStorage (`alice_recent_tools_v1`), deduplicating and capping at 3", () => {
    const storage = createMemoryStorage();
    expect(readRecentToolIds(storage)).toEqual([]);
    expect(getRecentTools(storage)).toEqual([]);

    expect(recordRecentTool("creator", storage)).toEqual(["creator"]);
    expect(recordRecentTool("thumbnail", storage)).toEqual(["thumbnail", "creator"]);
    expect(recordRecentTool("voices", storage)).toEqual(["voices", "thumbnail", "creator"]);
    expect(recordRecentTool("studio", storage)).toEqual(["studio", "voices", "thumbnail"]);

    // Visiting an earlier tool moves it to front without exceeding 3
    expect(recordRecentTool("voices", storage)).toEqual(["voices", "studio", "thumbnail"]);
    expect(readRecentToolIds(storage)).toHaveLength(MAX_RECENT_TOOLS);

    // Unknown tool IDs do not corrupt recent list
    expect(recordRecentTool("nonexistent-tool", storage)).toEqual(["voices", "studio", "thumbnail"]);

    // Malformed storage JSON gracefully falls back to []
    storage.setItem(RECENT_TOOLS_STORAGE_KEY, "{broken-json");
    expect(readRecentToolIds(storage)).toEqual([]);

    // Corrupted array entries are sanitized & capped
    storage.setItem(
      RECENT_TOOLS_STORAGE_KEY,
      JSON.stringify(["bogus", "library", "library", "images", "splitter", "studio"]),
    );
    expect(readRecentToolIds(storage)).toEqual(["library", "images", "splitter"]);
    expect(getRecentTools(storage).map((t) => t.href)).toEqual(["/library", "/images", "/splitter"]);
  });

  it("matches active routes and identifies tools without false prefix collisions", () => {
    expect(isRouteActive("/", "/")).toBe(true);
    expect(isRouteActive("/studio", "/")).toBe(false);
    expect(isRouteActive("/hub", "/hub")).toBe(true);
    expect(isRouteActive("/hub?category=video", "/hub")).toBe(true);
    expect(isRouteActive("/studio/job-123", "/studio")).toBe(true);
    expect(isRouteActive("/studio-extra", "/studio")).toBe(false);

    expect(findToolByPath("/thumbnail")?.id).toBe("thumbnail");
    expect(findToolByPath("/library/item-9?tab=audio")?.id).toBe("library");
    expect(findToolByPath("/plans")).toBeNull();
  });

  it("renders ToolHubDashboard via SSR in EN & MY with workflow strip, filters, recent row, and all 8 cards", () => {
    const enHtml = renderToStaticMarkup(
      React.createElement(ToolHubDashboard, {
        locale: "en",
        initialRecentTools: [getToolById("creator")!, getToolById("thumbnail")!],
      }),
    );
    expect(enHtml).toContain("Creator Tool Hub");
    expect(enHtml).toContain(escapeHtml("$0 Free Ready"));
    expect(enHtml).toContain('data-testid="hub-workflow-strip"');
    expect(enHtml).toContain('href="/creator"');
    expect(enHtml).toContain('href="/images"');
    expect(enHtml).toContain('href="/thumbnail"');
    expect(enHtml).toContain('href="/tools/voice"');
    expect(enHtml).toContain('href="/studio"');
    expect(enHtml).toContain('data-testid="hub-recent-tools"');
    expect(enHtml).toContain("All (10)");
    expect(enHtml).toContain("overflow-x-hidden");
    expect(enHtml).toContain("min-h-[44px]");
    expect(enHtml).toContain("alice-card-hover");
    expect(enHtml).toContain("alice-spotlight");
    expect(enHtml).toContain('data-scroll-reveal-ready="false"');

    for (const tool of CREATOR_TOOLS) {
      expect(enHtml).toContain(`data-testid="hub-tool-card-${tool.id}"`);
      expect(enHtml).toContain(escapeHtml(translate("en", tool.i18nTitleKey)));
    }

    const myHtml = renderToStaticMarkup(
      React.createElement(ToolHubDashboard, { locale: "my" }),
    );
    expect(myHtml).toContain(escapeHtml(my["hub.title"]));
    expect(myHtml).toContain("အားလုံး (10)");
    expect(myHtml).not.toContain('data-testid="hub-recent-tools"');
    for (const tool of CREATOR_TOOLS) {
      expect(myHtml).toContain(escapeHtml(translate("my", tool.i18nTitleKey)));
    }

    // Category pre-filter limits rendered cards cleanly
    const audioOnlyHtml = renderToStaticMarkup(
      React.createElement(ToolHubDashboard, { locale: "en", initialCategory: "audio" }),
    );
    expect(audioOnlyHtml).toContain('data-testid="hub-tool-card-voices"');
    expect(audioOnlyHtml).not.toContain('data-testid="hub-tool-card-studio"');
  });

  it("renders the mobile Home Hub and Help Center cards with the requested routes in EN & MY", () => {
    const hubHtml = renderToStaticMarkup(React.createElement(MobileHomeHub, { locale: "en" }));
    expect(hubHtml).toContain('data-testid="mobile-home-hub"');
    expect(hubHtml).toContain("alice-card-hover");
    expect(hubHtml).toContain("alice-spotlight");
    expect(hubHtml).toContain("Featured Tools");
    expect(hubHtml).toContain("More Creative Tools");
    expect(hubHtml).toContain('href="/studio?mode=AI"');
    expect(hubHtml).toContain('href="/studio?mode=SUBTITLE"');
    expect(hubHtml).toContain('href="/tools/voice"');
    expect(hubHtml).toContain('href="/tools/analyzer"');
    expect(hubHtml).toContain('href="/tools/thumbnail"');
    expect(hubHtml).toContain('href="/tools/story"');
    expect(hubHtml).toContain('href="/tools/content"');
    expect((hubHtml.match(/data-testid="hub-feature-/g) ?? []).length).toBe(3);
    expect((hubHtml.match(/data-testid="hub-creative-/g) ?? []).length).toBe(4);

    const helpHtml = renderToStaticMarkup(React.createElement(HelpCenter, { locale: "my" }));
    expect(helpHtml).toContain("အကူအညီစင်တာ");
    for (const number of ["01", "02", "03", "04", "05", "06", "07", "08"]) {
      expect(helpHtml).toContain(`data-testid="help-tutorial-${number}"`);
    }
    for (const channel of ["facebook", "youtube", "tiktok", "telegram"]) {
      expect(helpHtml).toContain(`data-testid="help-social-${channel}"`);
    }
  });

  it("renders UnifiedNav via SSR in EN & MY with desktop dropdown, mobile bottom nav, slide-up drawer, and aria-current", () => {
    const desktopOpenHtml = renderToStaticMarkup(
      React.createElement(UnifiedNav, {
        initialLocale: "en",
        currentPathname: "/hub",
        initialToolsOpen: true,
      }),
    );
    expect(desktopOpenHtml).toContain('data-testid="unified-nav"');
    expect(desktopOpenHtml).toContain("alice-glass-nav");
    expect(desktopOpenHtml).toContain('data-testid="theme-popover-menu"');
    expect(desktopOpenHtml).toContain('data-open="true"');
    expect(desktopOpenHtml).toContain('data-testid="desktop-primary-links"');
    expect(desktopOpenHtml).toContain("max-w-full overflow-x-clip");
    expect(desktopOpenHtml).toContain("gap-1.5 lg:flex xl:gap-2.5");
    expect(desktopOpenHtml).toContain('data-testid="mobile-bottom-nav"');
    expect(desktopOpenHtml).toContain('data-testid="theme-quick-controls"');
    expect(desktopOpenHtml).toContain('data-testid="app-status-pill"');
    expect(desktopOpenHtml).toContain('data-testid="desktop-all-tools-menu"');
    expect(desktopOpenHtml).toContain('href="/hub" aria-current="page"');
    expect(desktopOpenHtml).toContain('href="/history"');
    expect(desktopOpenHtml).toContain('href="/plans"');
    expect(desktopOpenHtml).toContain('href="/profile"');
    expect(desktopOpenHtml).toContain("All Tools");
    expect(desktopOpenHtml).toContain("pb-safe");

    const navSource = fs.readFileSync(
      path.resolve(process.cwd(), "apps/web/components/UnifiedNav.tsx"),
      "utf8",
    );
    expect(navSource).toContain('data-testid="desktop-account-btn"');
    expect(navSource).toContain('data-testid="desktop-account-menu"');
    expect(navSource).toContain("max-w-[calc(100vw-1.5rem)]");
    expect(navSource).toContain("ml-auto flex min-w-0 shrink-0 items-center");
    expect(navSource).toContain("overflow-x-clip");

    for (const tool of CREATOR_TOOLS) {
      expect(desktopOpenHtml).toContain(`href="${tool.href}"`);
      expect(desktopOpenHtml).toContain(escapeHtml(translate("en", tool.i18nTitleKey)));
    }

    const mobileDrawerOpenHtml = renderToStaticMarkup(
      React.createElement(UnifiedNav, {
        initialLocale: "my",
        currentPathname: "/studio",
        initialDrawerOpen: true,
      }),
    );
    expect(mobileDrawerOpenHtml).toContain('data-testid="mobile-tools-drawer"');
    expect(mobileDrawerOpenHtml).toContain('href="/studio" aria-current="page"');
    expect(mobileDrawerOpenHtml).toContain(escapeHtml(my["nav.allTools"]));
    expect(mobileDrawerOpenHtml).toContain(escapeHtml(my["nav.history"]));
    expect(mobileDrawerOpenHtml).toContain(escapeHtml(my["nav.profile"]));
    expect(mobileDrawerOpenHtml).toContain(escapeHtml(my["nav.library"]));
    for (const tool of CREATOR_TOOLS) {
      expect(mobileDrawerOpenHtml).toContain(escapeHtml(translate("my", tool.i18nTitleKey)));
    }
  });

  it("renders the landing showcase and reusable motion primitives without hiding server content", () => {
    const showcase = renderToStaticMarkup(React.createElement(LandingShowcase, { locale: "en" }));
    expect(showcase).toContain("alice-hero-parallax");
    expect(showcase).toContain("studio-card");

    const primitives = renderToStaticMarkup(React.createElement("div", null,
      React.createElement(MagneticButton, null, React.createElement("a", { href: "/studio" }, "Open Studio")),
      React.createElement(SpotlightCard, null, React.createElement("article", null, "Spotlight")),
      React.createElement(TiltCard, null, React.createElement("article", null, "Tilt")),
      React.createElement(ScrollReveal, null, React.createElement("section", null, "Reveal")),
      React.createElement(BackToTopButton),
    ));
    expect(primitives).toContain("alice-magnetic");
    expect(primitives).toContain("alice-spotlight");
    expect(primitives).toContain("alice-tilt-card");
    expect(primitives).toContain('data-scroll-reveal-ready="false"');
    expect(primitives).toContain('data-testid="back-to-top"');
    expect(primitives).toContain("Open Studio");
    expect(primitives).toContain("Reveal");

    const homepage = fs.readFileSync(path.resolve(process.cwd(), "apps/web/app/page.tsx"), "utf8");
    const styles = fs.readFileSync(path.resolve(process.cwd(), "apps/web/app/globals.css"), "utf8");
    const plans = fs.readFileSync(path.resolve(process.cwd(), "apps/web/components/PlansCheckout.tsx"), "utf8");
    expect(homepage).toContain("<MagneticButton>");
    expect(homepage).toContain("<BackToTopButton />");
    expect(homepage).toContain("<ScrollReveal>");
    expect(styles.replace(/\r\n/g, "\n")).toContain("html {\n  scroll-behavior: smooth;");
    expect(styles).toContain(".alice-glass-nav");
    expect(styles).toContain(".alice-card-hover:hover");
    expect(styles).toContain(".alice-spotlight::before");
    expect(styles).toContain("@media (prefers-reduced-motion: reduce)");
    expect(plans).toContain("studio-card alice-card-hover");
  });

  it("wires UnifiedNav into RootLayout with mobile bottom-bar clearance and /hub route", () => {
    const layoutSource = fs.readFileSync(
      path.resolve(process.cwd(), "apps/web/app/layout.tsx"),
      "utf8",
    );
    expect(layoutSource).toContain("UnifiedNav");
    expect(layoutSource).toContain("ThemeProvider");
    expect(layoutSource).toContain("data-brand-theme={initialPreferences.brandTheme}");
    expect(layoutSource).toContain("<UnifiedNav initialLocale={locale} />");
    expect(layoutSource).toContain("pb-24");
    expect(layoutSource).toContain("pb-20");

    const hubPageSource = fs.readFileSync(
      path.resolve(process.cwd(), "apps/web/app/hub/page.tsx"),
      "utf8",
    );
    expect(hubPageSource).toContain("MobileHomeHub");
    expect(hubPageSource).toContain("normaliseLocale");
  });
});
