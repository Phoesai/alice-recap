/**
 * ALICE Recap — Burmese/English Idea → AI Artwork & Pixel Scene Prompt Helper.
 * Supports live Gemini translation (via BYOK or server key) with a rich
 * deterministic Burmese hip-hop dictionary fallback for offline / AI_MOCK=true runs.
 */

import { buildCoverPrompt, getMvMoodById } from "./mv-moods";
import { derivePixelSceneFromPrompt, type DerivedPixelSceneConfig } from "./mv-pixel-art";

const BURMESE_VISUAL_MAP: ReadonlyArray<readonly [RegExp, string]> = [
  [/ရန်ကုန်/g, "Yangon downtown streetscape with pagoda silhouette"],
  [/မန္တလေး/g, "Mandalay golden palace twilight moat"],
  [/မိုးရွာ|မိုးစက်|မိုး/g, "pouring midnight rain and glistening wet asphalt reflections"],
  [/ညသန်းခေါင်|သန်းခေါင်|ညဘက်|ည/g, "deep midnight atmosphere"],
  [/ဟူဒီ|hoodie/gi, "oversized streetwear hoodie"],
  [/လူငယ်|ကောင်လေး/g, "young Burmese hip-hop artist standing in moody rim light"],
  [/ကောင်မလေး|အမျိုးသမီး/g, "solo protagonist in cinematic street silhouette"],
  [/နီယွန်|neon/gi, "glowing crimson and cyan neon signage"],
  [/မီးရောင်|မီး/g, "warm streetlamp halo glow"],
  [/လမ်းကြား|လမ်း/g, "narrow rain-soaked urban alleyway"],
  [/ခေါင်မိုး/g, "high-rise rooftop overlooking the city skyline"],
  [/ရထား|ဘူတာ|ဥမင်/g, "underground metro station platform"],
  [/သစ်တော|တော/g, "misty midnight pine forest"],
  [/ပိုးစုန်းကြူး/g, "floating golden fireflies"],
  [/ကား/g, "vintage sedan headlights cutting through night mist"],
  [/မီးခိုး|မြူ/g, "cinematic volumetric fog and haze"],
  [/လရောင်/g, "cool silver moonlight"],
  [/နေဝင်|ဆည်းဆာ/g, "warm amber sunset twilight"],
  [/ကြယ်/g, "starlit night sky"],
  [/စတူဒီယို|မိုက်ခရိုဖုန်း/g, "vintage condenser mic in a dim recording booth"],
  [/အချစ်|အလွမ်း/g, "melancholic late-night lo-fi heartbreak mood"],
  [/ရွှေ/g, "burnished metallic gold highlights"],
  [/အနီ/g, "deep crimson shadows"],
  [/အပြာ/g, "electric cobalt blue glow"],
  [/ခရမ်း/g, "ultraviolet synthwave purple tones"],
];

export interface TranslateIdeaInput {
  idea: string;
  moodId?: string;
  title?: string;
  artist?: string;
  target?: "cover" | "pixel";
}

export function translateIdeaToPromptOffline(input: TranslateIdeaInput): {
  prompt: string;
  pixelSuggestion?: DerivedPixelSceneConfig;
} {
  const mood = getMvMoodById(input.moodId ?? "yangon-boombap");
  const rawIdea = input.idea.trim();
  const translatedPhrases: string[] = [];

  for (const [pattern, englishPhrase] of BURMESE_VISUAL_MAP) {
    pattern.lastIndex = 0;
    if (pattern.test(rawIdea)) {
      translatedPhrases.push(englishPhrase);
    }
  }

  // Keep any ASCII / English words entered by the user cleanly
  const asciiTerms = rawIdea
    .replace(/[^\x20-\x7E]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  const subjectDesc =
    translatedPhrases.length > 0
      ? translatedPhrases.join(", ")
      : asciiTerms || `${mood.nameEn} cinematic street scene`;

  const combinedDesc =
    asciiTerms && translatedPhrases.length > 0 && !subjectDesc.toLowerCase().includes(asciiTerms.toLowerCase())
      ? `${subjectDesc}, ${asciiTerms}`
      : subjectDesc;

  if (input.target === "pixel") {
    const pixelPrompt = [
      `16-bit retro hip-hop pixel art scene: ${combinedDesc}.`,
      `Mood: ${mood.nameEn} (${mood.palette.bgPrimary}, ${mood.palette.accent}).`,
      "Crisp pixel grid, limited color palette, CRT scanline aesthetic, zero text or watermarks.",
    ].join(" ");
    return {
      prompt: pixelPrompt,
      pixelSuggestion: derivePixelSceneFromPrompt(`${rawIdea} ${combinedDesc}`),
    };
  }

  const baseMoodPrompt = buildCoverPrompt(mood, {
    title: input.title ?? "",
    artist: input.artist ?? "",
  });
  const coverPrompt = [
    `Square 1:1 album cover art depicting ${combinedDesc}.`,
    `Style & palette: ${mood.nameEn} aesthetic (${mood.palette.bgPrimary} shadows with ${mood.palette.accent} accent rim lighting).`,
    "Editorial photography feel, ultra-sharp foreground subject, subtle film grain, NO text, NO logos, NO watermarks.",
    input.title?.trim() ? `Inspired by track "${input.title.trim()}".` : "",
  ]
    .filter(Boolean)
    .join(" ");

  return {
    prompt: rawIdea ? coverPrompt : baseMoodPrompt,
  };
}
