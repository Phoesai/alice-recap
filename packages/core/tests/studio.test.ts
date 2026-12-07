import { describe, expect, it } from "vitest";
import {
  getStudioAccessStatus,
  narrativePovPromptInstruction,
  STUDIO_MODE_METADATA,
  STUDIO_WORKFLOW_MODES,
} from "../src/studio";

describe("Studio plan gate", () => {
  it("requires a primary BYOK key and does not require credits in BYOK mode", () => {
    expect(getStudioAccessStatus({ mode: "byok", hasPrimaryByokKey: false, credits: 0 })).toMatchObject({ allowed: false, reason: "keys_required" });
    expect(getStudioAccessStatus({ mode: "byok", hasPrimaryByokKey: true, credits: 0 })).toMatchObject({ allowed: true, reason: "ready" });
  });
  it("requires at least the minimum credit balance in managed mode", () => {
    expect(getStudioAccessStatus({ mode: "credits", hasPrimaryByokKey: false, credits: 0 })).toMatchObject({ allowed: false, reason: "credits_required" });
    expect(getStudioAccessStatus({ mode: "credits", hasPrimaryByokKey: false, credits: 1 })).toMatchObject({ allowed: true, reason: "ready" });
    expect(getStudioAccessStatus({ mode: "credits", hasPrimaryByokKey: false, credits: 0, unlimited: true })).toMatchObject({ allowed: true });
  });
});

describe("Studio workflow modes and POV prompt instructions", () => {
  it("exposes exactly four visible workflow modes and excludes legacy MANUAL", () => {
    expect(STUDIO_WORKFLOW_MODES).toEqual(["SUBTITLE", "AI", "PRO", "DUBBING"]);
    expect(STUDIO_MODE_METADATA).toHaveLength(4);
    expect(STUDIO_WORKFLOW_MODES).not.toContain("MANUAL" as never);
  });
  it("creates POV-specific Burmese and English prompt instructions", () => {
    for (const lang of ["my", "en"]) {
      const first = narrativePovPromptInstruction("first_person", lang);
      const third = narrativePovPromptInstruction("third_person", lang);
      const multi = narrativePovPromptInstruction("multi_character", lang);
      expect(first).not.toBe(third);
      expect(multi).toMatch(/MALE|အမျိုးသား/);
      expect(third.length).toBeGreaterThan(20);
    }
  });
});
