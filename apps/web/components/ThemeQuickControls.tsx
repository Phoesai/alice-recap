"use client";

import { useThemePreferences } from "./ThemeProvider";
import { translate } from "@/lib/i18n";
import { IconMoon, IconSun } from "./Icons";

export function ThemeQuickControls({ className = "" }: { className?: string }) {
  const { preferences, updatePreferences } = useThemePreferences();
  const nextTheme = preferences.brandTheme === "cobalt-gold" ? "terracotta-amber" : "cobalt-gold";
  const themeLabel = translate(
    preferences.language,
    preferences.brandTheme === "cobalt-gold" ? "theme.brand.cobalt" : "theme.brand.terracotta",
  );
  const nextThemeLabel = translate(
    preferences.language,
    nextTheme === "cobalt-gold" ? "theme.brand.cobalt" : "theme.brand.terracotta",
  );
  const nextMode = preferences.colorMode === "dark" ? "light" : "dark";
  const nextModeLabel = translate(preferences.language, `theme.mode.${nextMode}`);
  const switchLabel = translate(preferences.language, "theme.switch");
  const brandLabel = translate(preferences.language, "theme.brand");
  const modeLabel = translate(preferences.language, "theme.modeLabel");

  return (
    <div
      className={`flex items-center gap-1 ${className}`}
      data-testid="theme-quick-controls"
      aria-label="Appearance"
    >
      <button
        type="button"
        data-testid="brand-theme-toggle"
        aria-label={`${switchLabel}: ${nextThemeLabel}`}
        title={`${brandLabel}: ${themeLabel}`}
        onClick={() => void updatePreferences({ brandTheme: nextTheme })}
        className="alice-theme-control inline-flex h-9 min-w-9 items-center justify-center rounded-xl px-2 transition"
      >
        <span
          className="h-3.5 w-3.5 rounded-full ring-2 ring-white/60"
          style={{
            background: preferences.brandTheme === "cobalt-gold"
              ? "linear-gradient(135deg, #0248C1 0 52%, #F8D613 52% 100%)"
              : "linear-gradient(135deg, #EC6426 0 52%, #F8A91F 52% 100%)",
          }}
          aria-hidden="true"
        />
        <span className="sr-only">{themeLabel}</span>
      </button>
      <button
        type="button"
        data-testid="color-mode-toggle"
        aria-label={`${switchLabel}: ${nextModeLabel}`}
        title={`${modeLabel}: ${nextModeLabel}`}
        onClick={() => void updatePreferences({ colorMode: nextMode })}
        className="alice-theme-control inline-flex h-9 min-w-9 items-center justify-center rounded-xl px-2 transition"
      >
        {preferences.colorMode === "dark" ? (
          <IconSun className="h-4 w-4" />
        ) : (
          <IconMoon className="h-4 w-4" />
        )}
      </button>
    </div>
  );
}
