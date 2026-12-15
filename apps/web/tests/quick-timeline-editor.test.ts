import { describe, expect, it } from "vitest";
import {
  parseQuickTimelineSrt,
  serializeQuickTimelineSrt,
  shiftQuickTimelineCues,
  updateQuickTimelineCueTime,
} from "../lib/editor/quick-timeline";

describe("Quick Timeline Editor SRT utilities", () => {
  const sampleSrt = [
    "1",
    "00:00:01,000 --> 00:00:02,500",
    "မင်္ဂလာပါ",
    "",
    "2",
    "00:00:03,000 --> 00:00:04,000",
    "ဇာတ်လမ်းစတင်သည်",
    "",
  ].join("\n");

  it("parses cues, applies global and per-cue timing shifts, and serializes edited Burmese text", () => {
    const parsed = parseQuickTimelineSrt(sampleSrt);
    expect(parsed).toEqual([
      { startMs: 1_000, endMs: 2_500, text: "မင်္ဂလာပါ" },
      { startMs: 3_000, endMs: 4_000, text: "ဇာတ်လမ်းစတင်သည်" },
    ]);

    const globallyShifted = shiftQuickTimelineCues(parsed, -500);
    expect(globallyShifted.map(({ startMs, endMs }) => [startMs, endMs])).toEqual([
      [500, 2_000],
      [2_500, 3_500],
    ]);

    const cueAdjusted = updateQuickTimelineCueTime(globallyShifted, 1, "startMs", 2_700);
    const edited = cueAdjusted.map((cue, index) => index === 0
      ? { ...cue, text: "မင်္ဂလာပါ။" }
      : cue);
    expect(edited[1]).toMatchObject({ startMs: 2_700, endMs: 3_500 });

    const serialized = serializeQuickTimelineSrt(edited);
    expect(serialized).toContain("00:00:00,500 --> 00:00:02,000\nမင်္ဂလာပါ။");
    expect(serialized).toContain("00:00:02,700 --> 00:00:03,500\nဇာတ်လမ်းစတင်သည်");
    expect(parseQuickTimelineSrt(serialized)).toEqual(edited);
  });
});
