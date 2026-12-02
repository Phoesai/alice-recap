"use client";

import { BRAND_THEME_PALETTES, BRAND_THEMES, type BrandTheme } from "@alice/core/theme";
import { useThemePreferences } from "./ThemeProvider";
import { translate } from "@/lib/i18n";

function themeName(locale: "my" | "en", theme: BrandTheme): string {
  return translate(locale, theme === "cobalt-gold" ? "theme.brand.cobalt" : "theme.brand.terracotta");
}

export function ThemeQuickControls({ className = "" }: { className?: string }) {
  const { preferences, updatePreferences } = useThemePreferences();
  const groupLabel = translate(preferences.language, "theme.brand");

  return (
    <div
      role="group"
      data-testid="theme-quick-controls"
      aria-label={groupLabel}
      className={`alice-theme-control inline-flex items-center gap-0.5 rounded-xl p-0.5 ${className}`}
    >
      {BRAND_THEMES.map((theme) => {
        const label = themeName(preferences.language, theme);
        const shortLabel = theme === "cobalt-gold" ? "Cobalt" : "Terracotta";
        const compactLabel = theme === "cobalt-gold" ? "C" : "T";
        const palette = BRAND_THEME_PALETTES[theme];
        const active = preferences.brandTheme === theme;

        return (
          <button
            key={theme}
            type="button"
            data-testid={`theme-option-${theme}`}
            aria-label={label}
            aria-pressed={active}
            title={label}
            onClick={() => void updatePreferences({ brandTheme: theme })}
            className="alice-theme-choice inline-flex min-h-[32px] items-center justify-center gap-1 rounded-lg px-1.5 py-1 text-[10px] font-semibold transition sm:px-2"
          >
            <span
              className="h-2.5 w-2.5 shrink-0 rounded-full ring-1 ring-[var(--alice-border)]"
              style={{
                background: `linear-gradient(135deg, ${palette.primary} 0 50%, ${palette.accent} 50% 100%)`,
              }}
              aria-hidden="true"
            />
            <span className="alice-theme-choice-compact" aria-hidden="true">
              {compactLabel}
            </span>
            <span className="alice-theme-choice-short" aria-hidden="true">
              {shortLabel}
            </span>
            <span className="alice-theme-choice-full" aria-hidden="true">
              {label}
            </span>
          </button>
        );
      })}
    </div>
  );
}
