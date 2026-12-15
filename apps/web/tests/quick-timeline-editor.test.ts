import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_LOOK } from "@alice/core/look";
import { QuickTimelineEditor } from "../components/editor/QuickTimelineEditor";
import { renderQuickTimelineWithFfmpegWasm } from "../lib/render/ffmpeg-wasm";

afterEach(() => vi.unstubAllGlobals());
import {
  findActiveQuickTimelineCue,
  getQuickTimelineOutputDimensions,
  parseQuickTimelineSrt,
  serializeQuickTimelineSrt,
  shiftQuickTimelineCues,
  updateQuickTimelineCueTime,
} from "../lib/editor/quick-timeline";

describe("Quick Timeline Editor SRT utilities", () => {
  it("honors an already-aborted MP4 export signal before initializing ffmpeg.wasm", async () => {
    vi.stubGlobal("window", {});
    const controller = new AbortController();
    controller.abort();
    await expect(renderQuickTimelineWithFfmpegWasm({
      video: new Blob([new Uint8Array([1])], { type: "video/mp4" }),
      look: DEFAULT_LOOK,
      cues: [],
      lang: "my",
      width: 720,
      height: 1280,
      durationSeconds: 1,
      sourceAudioGain: 0,
      narrationGain: 1,
      bgmGain: 0.25,
      signal: controller.signal,
    })).rejects.toMatchObject({ name: "AbortError" });
  });

  it("renders live style controls, aspect ratios, hook overlays, and the export log surface", () => {
    const html = renderToStaticMarkup(React.createElement(QuickTimelineEditor, { locale: "en" }));
    expect(html).toContain("Subtitle &amp; Video Style");
    expect(html).toContain('aria-label="Subtitle Font Size"');
    expect(html).toContain('aria-label="Vertical Position"');
    expect(html).toContain('aria-label="Subtitle Text Color"');
    expect(html).toContain('aria-label="Aspect Ratio"');
    expect(html).toContain('aria-label="Caption Motion Style"');
    expect(html).toContain('aria-label="Hook Line 1 text"');
    expect(html).toContain('aria-label="Hook Line 2 text"');
    expect(html).toContain('aria-label="Live Export Log"');
  });

  it("selects the active cue and computes requested output aspect ratios", () => {
    const cues = [{ startMs: 1_000, endMs: 2_000, text: "မင်္ဂလာပါ" }];
    expect(findActiveQuickTimelineCue(cues, 1.25)).toEqual(cues[0]);
    expect(findActiveQuickTimelineCue(cues, 2)).toBeNull();
    expect(getQuickTimelineOutputDimensions({ width: 1921, height: 1081 }, "original")).toEqual({ width: 1920, height: 1080 });
    expect(getQuickTimelineOutputDimensions({ width: 1920, height: 1080 }, "9:16")).toEqual({ width: 720, height: 1280 });
    expect(getQuickTimelineOutputDimensions({ width: 720, height: 1280 }, "16:9")).toEqual({ width: 1280, height: 720 });
  });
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
