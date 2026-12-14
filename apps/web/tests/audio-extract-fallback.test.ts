import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/render/ffmpeg-wasm", () => ({
  extractAudio16kMonoWithFfmpegWasm: vi.fn(() => new Promise<null>(() => {})),
}));

import {
  AUDIO_EXTRACTION_TIMEOUT_MS,
  AudioExtractionTimeoutError,
  extractAudioOnlyWavWithInfo,
} from "@/lib/audio-extract";
import { abortAndResetUploadPipeline, resolveAudioPayloadOrOriginal } from "@/lib/upload";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Stage 1 browser audio extraction fallback", () => {
  it("times out a hung extractor at 15 seconds and emits activity progress", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", {});
    const progress: Array<{ percent: number; message: string }> = [];
    const original = new File(["video"], "clip.mp4", { type: "video/mp4" });
    const warnings: string[] = [];
    const extraction = resolveAudioPayloadOrOriginal({
      original,
      extract: (signal) => extractAudioOnlyWavWithInfo(original, {
        signal,
        timeoutMs: AUDIO_EXTRACTION_TIMEOUT_MS,
        preferWasm: true,
        onProgress: (update) => progress.push(update),
      }).then((result) => result?.blob ?? null),
      onFallback: (warning) => warnings.push(warning),
    });

    const fallbackExpectation = expect(extraction).resolves.toEqual({ payload: original, sourceKind: "VIDEO" });
    await vi.advanceTimersByTimeAsync(AUDIO_EXTRACTION_TIMEOUT_MS);
    await fallbackExpectation;
    expect(progress.some((update) => update.message.includes("Extracting speech audio"))).toBe(true);
    expect(progress.some((update) => update.message.includes("15s"))).toBe(true);
    expect(warnings[0]).toContain("15-second limit");
  });

  it("falls back to the original file immediately when extraction errors", async () => {
    const original = new File(["original video"], "clip.mp4", { type: "video/mp4" });
    const warnings: string[] = [];
    const result = await resolveAudioPayloadOrOriginal({
      original,
      extract: async () => { throw new AudioExtractionTimeoutError(); },
      onFallback: (warning) => warnings.push(warning),
    });

    expect(result).toEqual({ payload: original, sourceKind: "VIDEO" });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("uploading the original video instead");
  });

  it("aborts extraction and resets local pipeline state before logging stop", async () => {
    const controller = new AbortController();
    const original = new File(["video"], "clip.mp4", { type: "video/mp4" });
    const state = { extracting: true, uploading: true, submitting: false, progress: 10 };
    const events: string[] = [];
    const extraction = resolveAudioPayloadOrOriginal({
      original,
      signal: controller.signal,
      extract: (signal) => new Promise<Blob>((_resolve, reject) => {
        signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
      }),
    });

    abortAndResetUploadPipeline({
      controller,
      reset: () => {
        state.extracting = false;
        state.uploading = false;
        state.submitting = false;
        state.progress = 0;
        events.push("reset");
      },
      onStopped: () => events.push("[stopped] Cancelled by user."),
    });

    await expect(extraction).rejects.toMatchObject({ name: "AbortError" });
    expect(controller.signal.aborted).toBe(true);
    expect(state).toEqual({ extracting: false, uploading: false, submitting: false, progress: 0 });
    expect(events).toEqual(["reset", "[stopped] Cancelled by user."]);
  });
});
