import { afterEach, describe, expect, it, vi } from "vitest";
import {
  extractAudio16kMonoWithFfmpegWasm,
  resetFfmpegWasmProbeCacheForTests,
} from "../lib/render/ffmpeg-wasm";

describe("ffmpeg.wasm CDN core fallback", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    resetFfmpegWasmProbeCacheForTests();
  });

  it("loads the copied self-hosted JS before the matching local WASM asset", async () => {
    const localJs = "/vendor/ffmpeg/ffmpeg-core.js";
    const localWasm = "/vendor/ffmpeg/ffmpeg-core.wasm";
    const locateFile = vi.fn((file: string) => file);
    const core = {
      FS: {
        writeFile: vi.fn(),
        readFile: vi.fn(() => new Uint8Array([1, 2, 3])),
        unlink: vi.fn(),
      },
      exec: vi.fn(async () => 0),
    };
    const windowStub = {} as Window & { exports?: { createFFmpegCore?: (opts?: Record<string, unknown>) => Promise<unknown> } };
    const script = {
      src: "",
      async: false,
      crossOrigin: "",
      dataset: {} as DOMStringMap,
      onload: null as ((event: Event) => void) | null,
      onerror: null as ((event: Event | string) => void) | null,
    };
    const documentStub = {
      querySelector: vi.fn(() => null),
      createElement: vi.fn(() => script),
      head: {
        appendChild: vi.fn(() => {
          windowStub.exports = { createFFmpegCore: vi.fn(async (opts) => {
            const locate = opts?.locateFile as ((file: string) => string) | undefined;
            locateFile(locate?.("ffmpeg-core.wasm") ?? "");
            return core;
          }) };
          script.onload?.(new Event("load"));
          return script as unknown as Node;
        }),
      },
    };

    vi.stubGlobal("window", windowStub);
    vi.stubGlobal("document", documentStub as unknown as Document);
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.method).toBe("HEAD");
      expect([localJs, localWasm]).toContain(String(input));
      return new Response(null, { status: 200 });
    }));

    const file = Object.assign(new Blob([new Uint8Array([9, 8, 7])]), { name: "sample.mp4" }) as File;
    const result = await extractAudio16kMonoWithFfmpegWasm(file);

    expect(result).toBeInstanceOf(Blob);
    expect(script.src).toBe(localJs);
    expect(locateFile).toHaveBeenCalledWith(localWasm);
    expect(core.exec).toHaveBeenCalled();
  });

  it("falls back to the pinned CDN JS/WASM pair when the self-hosted script cannot load", async () => {
    const cdnJs = "https://unpkg.com/@ffmpeg/core@0.12.10/dist/umd/ffmpeg-core.js";
    const cdnWasm = "https://unpkg.com/@ffmpeg/core@0.12.10/dist/umd/ffmpeg-core.wasm";
    const locateFile = vi.fn((file: string) => file);
    const core = {
      FS: {
        writeFile: vi.fn(),
        readFile: vi.fn(() => new Uint8Array([1, 2, 3])),
        unlink: vi.fn(),
      },
      exec: vi.fn(async () => 0),
    };
    const windowStub: Window & { createFFmpegCore?: (opts?: Record<string, unknown>) => Promise<unknown> } =
      {} as Window & { createFFmpegCore?: (opts?: Record<string, unknown>) => Promise<unknown> };
    const script = {
      src: "",
      async: false,
      crossOrigin: "",
      dataset: {} as DOMStringMap,
      onload: null as ((event: Event) => void) | null,
      onerror: null as ((event: Event | string) => void) | null,
    };
    const documentStub = {
      querySelector: vi.fn(() => null),
      createElement: vi.fn(() => script),
      head: {
        appendChild: vi.fn((node: Node) => {
          if (script.src === "/vendor/ffmpeg/ffmpeg-core.js") {
            script.onerror?.(new Event("error"));
            return node;
          }
          windowStub.createFFmpegCore = vi.fn(async (opts) => {
            const locate = opts?.locateFile as ((file: string) => string) | undefined;
            locateFile(locate?.("ffmpeg-core.wasm") ?? "");
            return core;
          });
          script.onload?.(new Event("load"));
          return node;
        }),
      },
    };

    vi.stubGlobal("window", windowStub);
    vi.stubGlobal("document", documentStub as unknown as Document);

    const file = Object.assign(new Blob([new Uint8Array([9, 8, 7])]), { name: "sample.mp4" }) as File;
    const result = await extractAudio16kMonoWithFfmpegWasm(file);

    expect(result).toBeInstanceOf(Blob);
    expect(script.src).toBe(cdnJs);
    expect(script.crossOrigin).toBe("anonymous");
    expect(locateFile).toHaveBeenCalledWith(cdnWasm);
    expect(core.exec).toHaveBeenCalled();
  });
});
