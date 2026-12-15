import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_LOOK } from "@alice/core/look";
import type { BrowserRenderInput } from "../lib/render/types";
import { renderWithFfmpegWasmCore, resetFfmpegWasmProbeCacheForTests } from "../lib/render/ffmpeg-wasm";
import { runRenderLadder } from "../lib/render/ladder";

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
      hasSourceAudio: true,
    };

    await expect(renderWithFfmpegWasmCore(input)).rejects.toThrow(/preserving requested captions and source audio; Server FFmpeg fallback is required/);
    expect(exec).toHaveBeenCalledTimes(1);
    const args = exec.mock.calls[0]?.[0] ?? [];
    expect(args).toContain("-map");
    expect(args).not.toContain("-an");
    expect(args.some((arg) => arg.includes("captions.ass"))).toBe(true);
  });

  it("probes a silent source and renders a video-only FFmpeg graph", async () => {
    const exec = vi.fn(async (args: string[]) => {
      if (args.includes("audio-probe.wav")) {
        throw new Error("Stream map '0:a:0' matches no streams.");
      }
      return { output: new Uint8Array([1, 2, 3]) };
    });
    vi.stubGlobal("window", { __ALICE_FFMPEG_WASM__: { exec } });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 })));

    const result = await renderWithFfmpegWasmCore({
      videoUrl: "/silent.mp4",
      audioUrl: null,
      mode: "AI",
      lang: "en",
      segments: [],
      look: DEFAULT_LOOK,
      width: 1280,
      height: 720,
      durationSeconds: 5,
      sourceVideoSeconds: 5,
    });

    expect(result.engine).toBe("browser-wasm");
    expect(exec).toHaveBeenCalledTimes(2);
    expect(exec.mock.calls[0]?.[0]).toContain("audio-probe.wav");
    const renderArgs = exec.mock.calls[1]?.[0] ?? [];
    expect(renderArgs).toContain("-an");
    expect(renderArgs.join(" ")).not.toContain("[0:a]");
  });

  it("mounts the bundled Myanmar font for generated Burmese captions", async () => {
    const exec = vi.fn(async (_args: string[], _files: Record<string, Uint8Array>) => ({
      output: new Uint8Array([1, 2, 3]),
    }));
    const fontBytes = new Uint8Array([84, 84, 70, 70]);
    vi.stubGlobal("window", { __ALICE_FFMPEG_WASM__: { exec } });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("PT16_Burmese-Bold.ttf")) {
        return new Response(fontBytes, { status: 200 });
      }
      return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
    }));

    await renderWithFfmpegWasmCore({
      videoUrl: "/source.mp4",
      audioUrl: null,
      mode: "AI",
      lang: "my",
      segments: [{ start: 0, end: 1, text: "Hello", translated: "မင်္ဂလာပါ" }],
      look: DEFAULT_LOOK,
      width: 1280,
      height: 720,
      durationSeconds: 5,
      sourceVideoSeconds: 5,
      hasSourceAudio: false,
    });

    const [renderArgs, renderFiles] = exec.mock.calls[0] ?? [[], {}];
    expect(renderFiles["PT16_Burmese-Bold.ttf"]).toEqual(fontBytes);
    expect(renderArgs.join(" ")).toContain("fontsdir=.");
    expect(new TextDecoder().decode(renderFiles["captions.ass"])).toContain("Style: Default,PT16_Burmese,");
  });

  it("routes a missing ASS track to server rendering when no fallback segments exist", async () => {
    const exec = vi.fn(async () => ({ output: new Uint8Array([1]) }));
    vi.stubGlobal("window", { __ALICE_FFMPEG_WASM__: { exec } });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("captions")) return new Response("missing", { status: 404 });
      return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
    }));
    const triggerServerFallback = vi.fn(async () => ({ ok: true }));

    const outcome = await runRenderLadder({
      jobId: "wasm-missing-ass",
      csrfToken: "csrf",
      preferredEngine: "wasm",
      transport: {
        fetchSourceBundle: async () => ({
          videoUrl: "/source.mp4",
          audioUrl: null,
          assUrl: "/captions.ass",
          mode: "AI",
          sourceKind: "VIDEO",
          hasSourceAudio: true,
          lang: "en",
          look: DEFAULT_LOOK,
          dimensions: { width: 1280, height: 720 },
          durationSeconds: 5,
          sourceSeconds: 5,
          script: { segments: [] },
        }),
        uploadBrowserOutput: vi.fn(async () => ({ bytes: 0, sha256: "" })),
        completeBrowserRender: vi.fn(async () => ({ ok: true })),
        triggerServerFallback,
      },
    });

    expect(outcome.path).toBe("server");
    expect(outcome.status).toBe("QUEUED_SERVER_RENDER");
    expect(outcome.attempts.find((attempt) => attempt.path === "browser-wasm")?.ok).toBe(false);
    expect(triggerServerFallback).toHaveBeenCalledWith(
      "wasm-missing-ass",
      expect.stringContaining("Requested subtitles are unavailable"),
      "browser-wasm",
      "csrf",
      undefined,
    );
    expect(exec).not.toHaveBeenCalled();
  });

  it("renders a local browser video directly for an AUDIO source instead of requiring ffmpeg.wasm", async () => {
    const localFile = Object.assign(new Blob([new Uint8Array([1, 2, 3])], { type: "application/octet-stream" }), { name: "local-source.mp4" }) as File;
    const tryBrowserHw = vi.fn(async (input: BrowserRenderInput) => ({
      blob: new Blob([new Uint8Array([1, 2, 3])], { type: "video/mp4" }),
      thumbBase64: "",
      durationSeconds: 5,
      engine: "browser-hw" as const,
    }));
    const outcome = await runRenderLadder({
      jobId: "audio-source-local-video",
      csrfToken: "csrf",
      localFile,
      preferredEngine: "auto",
      mode: "AI",
      transport: {
        fetchSourceBundle: async () => ({
          videoUrl: null,
          audioUrl: "/narration.wav",
          mode: "AI",
          sourceKind: "AUDIO",
          lang: "my",
          look: DEFAULT_LOOK,
          dimensions: { width: 720, height: 1280 },
          durationSeconds: 5,
          sourceSeconds: 5,
          script: { segments: [{ start: 0, end: 5, text: "hello", translated: "မင်္ဂလာပါ" }] },
        }),
        tryBrowserHw,
        uploadBrowserOutput: vi.fn(async () => ({ bytes: 3, sha256: "hash" })),
        completeBrowserRender: vi.fn(async () => ({ ok: true })),
        triggerServerFallback: vi.fn(async () => ({ ok: true })),
      },
    });

    expect(outcome.path).toBe("browser-hw");
    expect(tryBrowserHw).toHaveBeenCalledOnce();
    expect(tryBrowserHw.mock.calls[0]?.[0].videoUrl).toMatch(/^blob:/);
  });

  it("rejects oversized content-length before reading video bytes", async () => {
    const exec = vi.fn(async () => ({ output: new Uint8Array([1]) }));
    const arrayBuffer = vi.fn(async () => new ArrayBuffer(0));
    const fetchMock = vi.fn(async () => ({
      ok: true,
      headers: new Headers({ "content-length": String(129 * 1024 * 1024) }),
      arrayBuffer,
    }) as unknown as Response);
    vi.stubGlobal("window", { __ALICE_FFMPEG_WASM__: { exec } });
    vi.stubGlobal("fetch", fetchMock);
    const triggerServerFallback = vi.fn(async () => ({ ok: true }));

    const outcome = await runRenderLadder({
      jobId: "wasm-oversized-source",
      csrfToken: "csrf",
      preferredEngine: "wasm",
      transport: {
        fetchSourceBundle: async () => ({
          videoUrl: "/large.mp4",
          audioUrl: null,
          mode: "AI",
          sourceKind: "VIDEO",
          hasSourceAudio: true,
          lang: "en",
          look: DEFAULT_LOOK,
          dimensions: { width: 1280, height: 720 },
          durationSeconds: 5,
          sourceSeconds: 5,
          script: { segments: [] },
        }),
        uploadBrowserOutput: vi.fn(async () => ({ bytes: 0, sha256: "" })),
        completeBrowserRender: vi.fn(async () => ({ ok: true })),
        triggerServerFallback,
      },
    });

    expect(outcome.path).toBe("server");
    expect(outcome.status).toBe("QUEUED_SERVER_RENDER");
    expect(triggerServerFallback).toHaveBeenCalledWith(
      "wasm-oversized-source",
      expect.stringContaining("size or duration limits"),
      "browser-wasm",
      "csrf",
      undefined,
    );
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(arrayBuffer).not.toHaveBeenCalled();
    expect(exec).not.toHaveBeenCalled();
  });

  it("does not upload a local source or queue server rendering when FFmpeg fallback is disabled", async () => {
    const localFile = Object.assign(new Blob(["local"], { type: "video/mp4" }), { name: "source.mp4" }) as File;
    const uploadFallbackVideo = vi.fn(async () => ({ ok: true }));
    const triggerServerFallback = vi.fn(async () => ({ ok: true }));
    const outcome = runRenderLadder({
      jobId: "server-disabled-local-source",
      csrfToken: "csrf",
      localFile,
      preferredEngine: "webcodecs",
      transport: {
        fetchSourceBundle: async () => ({
          videoUrl: null, audioUrl: null, mode: "AI", sourceKind: "AUDIO", serverFfmpegEnabled: false,
          lang: "en", look: DEFAULT_LOOK, dimensions: { width: 720, height: 1280 },
          durationSeconds: 5, sourceSeconds: 5, script: { segments: [] },
        }),
        tryBrowserHw: async () => { throw new Error("WebCodecs: unsupported encoder configuration"); },
        uploadFallbackVideo,
        uploadBrowserOutput: vi.fn(async () => ({ bytes: 0, sha256: "" })),
        completeBrowserRender: vi.fn(async () => ({ ok: true })),
        triggerServerFallback,
      },
    });

    await expect(outcome).rejects.toThrow(/server FFmpeg fallback is disabled.*WebCodecs: unsupported encoder configuration/i);
    expect(uploadFallbackVideo).not.toHaveBeenCalled();
    expect(triggerServerFallback).not.toHaveBeenCalled();
  });

  it("never uploads a local source over 50 MB for server fallback", async () => {
    const localFile = Object.assign(new Blob(["small test body"], { type: "video/mp4" }), { name: "source.mp4" }) as File;
    Object.defineProperty(localFile, "size", { value: 50 * 1024 * 1024 + 1 });
    const uploadFallbackVideo = vi.fn(async () => ({ ok: true }));
    const triggerServerFallback = vi.fn(async () => ({ ok: true }));
    const outcome = runRenderLadder({
      jobId: "oversized-local-fallback-video",
      csrfToken: "csrf",
      localFile,
      preferredEngine: "webcodecs",
      transport: {
        fetchSourceBundle: async () => ({
          videoUrl: null, audioUrl: null, mode: "AI", sourceKind: "AUDIO", serverFfmpegEnabled: true,
          lang: "en", look: DEFAULT_LOOK, dimensions: { width: 720, height: 1280 },
          durationSeconds: 5, sourceSeconds: 5, script: { segments: [] },
        }),
        tryBrowserHw: async () => { throw new Error("WebCodecs codec missing"); },
        uploadFallbackVideo,
        uploadBrowserOutput: vi.fn(async () => ({ bytes: 0, sha256: "" })),
        completeBrowserRender: vi.fn(async () => ({ ok: true })),
        triggerServerFallback,
      },
    });

    await expect(outcome).rejects.toThrow(/local source is over 50 MB/i);
    expect(uploadFallbackVideo).not.toHaveBeenCalled();
    expect(triggerServerFallback).not.toHaveBeenCalled();
  });

});
