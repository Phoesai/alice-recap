export const BRAND_THEMES = ["cobalt-gold", "terracotta-amber"] as const;
export const COLOR_MODES = ["light", "dark"] as const;
export const APP_LANGUAGES = ["my", "en"] as const;
export const APP_AI_PROVIDERS = ["auto", "gemini", "groq", "openrouter"] as const;

export type BrandTheme = (typeof BRAND_THEMES)[number];
export type ColorMode = (typeof COLOR_MODES)[number];
export type AppLanguage = (typeof APP_LANGUAGES)[number];
export type AppAiProvider = (typeof APP_AI_PROVIDERS)[number];

export interface AppPreferences {
  brandTheme: BrandTheme;
  colorMode: ColorMode;
  language: AppLanguage;
  aiProvider: AppAiProvider;
}

export const DEFAULT_APP_PREFERENCES: AppPreferences = {
  brandTheme: "cobalt-gold",
  colorMode: "dark",
  language: "my",
  aiProvider: "auto",
};

export const APP_PREFERENCES_STORAGE_KEY = "alice_preferences_v1";
export const BRAND_THEME_COOKIE = "alice_brand_theme";
export const COLOR_MODE_COOKIE = "alice_color_mode";

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function normalizeAppPreferences(
  value: unknown,
  fallback: AppPreferences = DEFAULT_APP_PREFERENCES,
): AppPreferences {
  const input = isRecord(value) ? value : {};

  return {
    brandTheme: (BRAND_THEMES as readonly unknown[]).includes(input.brandTheme)
      ? (input.brandTheme as BrandTheme)
      : fallback.brandTheme,
    colorMode: (COLOR_MODES as readonly unknown[]).includes(input.colorMode)
      ? (input.colorMode as ColorMode)
      : fallback.colorMode,
    language: (APP_LANGUAGES as readonly unknown[]).includes(input.language)
      ? (input.language as AppLanguage)
      : fallback.language,
    aiProvider: (APP_AI_PROVIDERS as readonly unknown[]).includes(input.aiProvider)
      ? (input.aiProvider as AppAiProvider)
      : fallback.aiProvider,
  };
}

export function mergeAppPreferences(
  current: AppPreferences,
  patch: Partial<AppPreferences>,
): AppPreferences {
  return normalizeAppPreferences({ ...current, ...patch }, current);
}
