import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  extractAudio16kMonoWithFfmpegWasm,
  resetFfmpegWasmProbeCacheForTests,
  resolveFfmpegCoreAssetCandidates,
  resolveFfmpegCoreFileUrl,
} from "../lib/render/ffmpeg-wasm";

describe("ffmpeg.wasm CDN core fallback", () => {
  it("resolves the same UMD JS/WASM pair copied into public/vendor/ffmpeg", () => {
    const candidates = resolveFfmpegCoreAssetCandidates();
    const copyScript = readFileSync(new URL("../scripts/copy-ffmpeg-assets.mjs", import.meta.url), "utf8");

    expect(candidates[0]).toEqual({
      js: "/vendor/ffmpeg/ffmpeg-core.js",
      wasm: "/vendor/ffmpeg/ffmpeg-core.wasm",
    });
    expect(candidates[1]).toEqual({
      js: "https://unpkg.com/@ffmpeg/core@0.12.10/dist/umd/ffmpeg-core.js",
      wasm: "https://unpkg.com/@ffmpeg/core@0.12.10/dist/umd/ffmpeg-core.wasm",
    });
    expect(resolveFfmpegCoreFileUrl("ffmpeg-core.wasm", candidates[0]!)).toBe(candidates[0]!.wasm);
    expect(resolveFfmpegCoreFileUrl("ffmpeg-core.js", candidates[1]!)).toBe(candidates[1]!.js);
    expect(resolveFfmpegCoreFileUrl("ffmpeg-core.worker.js", candidates[0]!)).toBe(
      "/vendor/ffmpeg/ffmpeg-core.worker.js",
    );
    expect(copyScript).toContain('["ffmpeg-core.js", "ffmpeg-core.wasm"]');
    expect(copyScript).toContain('"public", "vendor", "ffmpeg"');
    // @ffmpeg/core 0.12.10 UMD is single-threaded; it has no worker companion asset.
    expect(copyScript).not.toContain("ffmpeg-core.worker.js");
  });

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
