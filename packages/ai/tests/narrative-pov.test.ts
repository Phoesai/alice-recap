import { describe, expect, it } from "vitest";
import { buildRecapSystemInstruction } from "../src/recap/script";
import { buildDubbingSystemPrompt } from "../src/dubbing/script";
import { buildTranslationSystemPrompt } from "../src/translate/common";

describe("narrative POV prompt wiring", () => {
  it("adapts recap script instructions for Burmese and English POVs", () => {
    const base = { mode: "PRO" as const, durationSeconds: 600, hasVisualFrames: false };
    const myFirst = buildRecapSystemInstruction({ ...base, lang: "my", narrativePov: "first_person" });
    const enThird = buildRecapSystemInstruction({ ...base, lang: "en", narrativePov: "third_person" });
    const myMulti = buildRecapSystemInstruction({ ...base, lang: "my", narrativePov: "multi_character" });
    expect(myFirst).toContain("ပထမပုဂ္ဂိုလ်");
    expect(enThird).toContain("objective third-person");
    expect(myMulti).toContain("MALE/FEMALE");
    expect(myMulti).toContain("natural spoken-storytelling cadence");
    expect(myMulti).toContain("avoid robotic AI clichés");
  });

  it("wires POV into recap translation and dialogue/dubbing prompts", () => {
    expect(buildTranslationSystemPrompt("en", "recap", undefined, undefined, "first_person")).toContain("first-person voice");
    expect(buildDubbingSystemPrompt("my", undefined, "multi_character")).toContain("MALE/FEMALE");
    expect(buildDubbingSystemPrompt("en", undefined, "third_person")).toContain("third-person storyteller");
  });
});
