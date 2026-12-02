import { describe, expect, it } from "vitest";
import {
  APP_AI_PROVIDERS,
  BRAND_THEMES,
  COLOR_MODES,
  DEFAULT_APP_PREFERENCES,
  mergeAppPreferences,
  normalizeAppPreferences,
} from "../src/theme";

describe("brand and app preferences", () => {
  it("defines the two brand palettes and both surface modes", () => {
    expect(BRAND_THEMES).toEqual(["cobalt-gold", "terracotta-amber"]);
    expect(COLOR_MODES).toEqual(["light", "dark"]);
    expect(APP_AI_PROVIDERS).toEqual(["auto", "gemini", "groq", "openrouter"]);
  });

  it("normalizes invalid preference data to the safe defaults", () => {
    expect(normalizeAppPreferences({ brandTheme: "purple", colorMode: "night", language: "fr", aiProvider: "unknown" })).toEqual(
      DEFAULT_APP_PREFERENCES,
    );
  });

  it("merges a partial update without losing other preference values", () => {
    expect(
      mergeAppPreferences(
        {
          brandTheme: "terracotta-amber",
          colorMode: "dark",
          language: "my",
          aiProvider: "groq",
        },
        { colorMode: "light", language: "en" },
      ),
    ).toEqual({
      brandTheme: "terracotta-amber",
      colorMode: "light",
      language: "en",
      aiProvider: "groq",
    });
  });
});
