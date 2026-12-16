import type { Look } from "@alice/core/look";

export const STUDIO_DEFAULT_PRESET_KEY = "alice.studio.defaultPreset.v1";

export type DefaultPresetLook = Pick<
  Look,
  | "zoom"
  | "randCropPx"
  | "mirror"
  | "blurSourceSubs"
  | "blurSourceSubsStyle"
  | "blurBandY"
  | "blurBandHeight"
  | "bgm"
  | "fontId"
  | "customFontAssetPath"
  | "customFontFamily"
  | "captionStyle"
  | "textAnimation"
  | "voiceMoodPreset"
  | "ttsRate"
  | "ttsPitch"
  | "speechRate"
  | "endingStyle"
  | "ratio"
>;

export type StudioDefaultPreset = {
  version: 1;
  look: DefaultPresetLook;
  voiceId: string;
};

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function browserStorage(): StorageLike | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

const PRESET_LOOK_FIELDS = [
  "zoom",
  "randCropPx",
  "mirror",
  "blurSourceSubs",
  "blurSourceSubsStyle",
  "blurBandY",
  "blurBandHeight",
  "bgm",
  "fontId",
  "customFontAssetPath",
  "customFontFamily",
  "captionStyle",
  "textAnimation",
  "voiceMoodPreset",
  "ttsRate",
  "ttsPitch",
  "speechRate",
  "endingStyle",
  "ratio",
] as const satisfies readonly (keyof DefaultPresetLook)[];

export function createStudioDefaultPreset(look: Look, voiceId: string): StudioDefaultPreset {
  const savedLook = {} as DefaultPresetLook;
  for (const field of PRESET_LOOK_FIELDS) {
    (savedLook as Record<string, unknown>)[field] = look[field];
  }
  return { version: 1, look: savedLook, voiceId: voiceId || "my-nilar" };
}

export function saveStudioDefaultPreset(
  look: Look,
  voiceId: string,
  storage: StorageLike | null = browserStorage(),
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(STUDIO_DEFAULT_PRESET_KEY, JSON.stringify(createStudioDefaultPreset(look, voiceId)));
    return true;
  } catch {
    return false;
  }
}

export function loadStudioDefaultPreset(storage: StorageLike | null = browserStorage()): StudioDefaultPreset | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(STUDIO_DEFAULT_PRESET_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StudioDefaultPreset>;
    if (parsed.version !== 1 || !parsed.look || typeof parsed.look !== "object") return null;
    const look = parsed.look as Record<string, unknown>;
    if (
      typeof look.zoom !== "number" || !Number.isFinite(look.zoom) ||
      typeof look.randCropPx !== "number" || !Number.isFinite(look.randCropPx) ||
      typeof look.mirror !== "boolean" || typeof look.blurSourceSubs !== "boolean" ||
      typeof look.blurBandY !== "number" || typeof look.blurBandHeight !== "number" ||
      typeof look.ratio !== "string" || typeof look.fontId !== "string" ||
      !look.bgm || typeof look.bgm !== "object" ||
      !look.captionStyle || typeof look.captionStyle !== "object"
    ) return null;
    return {
      version: 1,
      look: parsed.look as DefaultPresetLook,
      voiceId: typeof parsed.voiceId === "string" ? parsed.voiceId : "my-nilar",
    };
  } catch {
    return null;
  }
}

export function applyStudioDefaultPreset(look: Look, preset: StudioDefaultPreset): Look {
  return {
    ...look,
    ...preset.look,
    bgm: { ...look.bgm, ...preset.look.bgm },
    captionStyle: { ...look.captionStyle, ...preset.look.captionStyle },
  };
}

export function resetStudioDefaultPreset(storage: StorageLike | null = browserStorage()): boolean {
  if (!storage) return false;
  try {
    storage.removeItem(STUDIO_DEFAULT_PRESET_KEY);
    return true;
  } catch {
    return false;
  }
}
