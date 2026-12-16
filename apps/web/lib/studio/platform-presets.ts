import type { Look } from "@alice/core/look";

export const QUICK_PLATFORM_PRESETS = [
  { id: "youtube", label: "YouTube 16:9", description: "Full MP4 · landscape safe-zone" },
  { id: "tiktok", label: "TikTok 9:16 1-Min Series", description: "60-second vertical parts · safe-zone" },
  { id: "facebook-reels", label: "Facebook Reels", description: "Full MP4 · vertical safe-zone" },
] as const;

export type QuickPlatformPresetId = (typeof QUICK_PLATFORM_PRESETS)[number]["id"];

export type QuickPlatformPresetState = {
  look: Look;
  safeZoneOverlay: boolean;
};

export function applyQuickPlatformPreset(
  current: Look,
  id: QuickPlatformPresetId,
): QuickPlatformPresetState {
  const base = { ...current, exportMode: "full_mp4" as const };
  switch (id) {
    case "youtube":
      return { look: { ...base, ratio: "16:9", splitMode: "none", chunkSeconds: 0 }, safeZoneOverlay: true };
    case "tiktok":
      return { look: { ...base, ratio: "9:16", splitMode: "60s", chunkSeconds: 60 }, safeZoneOverlay: true };
    case "facebook-reels":
      return { look: { ...base, ratio: "9:16", splitMode: "none", chunkSeconds: 0 }, safeZoneOverlay: true };
  }
}

export function matchQuickPlatformPreset(
  look: Pick<Look, "ratio" | "exportMode" | "splitMode" | "chunkSeconds">,
  safeZoneOverlay: boolean,
): QuickPlatformPresetId | null {
  if (!safeZoneOverlay || look.exportMode !== "full_mp4") return null;
  if (look.ratio === "16:9" && look.splitMode === "none") return "youtube";
  if (look.ratio === "9:16" && look.splitMode === "60s" && look.chunkSeconds === 60) return "tiktok";
  if (look.ratio === "9:16" && look.splitMode === "none") return "facebook-reels";
  return null;
}
