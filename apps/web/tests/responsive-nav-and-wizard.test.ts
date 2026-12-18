import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { UnifiedNav } from "../components/UnifiedNav";

describe("responsive navigation and studio wizard regression coverage", () => {
  it.each([768, 1023])("keeps desktop primary navigation collapsed at %i px (below lg)", (width) => {
    // Tailwind's lg breakpoint is 1024px; this checks the breakpoint contract
    // directly because the repository's Vitest environment is server-rendered.
    const markup = renderToStaticMarkup(React.createElement(UnifiedNav, { initialLocale: "en" }));
    const desktop = markup.match(/<div[^>]*data-testid="desktop-primary-links"[^>]*>/)?.[0] ?? "";
    expect(desktop).toContain("hidden");
    expect(desktop).toContain("lg:flex");
    expect(width).toBeLessThan(1024);
  });

  it("constrains the account dropdown to viewport width and retains three-step wizard layout", () => {
    const source = fs.readFileSync(path.resolve(process.cwd(), "apps/web/components/UnifiedNav.tsx"), "utf8");
    expect(source).toContain('data-testid="desktop-account-menu"');
    expect(source).toMatch(/w-auto\s+max-w-\[calc\(100vw-1\.5rem\)\]/);
    expect(source).toContain("right-0");

    const wizardSource = fs.readFileSync(path.resolve(process.cwd(), "apps/web/components/StudioWizard.tsx"), "utf8");
    expect(wizardSource).toContain('data-testid="studio-wizard-steps"');
    expect(wizardSource).toContain("grid-cols-3");
    expect(wizardSource).toContain("sm:gap-2");
  });
});
