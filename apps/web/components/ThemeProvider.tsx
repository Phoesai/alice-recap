"use client";

import {
  APP_PREFERENCES_STORAGE_KEY,
  BRAND_THEME_COOKIE,
  DEFAULT_APP_PREFERENCES,
  normalizeAppPreferences,
  BRAND_THEME_META,
  type AppPreferences,
} from "@alice/core/theme";
import { LOCALE_COOKIE } from "@alice/core/i18n";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { apiFetch } from "@/lib/client-api";

export type AppPreferencePatch = Partial<AppPreferences>;

type ThemeContextValue = {
  preferences: AppPreferences;
  ready: boolean;
  updatePreferences: (patch: AppPreferencePatch) => Promise<void>;
};

const ThemeContext = createContext<ThemeContextValue>({
  preferences: DEFAULT_APP_PREFERENCES,
  ready: false,
  updatePreferences: async () => {},
});

function writePreferenceCookie(name: string, value: string) {
  try {
    document.cookie = `${name}=${encodeURIComponent(value)}; path=/; max-age=${60 * 60 * 24 * 365}; SameSite=Lax`;
  } catch {
    // Cookie storage may be blocked; localStorage remains the client fallback.
  }
}

function readLocaleCookie(): AppPreferences["language"] | null {
  try {
    const entry = document.cookie.split(";").map((part) => part.trim()).find((part) => part.startsWith(`${LOCALE_COOKIE}=`));
    const value = entry ? decodeURIComponent(entry.slice(LOCALE_COOKIE.length + 1)) : "";
    return value === "en" || value === "my" ? value : null;
  } catch {
    return null;
  }
}

function readStoredPreferences(): AppPreferences | null {
  try {
    const raw = window.localStorage.getItem(APP_PREFERENCES_STORAGE_KEY);
    if (!raw) return null;
    const stored = normalizeAppPreferences(JSON.parse(raw));
    const cookieLocale = readLocaleCookie();
    return cookieLocale ? { ...stored, language: cookieLocale } : stored;
  } catch {
    return null;
  }
}

export function ThemeProvider({
  children,
  initialPreferences = DEFAULT_APP_PREFERENCES,
}: {
  children: React.ReactNode;
  initialPreferences?: AppPreferences;
}) {
  const normalizedInitial = useMemo(
    () => normalizeAppPreferences(initialPreferences),
    [initialPreferences],
  );
  const [preferences, setPreferences] = useState<AppPreferences>(normalizedInitial);
  const [ready, setReady] = useState(false);
  const preferencesRef = useRef<AppPreferences>(normalizedInitial);

  const applyPreferences = useCallback((next: AppPreferences, persist = true) => {
    preferencesRef.current = next;
    setPreferences(next);

    if (typeof document !== "undefined") {
      const root = document.documentElement;
      root.dataset.brandTheme = next.brandTheme;
      root.style.colorScheme = BRAND_THEME_META[next.brandTheme].mode;
      root.lang = next.language;
      writePreferenceCookie(BRAND_THEME_COOKIE, next.brandTheme);
      writePreferenceCookie(LOCALE_COOKIE, next.language);
    }

    if (persist && typeof window !== "undefined") {
      try {
        window.localStorage.setItem(APP_PREFERENCES_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // Continue with the current document session when storage is unavailable.
      }
    }
  }, []);

  useEffect(() => {
    const stored = readStoredPreferences();
    if (stored) applyPreferences(stored);
    else applyPreferences(normalizedInitial);

    let active = true;
    void apiFetch<{
      preferences?: unknown;
      source?: "user" | "local" | "anonymous";
    }>("/api/preferences").then((result) => {
      if (!active || !result.ok || !result.data.preferences) return;
      const source = result.data.source;
      const serverPreferences = normalizeAppPreferences(
        result.data.preferences,
        stored ?? normalizedInitial,
      );
      const cookieLocale = readLocaleCookie();
      const persistedPreferences = cookieLocale
        ? { ...serverPreferences, language: cookieLocale }
        : serverPreferences;

      // Authenticated and LOCAL_SOLO_MODE preferences are authoritative across devices.
      // Anonymous visits retain their localStorage choice rather than resetting to defaults.
      if (source === "user" || source === "local" || !stored) {
        const shouldReloadForLanguage =
          persistedPreferences.language !== document.documentElement.lang &&
          (source === "user" || source === "local");
        applyPreferences(persistedPreferences);
        if (shouldReloadForLanguage) window.location.reload();
      }
    }).catch(() => {
      // Theme selection is intentionally usable offline.
    }).finally(() => {
      if (active) setReady(true);
    });

    return () => {
      active = false;
    };
  }, [applyPreferences, normalizedInitial]);

  const updatePreferences = useCallback(
    async (patch: AppPreferencePatch) => {
      const next = normalizeAppPreferences(
        { ...preferencesRef.current, ...patch },
        preferencesRef.current,
      );
      applyPreferences(next);
      await apiFetch<{ preferences?: unknown }>("/api/preferences", {
        method: "PATCH",
        body: JSON.stringify(patch),
      });
    },
    [applyPreferences],
  );

  const contextValue = useMemo(
    () => ({ preferences, ready, updatePreferences }),
    [preferences, ready, updatePreferences],
  );

  return <ThemeContext.Provider value={contextValue}>{children}</ThemeContext.Provider>;
}

export function useThemePreferences(): ThemeContextValue {
  return useContext(ThemeContext);
}
