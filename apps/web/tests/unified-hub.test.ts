import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import en from "@alice/core/i18n/en.json";
import my from "@alice/core/i18n/my.json";
import { HelpCenter } from "../components/HelpCenter";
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
  it("defines all 10 creator tools with valid routes, categories, badges, handoffs, and EN/MY i18n keys", () => {
    expect(CREATOR_TOOLS).toHaveLength(10);
    expect(CREATOR_TOOLS.map((t) => t.id)).toEqual([...CREATOR_TOOL_IDS]);

    const seenHrefs = new Set<string>();
    for (const tool of CREATOR_TOOLS) {
      expect(tool.href.startsWith("/")).toBe(true);
      expect(seenHrefs.has(tool.href)).toBe(false);
      seenHrefs.add(tool.href);

      expect(TOOL_CATEGORIES).toContain(tool.category);
      expect(["$0", "BYOK", "Core"]).toContain(tool.badge);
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
      "story",
    ]);
    expect(filterToolsByCategory("workspace").map((t) => t.id)).toEqual(["library"]);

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
    expect(findToolByPath("/tools/story")?.id).toBe("story");
    expect(findToolByPath("/tools/content")).toBeNull();
    expect(findToolByPath("/library/item-9?tab=audio")?.id).toBe("library");
    expect(findToolByPath("/plans")).toBeNull();
  });

  it("renders ToolHubDashboard via SSR in EN & MY with workflow strip, filters, recent row, and all 10 cards", () => {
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

  it("renders the mobile Home Hub from the shared registry and Help Center tutorials in EN & MY", () => {
    const hubHtml = renderToStaticMarkup(React.createElement(MobileHomeHub, { locale: "en" }));
    expect(hubHtml).toContain('data-testid="mobile-home-hub"');
    expect(hubHtml).toContain(escapeHtml(en["nav.allTools"]));
    expect(hubHtml).not.toContain('href="/tools/content"');
    for (const tool of CREATOR_TOOLS) {
      expect(hubHtml).toContain(`data-testid="hub-tool-card-${tool.id}"`);
      expect(hubHtml).toContain(`href="${tool.href}"`);
      expect(hubHtml).toContain(escapeHtml(translate("en", tool.i18nTitleKey)));
      expect(hubHtml).toContain(escapeHtml(translate("en", tool.i18nDescKey)));
      expect(hubHtml).toContain(escapeHtml(translate("en", `hub.category.${tool.category}`)));
      expect(hubHtml).toContain(escapeHtml(tool.badge));
    }

    const mobileNavHtml = renderToStaticMarkup(
      React.createElement(UnifiedNav, { initialLocale: "en", initialDrawerOpen: true }),
    );
    for (const tool of CREATOR_TOOLS) {
      expect(mobileNavHtml).toContain(escapeHtml(translate("en", tool.i18nDescKey)));
    }

    const helpHtml = renderToStaticMarkup(React.createElement(HelpCenter, { locale: "my" }));
    expect(helpHtml).toContain("အကူအညီစင်တာ");
    for (const number of ["01", "02", "03", "04", "05", "06", "07", "08"]) {
      expect(helpHtml).toContain(`data-testid="help-tutorial-${number}"`);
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
    expect(desktopOpenHtml).toContain('data-testid="mobile-bottom-nav"');
    expect(desktopOpenHtml).toContain('data-testid="theme-quick-controls"');
    expect(desktopOpenHtml).toContain('data-testid="desktop-all-tools-menu"');
    expect(desktopOpenHtml).toContain('href="/hub" aria-current="page"');
    expect(desktopOpenHtml).toContain('href="/history"');
    expect(desktopOpenHtml).toContain('href="/plans"');
    expect(desktopOpenHtml).toContain('href="/profile"');
    expect(desktopOpenHtml).toContain("All Tools");
    expect(desktopOpenHtml).toContain("pb-safe");

    for (const tool of CREATOR_TOOLS) {
      expect(desktopOpenHtml).toContain(`href="${tool.href}"`);
      expect(desktopOpenHtml).toContain(escapeHtml(translate("en", tool.i18nTitleKey)));
      expect(desktopOpenHtml).toContain(escapeHtml(translate("en", tool.i18nDescKey)));
      expect(desktopOpenHtml).toContain(escapeHtml(translate("en", `hub.category.${tool.category}`)));
      expect(desktopOpenHtml).toContain(escapeHtml(tool.badge));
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
      expect(mobileDrawerOpenHtml).toContain(`href="${tool.href}"`);
      expect(mobileDrawerOpenHtml).toContain(escapeHtml(translate("my", tool.i18nTitleKey)));
      expect(mobileDrawerOpenHtml).toContain(escapeHtml(translate("my", tool.i18nDescKey)));
      expect(mobileDrawerOpenHtml).toContain(
        escapeHtml(translate("my", `hub.category.${tool.category}`)),
      );
      expect(mobileDrawerOpenHtml).toContain(escapeHtml(tool.badge));
    }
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
