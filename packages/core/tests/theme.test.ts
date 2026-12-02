import { describe, expect, it } from "vitest";
import {
  APP_AI_PROVIDERS,
  BRAND_THEMES,
  BRAND_THEME_PALETTES,
  DEFAULT_APP_PREFERENCES,
  mergeAppPreferences,
  normalizeAppPreferences,
} from "../src/theme";

describe("two-theme app preferences", () => {
  it("defines exactly two fixed four-color palettes", () => {
    expect(BRAND_THEMES).toEqual(["cobalt-gold", "terracotta-amber"]);
    expect(BRAND_THEME_PALETTES).toEqual({
      "cobalt-gold": {
        background: "#1A1A1A",
        primary: "#0248C1",
        accent: "#F8D613",
        ink: "#FBFCFC",
      },
      "terracotta-amber": {
        background: "#FDE3CF",
        primary: "#EC6426",
        accent: "#F8A91F",
        ink: "#632713",
      },
    });
    expect(APP_AI_PROVIDERS).toEqual(["auto", "gemini", "groq", "openrouter"]);
    expect(DEFAULT_APP_PREFERENCES).toEqual({
      brandTheme: "cobalt-gold",
      language: "my",
      aiProvider: "auto",
    });
    expect(DEFAULT_APP_PREFERENCES).not.toHaveProperty("colorMode");
  });

  it("normalizes invalid and legacy preference data without restoring colorMode", () => {
    expect(
      normalizeAppPreferences({
        brandTheme: "purple",
        colorMode: "light",
        language: "fr",
        aiProvider: "unknown",
      }),
    ).toEqual(DEFAULT_APP_PREFERENCES);
  });

  it("merges a partial update without losing other preferences", () => {
    expect(
      mergeAppPreferences(
        {
          brandTheme: "terracotta-amber",
          language: "my",
          aiProvider: "groq",
        },
        { brandTheme: "cobalt-gold", language: "en" },
      ),
    ).toEqual({
      brandTheme: "cobalt-gold",
      language: "en",
      aiProvider: "groq",
    });
  });
});
