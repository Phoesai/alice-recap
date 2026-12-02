import { describe, expect, it } from "vitest";
import {
  MAX_VOICEOVER_CHARACTERS,
  VOICEOVER_VOICES,
  cleanBurmeseScript,
  countVoiceoverCharacters,
  resolveVoiceoverEngineVoice,
  splitVoiceoverScript,
} from "../src/voiceover";

describe("standalone voiceover text helpers", () => {
  it("normalizes Burmese punctuation and spacing while preserving paragraphs", () => {
    expect(cleanBurmeseScript("  မင်္ဂလာပါ  ၊၊   ဒီနေ့   ဇာတ်လမ်းပါ ။။\n\n  နောက်တစ်ပိုဒ်  "))
      .toBe("မင်္ဂလာပါ၊ ဒီနေ့ ဇာတ်လမ်းပါ။\n\nနောက်တစ်ပိုဒ်");
  });

  it("splits sentence-aware chunks without exceeding the requested limit", () => {
    const text = `ပထမဝါကျ။ ဒုတိယဝါကျ။ ${"ဇာတ်လမ်း ".repeat(120)}`;
    const chunks = splitVoiceoverScript(text, 180);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((chunk) => countVoiceoverCharacters(chunk) <= 180)).toBe(true);
    expect(chunks.join(" ")).toContain("ပထမဝါကျ။");
    expect(chunks.join(" ")).toContain("ဒုတိယဝါကျ။");
  });

  it("exposes the ten requested Burmese names and resolves language-specific engines", () => {
    expect(VOICEOVER_VOICES.map((voice) => voice.name)).toEqual([
      "ရဲရင့်",
      "အောင်ကျော်",
      "မင်းသူ",
      "ဇော်လင်း",
      "ကောင်းထက်",
      "ဖြူဖြူ",
      "စုစု",
      "မေသူ",
      "နှင်းအိ",
      "သီရိ",
    ]);
    expect(VOICEOVER_VOICES).toHaveLength(10);
    expect(resolveVoiceoverEngineVoice("my-yay-yint", "my")).toBe("my-thiha");
    expect(resolveVoiceoverEngineVoice("my-yay-yint", "en")).toBe("en-guy");
    expect(MAX_VOICEOVER_CHARACTERS).toBe(50_000);
  });
});
