import my from "@alice/core/i18n/my.json";
import en from "@alice/core/i18n/en.json";
import th from "@alice/core/i18n/th.json";
import { type Locale } from "@alice/core/i18n";

const DICTIONARIES = { my, en, th } as const;

type Dictionary = (typeof DICTIONARIES)[Locale];

export function dictionary(locale: Locale): Dictionary {
  return DICTIONARIES[locale] ?? DICTIONARIES.my;
}

/**
 * Lookup with `{var}` interpolation. Supports both flat keys ("upload.audioOnly")
 * and nested keys ("errors.INSUFFICIENT_CREDITS"). Missing keys return the key itself.
 */
export function translate(
  locale: Locale,
  key: string,
  vars?: Record<string, string | number>,
): string {
  const dict = dictionary(locale) as unknown as Record<string, unknown>;

  let node: unknown = dict[key];
  if (typeof node !== "string") {
    node = dict;
    for (const part of key.split(".")) {
      if (typeof node !== "object" || node === null) return key;
      node = (node as Record<string, unknown>)[part];
    }
  }
  if (typeof node !== "string") return key;
  if (!vars) return node;
  return node.replace(/\{(\w+)\}/g, (_, name: string) =>
    name in vars ? String(vars[name]) : `{${name}}`,
  );
}
