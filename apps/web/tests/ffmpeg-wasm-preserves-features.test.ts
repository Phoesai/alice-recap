import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_LOOK } from "@alice/core/look";
import type { BrowserRenderInput } from "../lib/render/types";
import { renderWithFfmpegWasmCore, resetFfmpegWasmProbeCacheForTests } from "../lib/render/ffmpeg-wasm";

describe("ffmpeg.wasm feature preservation", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    resetFfmpegWasmProbeCacheForTests();
  });

  it("fails descriptively instead of retrying without source audio or captions", async () => {
    const exec = vi.fn(async (_args: string[], _files: Record<string, Uint8Array>) => {
      throw new Error("Filter not found: subtitles");
    });
    vi.stubGlobal("window", { __ALICE_FFMPEG_WASM__: { exec } });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      return new Response(url.includes("captions") ? "subtitle track" : new Uint8Array([1, 2, 3]), { status: 200 });
    }));

    const input: BrowserRenderInput = {
      videoUrl: "/source.mp4",
      audioUrl: "/narration.wav",
      assUrl: "/captions.ass",
      mode: "AI",
      lang: "en",
      segments: [],
      look: DEFAULT_LOOK,
      width: 1280,
      height: 720,
      durationSeconds: 5,
      sourceVideoSeconds: 5,
    };

    await expect(renderWithFfmpegWasmCore(input)).rejects.toThrow(/preserving requested captions and source audio; Server FFmpeg fallback is required/);
    expect(exec).toHaveBeenCalledTimes(1);
    const args = exec.mock.calls[0]?.[0] ?? [];
    expect(args).toContain("-map");
    expect(args).not.toContain("-an");
    expect(args.some((arg) => arg.includes("captions.ass"))).toBe(true);
  });
});
