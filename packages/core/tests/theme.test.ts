import { describe, expect, it } from "vitest";
import {
  APP_AI_PROVIDERS,
  BRAND_THEMES,
  BRAND_THEME_PALETTES,
  DEFAULT_APP_PREFERENCES,
  mergeAppPreferences,
  normalizeAppPreferences,
} from "../src/theme";

describe("four-theme app preferences", () => {
  it("defines four fixed four-color palettes", () => {
    expect(BRAND_THEMES).toEqual([
      "midnight-crimson",
      "obsidian-gold",
      "urban-chic",
      "coral-cream",
    ]);
    expect(BRAND_THEME_PALETTES).toEqual({
      "midnight-crimson": {
        background: "#030B18",
        primary: "#FE0032",
        accent: "#F5EAE4",
        ink: "#313E60",
      },
      "obsidian-gold": {
        background: "#131313",
        primary: "#FEDA87",
        accent: "#2A2C2B",
        ink: "#191919",
      },
      "urban-chic": {
        background: "#ECF0F1",
        primary: "#E74C3C",
        accent: "#3498DB",
        ink: "#2C3E50",
      },
      "coral-cream": {
        background: "#FBF5E8",
        primary: "#E25A53",
        accent: "#FDB35D",
        ink: "#A4D9D6",
      },
    });
    expect(APP_AI_PROVIDERS).toEqual(["auto", "gemini", "groq", "openrouter"]);
    expect(DEFAULT_APP_PREFERENCES).toEqual({
      brandTheme: "midnight-crimson",
      language: "my",
      aiProvider: "auto",
    });
    expect(DEFAULT_APP_PREFERENCES).not.toHaveProperty("colorMode");
  });

  it("normalizes invalid and legacy preference data cleanly", () => {
    expect(
      normalizeAppPreferences({
        brandTheme: "purple",
        colorMode: "light",
        language: "fr",
        aiProvider: "unknown",
      }),
    ).toEqual(DEFAULT_APP_PREFERENCES);

    expect(normalizeAppPreferences({ brandTheme: "cobalt-gold" }).brandTheme).toBe(
      "midnight-crimson",
    );
    expect(normalizeAppPreferences({ brandTheme: "terracotta-amber" }).brandTheme).toBe(
      "urban-chic",
    );
  });

  it("merges a partial update without losing other preferences", () => {
    expect(
      mergeAppPreferences(
        {
          brandTheme: "urban-chic",
          language: "my",
          aiProvider: "groq",
        },
        { brandTheme: "obsidian-gold", language: "en" },
      ),
    ).toEqual({
      brandTheme: "obsidian-gold",
      language: "en",
      aiProvider: "groq",
    });
  });
});