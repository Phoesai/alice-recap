export const BRAND_THEMES = [
  "midnight-crimson",
  "obsidian-gold",
  "urban-chic",
  "coral-cream",
] as const;
export const APP_LANGUAGES = ["my", "en"] as const;
export const APP_AI_PROVIDERS = ["auto", "gemini", "groq", "openrouter"] as const;

export type BrandTheme = (typeof BRAND_THEMES)[number];
export type AppLanguage = (typeof APP_LANGUAGES)[number];
export type AppAiProvider = (typeof APP_AI_PROVIDERS)[number];

/** The four supported visual palettes; surface shades are derived from these tokens. */
export const BRAND_THEME_PALETTES = {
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
} as const satisfies Record<BrandTheme, {
  background: string;
  primary: string;
  accent: string;
  ink: string;
}>;

export const BRAND_THEME_META: Record<
  BrandTheme,
  {
    name: string;
    shortName: string;
    mode: "dark" | "light";
    vibeEn: string;
    vibeMy: string;
    swatches: readonly [string, string, string, string];
  }
> = {
  "midnight-crimson": {
    name: "Midnight Crimson",
    shortName: "Crimson",
    mode: "dark",
    vibeEn: "Creator Studio Dark",
    vibeMy: "ညဘက်သုံး Creator Dark",
    swatches: ["#030B18", "#313E60", "#FE0032", "#F5EAE4"],
  },
  "obsidian-gold": {
    name: "Obsidian Gold",
    shortName: "Obsidian",
    mode: "dark",
    vibeEn: "Luxury Dark Studio",
    vibeMy: "မျက်စိအေး Luxury Dark",
    swatches: ["#131313", "#191919", "#2A2C2B", "#FEDA87"],
  },
  "urban-chic": {
    name: "Urban Chic",
    shortName: "Urban",
    mode: "light",
    vibeEn: "Crisp Daylight Pro",
    vibeMy: "ကြည်လင် Daylight Light",
    swatches: ["#ECF0F1", "#2C3E50", "#E74C3C", "#3498DB"],
  },
  "coral-cream": {
    name: "Coral Cream",
    shortName: "Coral",
    mode: "light",
    vibeEn: "Soft Pastel Aesthetic",
    vibeMy: "နူးညံ့ Pastel Light",
    swatches: ["#FBF5E8", "#E25A53", "#FDB35D", "#A4D9D6"],
  },
};

export interface AppPreferences {
  brandTheme: BrandTheme;
  language: AppLanguage;
  aiProvider: AppAiProvider;
}

export const DEFAULT_APP_PREFERENCES: AppPreferences = {
  brandTheme: "midnight-crimson",
  language: "my",
  aiProvider: "auto",
};

export const APP_PREFERENCES_STORAGE_KEY = "alice_preferences_v1";
export const BRAND_THEME_COOKIE = "alice_brand_theme";

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normalizeBrandThemeValue(raw: unknown): BrandTheme | null {
  if (typeof raw !== "string") return null;
  const val = raw.trim().toLowerCase();
  if (val === "midnight-crimson" || val === "cobalt-gold" || val === "dark") {
    return "midnight-crimson";
  }
  if (val === "obsidian-gold") {
    return "obsidian-gold";
  }
  if (val === "urban-chic" || val === "terracotta-amber" || val === "light") {
    return "urban-chic";
  }
  if (val === "coral-cream") {
    return "coral-cream";
  }
  return null;
}

export function normalizeAppPreferences(
  value: unknown,
  fallback: AppPreferences = DEFAULT_APP_PREFERENCES,
): AppPreferences {
  const input = isRecord(value) ? value : {};
  const normalizedTheme = normalizeBrandThemeValue(input.brandTheme);

  return {
    brandTheme: normalizedTheme ?? fallback.brandTheme,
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