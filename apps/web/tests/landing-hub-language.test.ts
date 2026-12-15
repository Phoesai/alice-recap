import { readFileSync } from "node:fs";
import path from "node:path";
import React from "react";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { MobileHomeHub } from "../components/MobileHomeHub";
import { dictionary } from "../lib/i18n";

describe("landing and hub language selection", () => {
  it("provides English copy for the landing hero, modes, feature cards, and hub actions", () => {
    const en = dictionary("en");
    expect(en["landing.heroHeadline"]).toMatch(/Turn hour-long movies/i);
    for (const mode of ["AI", "PRO", "DUBBING", "SUBTITLE", "MANUAL"] as const) {
      expect(en[`studio.modeDesc.${mode}`]).not.toMatch(/[\u1000-\u109f]/);
    }
    const html = renderToStaticMarkup(React.createElement(MobileHomeHub, { locale: "en" }));
    expect(html).toContain("Your creator workspace");
    expect(html).toContain("Featured Tools");
    expect(html).toContain("Web Video &amp; Subtitle Editor");
    expect(html).toContain("Open CapCut Web");
    expect(html).not.toMatch(/[\u1000-\u109f]/);
  });

  it("reads the landing locale from the same cookie and refreshes server-rendered page content without a full reload", () => {
    const root = readFileSync(path.resolve(process.cwd(), "apps/web/app/page.tsx"), "utf8");
    const nav = readFileSync(path.resolve(process.cwd(), "apps/web/components/UnifiedNav.tsx"), "utf8");
    expect(root).toContain("cookieStore.get(LOCALE_COOKIE)?.value");
    expect(root).toContain("<HeroInteractive locale={locale} />");
    expect(nav).toContain('new CustomEvent("alice-locale-change"');
    expect(nav).toContain("window.location.reload()");
    expect(nav).not.toContain("useRouter");
  });

  it("keeps the default Studio route clean and exposes explicit job continuation and reattach guidance", () => {
    const studio = readFileSync(path.resolve(process.cwd(), "apps/web/components/StudioWizard.tsx"), "utf8");
    const library = readFileSync(path.resolve(process.cwd(), "apps/web/components/LibraryPanel.tsx"), "utf8");
    expect(studio).toContain('searchParams?.get("jobId")');
    expect(studio).toContain('searchParams?.get("draftId")');
    expect(studio).toContain("const saved = urlDraftId ? window.localStorage.getItem(STUDIO_DRAFT_STORAGE_KEY) : null");
    expect(studio).toContain('data-testid="studio-new-video"');
    expect(studio).toContain("failedBrowserRendersRef.current.has(job.id)");
    expect(studio).toContain("t[\"studio.localVideoMissingDesc\"]");
    expect(library).toContain('href={`/studio?jobId=${encodeURIComponent(job.id)}`}');
    expect(library).toContain("t[\"library.localVideoMissing\"]");
  });
});
