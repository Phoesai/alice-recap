import { describe, expect, it } from "vitest";
import {
  assertValidTransition,
  buildFallbackRecapPlan,
  canTransition,
  formatSrtTimestamp,
  segmentsToSrt,
  validateRecapPlan,
} from "@alice/core/pipeline";

describe("@alice/core/pipeline", () => {
  it("enforces state-machine transitions (plan §9.1 / I5)", () => {
    expect(canTransition("QUEUED", "RUNNING")).toBe(true);
    expect(canTransition("RUNNING", "DONE")).toBe(true);
    expect(canTransition("RUNNING", "FAILED")).toBe(true);
    expect(canTransition("FAILED", "QUEUED")).toBe(true);
    expect(canTransition("DONE", "EXPIRED")).toBe(true);

    expect(canTransition("EXPIRED", "RUNNING")).toBe(false);
    expect(canTransition("DONE", "RUNNING")).toBe(false);
    expect(() => assertValidTransition("DONE", "FAILED")).toThrow(/Invalid job transition/i);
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
});
