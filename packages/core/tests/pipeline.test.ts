import { describe, expect, it } from "vitest";
import { DEFAULT_CAST_VOICE_SLOTS } from "../src/look.js";
import {
  applyCharacterReplacements,
  appendApprovedRecapCommentary,
  assertValidTransition,
  buildFallbackRecapPlan,
  canTransition,
  computeTargetRecapDuration,
  estimateSpeechDurationSeconds,
  formatSrtTimestamp,
  isNoSpeechOrBgmText,
  resolvePartSpeedBadge,
  resolveDubbingTimingBadge,
  toggleDubbingCueGender,
  skipNoSpeechOrBgmSegments,
  withAutoRetry,
  getOrderedRecapClips,
  normalizeRecapPlan,
  remapSegmentsToRecapTimeline,
  segmentsToSrt,
  splitNarrationIntoCueChunks,
  validateRecapPlan,
} from "@alice/core/pipeline";

describe("@alice/core/pipeline", () => {
  it("appends nonempty personal commentary and optional movie credit to approved recap narration", () => {
    const plan = { keep: [{ start: 0, end: 10, narration: "ဇာတ်လမ်းပြီးဆုံးသွားတယ်။" }], order: [0], title: "Test", hook: "" };
    const segments = [{ start: 0, end: 10, text: "ဇာတ်လမ်းပြီးဆုံးသွားတယ်။", translated: "ဇာတ်လမ်းပြီးဆုံးသွားတယ်။" }];
    const result = appendApprovedRecapCommentary(plan, segments, "ကိုယ်ပိုင်သုံးသပ်ချက်။", "မူရင်းဇာတ်ကား credit။");
    expect(plan.keep[0]?.narration).toBe("ဇာတ်လမ်းပြီးဆုံးသွားတယ်။ ကိုယ်ပိုင်သုံးသပ်ချက်။ မူရင်းဇာတ်ကား credit။");
    expect(result).toEqual(segments);
    expect(appendApprovedRecapCommentary(plan, segments, "", "")).toEqual(segments);
  });

  it("creates a Burmese free post-kit fallback and tolerates absent or null legacy post kits", () => {
    const fallback = buildFallbackRecapPlan(120, "A Film", "standard", "question", "my");
    expect(fallback.endingStyle).toBe("question");
    expect(fallback.postKit?.youtubeTitles).toHaveLength(3);
    expect(fallback.postKit?.thumbnailTexts).toHaveLength(3);
    expect(normalizeRecapPlan({ ...fallback, postKit: null }, 120)?.postKit).toBeNull();
    expect(normalizeRecapPlan({ ...fallback, postKit: undefined }, 120)?.postKit).toBeUndefined();
  });
  it("resolves review speed badges and filters only known non-speech placeholders", () => {
    expect(resolvePartSpeedBadge(10, 8)).toEqual({ kind: "synced", rate: 1 });
    expect(resolvePartSpeedBadge(10, 11)).toEqual({ kind: "fast", rate: 1.1 });
    expect(resolvePartSpeedBadge(10, 15)).toEqual({ kind: "freeze", extraSeconds: 5 });
    expect(isNoSpeechOrBgmText("[background music]" )).toBe(true);
    expect(isNoSpeechOrBgmText("Hello there!" )).toBe(false);
    expect(skipNoSpeechOrBgmSegments([{ text: "Music" }, { text: "Hello" }], true)).toEqual([{ text: "Hello" }]);
    expect(skipNoSpeechOrBgmSegments([{ text: "Music" }, { text: "Hello" }], false)).toHaveLength(2);
  });

  it("toggles a dubbing line between primary cast genders and computes fit/slow timing badges", () => {
    const cue = { index: 0, start: 0, end: 2, speaker: "MALE" as const, originalText: "Hi", translatedText: "Hello there" };
    const switched = toggleDubbingCueGender(cue, DEFAULT_CAST_VOICE_SLOTS);
    expect(switched.speaker).toBe("FEMALE");
    expect(switched.castVoiceId).toBe("cast_02");
    expect(resolveDubbingTimingBadge(2, 2.1).kind).toBe("fits");
    expect(resolveDubbingTimingBadge(2, 2.6)).toEqual({ kind: "slow", ratio: 1.3, overflowSeconds: 0.6 });
  });

  it("retries transient failures with bounded exponential backoff", async () => {
    let attempts = 0;
    const waits: number[] = [];
    const result = await withAutoRetry(async () => {
      attempts += 1;
      if (attempts < 3) throw new Error("temporary network timeout");
      return "ok";
    }, { maxRetries: 2, baseDelayMs: 10, sleep: async (ms) => { waits.push(ms); } });
    expect(result).toBe("ok");
    expect(attempts).toBe(3);
    expect(waits).toEqual([10, 20]);
  });

  it("enforces state-machine transitions (plan §9.1 / I5)", () => {
    expect(canTransition("QUEUED", "RUNNING")).toBe(true);
    expect(canTransition("RUNNING", "AWAITING_REVIEW")).toBe(true);
    expect(canTransition("AWAITING_REVIEW", "RUNNING")).toBe(true);
    expect(canTransition("AWAITING_REVIEW", "CANCELLED")).toBe(true);
    expect(canTransition("RUNNING", "DONE")).toBe(true);
    expect(canTransition("RUNNING", "FAILED")).toBe(true);
    expect(canTransition("FAILED", "QUEUED")).toBe(true);
    expect(canTransition("DONE", "EXPIRED")).toBe(true);

    expect(canTransition("EXPIRED", "RUNNING")).toBe(false);
    expect(canTransition("DONE", "RUNNING")).toBe(false);
    expect(() => assertValidTransition("DONE", "FAILED")).toThrow(/Invalid job transition/i);
  });

  it("replaces character names and estimates speech duration for script review", () => {
    const replaced = applyCharacterReplacements(
      "John met Anna. John's sister Sarah waited for Johnny.",
      [
        { from: "John", to: "ကိုဂျွန်" },
        { from: "Anna", to: "မအန်နာ" },
      ],
    );
    expect(replaced).toContain("ကိုဂျွန် met မအန်နာ.");
    expect(replaced).toContain("ကိုဂျွန်'s sister");
    expect(replaced).toContain("Johnny"); // word boundary prevents partial ASCII corruption

    const myReplaced = applyCharacterReplacements("မောင်မောင်က စကားပြောတယ်။", [
      { from: "မောင်မောင်", to: "ကိုဇော်" },
    ]);
    expect(myReplaced).toBe("ကိုဇော်က စကားပြောတယ်။");

    const enSec = estimateSpeechDurationSeconds(
      "One two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen.",
      "en",
      1,
    );
    expect(enSec).toBeGreaterThanOrEqual(4);
    expect(enSec).toBeLessThanOrEqual(12);

    const fastSec = estimateSpeechDurationSeconds(
      "One two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen.",
      "en",
      1.5,
    );
    expect(fastSec).toBeLessThanOrEqual(enSec);
  });

  it("formats UTF-8 LF SRT obeying <= 2 lines and 35/42 char line caps (§10.6)", () => {
    expect(formatSrtTimestamp(0)).toBe("00:00:00,000");
    expect(formatSrtTimestamp(65.432)).toBe("00:01:05,432");

    const srtMy = segmentsToSrt(
      [
        {
          start: 1.5,
          end: 4.5,
          text: "English source line",
          translated:
            "ပြန်လည်ကြိုဆိုပါတယ် ဒီနေ့ဇာတ်လမ်းရဲ့ အဓိကအချက်တွေကို ကြည့်ကြရအောင်။",
        },
      ],
      "my",
    );

    expect(srtMy).not.toContain("\r\n");
    const lines = srtMy.trim().split("\n");
    expect(lines[0]).toBe("1");
    expect(lines[1]).toBe("00:00:01,500 --> 00:00:04,500");
    const textLines = lines.slice(2);
    expect(textLines.length).toBeLessThanOrEqual(2);
    for (const l of textLines) {
      expect([...l].length).toBeLessThanOrEqual(35);
    }

    const srtEn = segmentsToSrt(
      [
        {
          start: 0,
          end: 3,
          text: "This is a noticeably longer English subtitle sentence that must wrap cleanly across at most two lines.",
        },
      ],
      "en",
    );
    const enTextLines = srtEn.trim().split("\n").slice(2);
    expect(enTextLines.length).toBeLessThanOrEqual(2);
    for (const l of enTextLines) {
      expect([...l].length).toBeLessThanOrEqual(42);
    }
  });

  it("validates recap plans and produces compliant fallback intervals (§11.5)", () => {
    const fallback = buildFallbackRecapPlan(600, "Ten Minute Demo");
    expect(validateRecapPlan(fallback, 600)).toBe(true);
    const kept = fallback.keep.reduce((sum, r) => sum + (r.end - r.start), 0);
    expect(kept).toBeLessThanOrEqual(600 * 0.6);

    // Rejects > 60% duration or < 2s clip or duplicate order index
    expect(
      validateRecapPlan(
        {
          keep: [{ start: 0, end: 500 }],
          order: [0],
          title: "Too long",
          hook: "",
        },
        600,
      ),
    ).toBe(false);

    expect(
      validateRecapPlan(
        {
          keep: [{ start: 0, end: 1 }],
          order: [0],
          title: "Too short",
          hook: "",
        },
        60,
      ),
    ).toBe(false);
  });

  it("caps long-form fallback recaps to ~3-5 min and normalizes messy PRO plans", () => {
    const tenMinBudget = computeTargetRecapDuration(600);
    expect(tenMinBudget.targetSec).toBeGreaterThanOrEqual(180);
    expect(tenMinBudget.targetSec).toBeLessThanOrEqual(270);
    const hourBudget = computeTargetRecapDuration(3600);
    expect(hourBudget.targetSec).toBeGreaterThanOrEqual(220);
    expect(hourBudget.targetSec).toBeLessThanOrEqual(300);

    const hourFallback = buildFallbackRecapPlan(3600, "One Hour Movie");
    expect(validateRecapPlan(hourFallback, 3600)).toBe(true);
    const totalKept = hourFallback.keep.reduce((s, r) => s + (r.end - r.start), 0);
    expect(totalKept).toBeLessThanOrEqual(270);

    const normalized = normalizeRecapPlan(
      {
        title: "  Normalized Story  ",
        hook: "  Wait for the ending!  ",
        visualAnalyzed: true,
        keep: [
          { start: 30, end: 50, narration: "Second beat in Myanmar." },
          { start: 10, end: 11, narration: "Too tiny to keep" },
          { start: -5, end: 15, narration: "Opening scene setup." },
          { start: 45, end: 60, narration: "Climax merges cleanly." },
        ],
        order: [2, 0, 99],
      },
      120,
    );
    expect(normalized).not.toBeNull();
    if (!normalized) throw new Error("Expected normalized recap plan");
    expect(validateRecapPlan(normalized, 120)).toBe(true);
    expect(normalized.visualAnalyzed).toBe(true);
    expect(normalized.keep[0]?.start).toBe(0);
    expect(normalized.keep.every((r) => r.end - r.start >= 2)).toBe(true);
  });

  it("splits beat narration into cues and remaps segments onto cut recap timeline", () => {
    const chunks = splitNarrationIntoCueChunks(
      "ပထမဆုံး ဇာတ်ကောင်က မြို့ဟောင်းထဲကို ရောက်လာပါတယ်။ အဲဒီနောက်မှာတော့ ထူးဆန်းတဲ့ တံခါးတစ်ချပ်ကို တွေ့လိုက်ရပါတယ်။",
      "my",
    );
    expect(chunks.length).toBeGreaterThanOrEqual(2);

    const plan = {
      title: "Mystery Door",
      hook: "What was behind it?",
      visualAnalyzed: true,
      keep: [
        { start: 120, end: 140, targetSeconds: 18, narration: chunks[0]! },
        { start: 300, end: 325, targetSeconds: 22, narration: chunks.join(" ") },
      ],
      order: [0, 1],
    };

    const ordered = getOrderedRecapClips(plan, 600);
    expect(ordered).toHaveLength(2);

    const remapped = remapSegmentsToRecapTimeline(plan, [], "my");
    expect(remapped.length).toBeGreaterThanOrEqual(2);
    expect(remapped[0]?.start).toBe(0);
    const last = remapped[remapped.length - 1]!;
    expect(last.end).toBeCloseTo(40, 1);
    expect(remapped.every((s) => Boolean(s.translated?.trim()))).toBe(true);
  });
});
