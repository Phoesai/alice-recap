import { describe, expect, it } from "vitest";
import { DEFAULT_LOOK } from "@alice/core/look";
import {
  applyStudioDefaultPreset,
  loadStudioDefaultPreset,
  resetStudioDefaultPreset,
  saveStudioDefaultPreset,
  STUDIO_DEFAULT_PRESET_KEY,
} from "@/lib/studio/default-preset";
import { VOICE_MOOD_PRESETS } from "@/lib/studio/voice-moods";

class MemoryStorage {
  private readonly values = new Map<string, string>();
  getItem(key: string) { return this.values.get(key) ?? null; }
  setItem(key: string, value: string) { this.values.set(key, value); }
  removeItem(key: string) { this.values.delete(key); }
}

describe("Studio default preset persistence", () => {
  it("saves, loads, applies, and resets the user's selected default look", () => {
    const storage = new MemoryStorage();
    const look = {
      ...DEFAULT_LOOK,
      zoom: 1.05,
      randCropPx: 4,
      mirror: true,
      blurSourceSubs: true,
      blurSourceSubsStyle: "solid" as const,
      blurBandY: 76,
      blurBandHeight: 12,
      voiceMoodPreset: "suspense-male" as const,
      ttsRate: 0.96,
      ttsPitch: -4,
      endingStyle: "question" as const,
      ratio: "9:16" as const,
      fontId: "noto-sans-myanmar",
      captionStyle: { ...DEFAULT_LOOK.captionStyle, size: 116, color: "#FFE28A", boxBg: true },
      textAnimation: "word-stagger" as const,
      bgm: { ...DEFAULT_LOOK.bgm, preset: "horror-ambient" as const, volume: 0.3 },
    };

    expect(saveStudioDefaultPreset(look, "my-thiha", storage)).toBe(true);
    expect(storage.getItem(STUDIO_DEFAULT_PRESET_KEY)).toBeTruthy();
    const loaded = loadStudioDefaultPreset(storage);
    expect(loaded?.voiceId).toBe("my-thiha");
    expect(loaded?.look.blurSourceSubsStyle).toBe("solid");
    expect(loaded?.look.blurBandHeight).toBe(12);
    expect(loaded?.look.captionStyle).toMatchObject({ size: 116, color: "#FFE28A", boxBg: true });
    expect(loaded?.look.bgm).toMatchObject({ preset: "horror-ambient", volume: 0.3 });
    expect(applyStudioDefaultPreset(DEFAULT_LOOK, loaded!).zoom).toBe(1.05);
    expect(applyStudioDefaultPreset(DEFAULT_LOOK, loaded!).endingStyle).toBe("question");
    expect(resetStudioDefaultPreset(storage)).toBe(true);
    expect(loadStudioDefaultPreset(storage)).toBeNull();
  });

  it("maps all five Burmese voice moods to the intended Edge voice and rate/pitch values", () => {
    expect(VOICE_MOOD_PRESETS.map(({ id, voiceId, rateLabel, pitchLabel, ttsRate, ttsPitch }) => [id, voiceId, rateLabel, pitchLabel, ttsRate, ttsPitch])).toEqual([
      ["recap-male", "my-thiha", "0%", "0Hz", 1, 0],
      ["fast-recap-female", "my-nilar", "+12%", "+2Hz", 1.12, 2],
      ["suspense-male", "my-thiha", "-4%", "-4Hz", 0.96, -4],
      ["documentary-male", "my-thiha", "-2%", "-2Hz", 0.98, -2],
      ["drama-female", "my-nilar", "-3%", "+1Hz", 0.97, 1],
    ]);
  });
});
