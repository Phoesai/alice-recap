import { BRAND_THEME_META, type BrandTheme } from "@alice/core/theme";

export const HERO_VIDEO_FALLBACK_SRC = "/demo/alice-welcome.mp4";
export const HERO_STATIC_ART_SRC = "/demo/alice-mascot-static.svg";
export const HERO_AUDIO_SYNC_SECONDS = 4.25;

export function heroVideoSourceForTheme(theme: BrandTheme): string {
  return BRAND_THEME_META[theme].mode === "light"
    ? "/demo/alice-welcome-day.mp4"
    : "/demo/alice-welcome-night.mp4";
}

/** Return the generic video after a themed source fails, then null to use static art. */
export function nextHeroVideoFallback(currentSrc: string): string | null {
  return currentSrc === HERO_VIDEO_FALLBACK_SRC ? null : HERO_VIDEO_FALLBACK_SRC;
}
