/**
 * ALICE Recap — locale plumbing (plan §16.1). Locale lives in a cookie, no route prefix.
 */
export const LOCALES = ["my", "en", "th"] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = "my";
export const LOCALE_COOKIE = "alice_locale";

export function isLocale(value: unknown): value is Locale {
  return typeof value === "string" && (LOCALES as readonly string[]).includes(value);
}

export function normaliseLocale(value: unknown): Locale {
  return isLocale(value) ? value : DEFAULT_LOCALE;
}

export function localeFromAcceptLanguage(header: string | null | undefined): Locale {
  if (!header) return DEFAULT_LOCALE;
  const parts = header.split(",").map((p) => p.trim().toLowerCase());
  for (const part of parts) {
    const tag = part.split(";")[0] ?? "";
    if (tag.startsWith("my")) return "my";
    if (tag.startsWith("th")) return "th";
    if (tag.startsWith("en")) return "en";
  }
  return DEFAULT_LOCALE;
}
