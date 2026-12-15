import { describe, expect, it } from "vitest";
import {
  buildManualGeminiPrompt,
  canRerenderJob,
  estimateManualSelfCost,
  formatRetentionCountdown,
  normaliseKeyProvider,
  parseManualTranslatedSubmission,
} from "@alice/core/manual";

describe("@alice/core/manual", () => {
  it("normalises key providers and computes self-cost quotes", () => {
    expect(normaliseKeyProvider("groq")).toBe("GROQ");
    expect(normaliseKeyProvider("OpenRouter")).toBe("OPENROUTER");
    expect(normaliseKeyProvider("unknown")).toBeNull();

    const quote = estimateManualSelfCost(600, 1);
    expect(quote.sttMinutes).toBe(10);
    expect(quote.creditsIfManaged).toBe(10);
    expect(quote.selfCostUsd).toBeGreaterThan(0);
  });

  it("builds Gemini copy-paste prompt and parses both fenced JSON & explicit lines", () => {
    const existing = [
      { start: 0, end: 3, text: "Hello world" },
      { start: 3, end: 6, text: "Second sentence" },
    ];
    const pkg = buildManualGeminiPrompt({ segments: existing, targetLang: "my", style: "recap" });
    expect(pkg.prompt).toContain("<= 35 characters");
    expect(pkg.input.segments).toHaveLength(2);

    const parsedJson = parseManualTranslatedSubmission({
      rawJson: '```json\n{"segments":[{"i":0,"text":"မင်္ဂလာပါ"},{"i":1,"text":"ဒုတိယစာကြောင်း"}]}\n```',
      existingSegments: existing,
    });
    expect(parsedJson).toHaveLength(2);
    expect(parsedJson[0]?.start).toBe(0);
    expect(parsedJson[0]?.translated).toBe("မင်္ဂလာပါ");

    const parsedLines = parseManualTranslatedSubmission({
      lines: [{ start: 1, end: 4, text: "Line one" }],
    });
    expect(parsedLines[0]?.translated).toBe("Line one");

    expect(pkg.prompt).toContain("NEVER translate or transliterate people's names");
    expect(pkg.prompt).toContain("Burmese Humanizer");
    expect(pkg.prompt).toContain("စကားပြေ");
    expect(pkg.prompt).toContain("Keep segment count (2) and index");

    const parsedSrt = parseManualTranslatedSubmission({
      rawJson: [
        "219",
        "00:15:10,101 --> 00:15:13,641",
        "Alex အခန်းထဲကို ဝင်သွားတယ်။",
        "",
        "220",
        "00:15:14,000 --> 00:15:16,500",
        "Sarah က စောင့်နေတယ်။",
      ].join("\n"),
      existingSegments: existing,
    });
    expect(parsedSrt).toHaveLength(2);
    expect(parsedSrt[0]?.start).toBeCloseTo(910.101, 2);
    expect(parsedSrt[0]?.translated).toBe("Alex အခန်းထဲကို ဝင်သွားတယ်။");
    expect(parsedSrt[1]?.translated).toBe("Sarah က စောင့်နေတယ်။");
  });

  it("formats retention countdowns and checks re-render availability", () => {
    const now = new Date("2026-11-16T00:00:00Z");
    const in11h20m = new Date("2026-11-16T11:20:00Z");
    const c1 = formatRetentionCountdown(in11h20m, now);
    expect(c1.expired).toBe(false);
    expect(c1.formatted).toBe("11h 20m");

    const in2d = new Date("2026-11-18T05:00:00Z");
    expect(formatRetentionCountdown(in2d, now).formatted).toBe("2d 5h");

    const past = new Date("2026-11-15T23:00:00Z");
    expect(formatRetentionCountdown(past, now).expired).toBe(true);

    expect(
      canRerenderJob({
        status: "EXPIRED",
        mode: "AI",
        script: { segments: [{ start: 0, end: 1, text: "a" }] },
        sourcePath: "jobs/1/source.bin",
      }).ok,
    ).toBe(false);

    expect(
      canRerenderJob({
        status: "DONE",
        mode: "AI",
        script: { segments: [{ start: 0, end: 1, text: "a" }] },
        sourcePath: "jobs/1/source.bin",
      }).ok,
    ).toBe(true);
  });
});
