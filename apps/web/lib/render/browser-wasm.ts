import { ApiError } from "@alice/core/errors";
import { renderWithFfmpegWasmCore } from "./ffmpeg-wasm";
import type { BrowserRenderInput, BrowserRenderResult } from "./types";

export type { BrowserRenderInput, BrowserRenderResult } from "./types";

/**
 * Path 2: Single-threaded self-hosted ffmpeg.wasm fallback.
 *
 * Enabled by default under the v2 Cloud-First Blueprint (set
 * `NEXT_PUBLIC_ENABLE_EXPERIMENTAL_BROWSER_RENDER="false"` only to explicitly
 * disable client rendering). Prefers `window.__ALICE_FFMPEG_WASM__` or the same-origin
 * `/vendor/ffmpeg` assets, then falls back to the pinned @ffmpeg/core 0.12.10 CDN pair.
 * If WASM core is unavailable or runs out of memory, throws `RENDER_UNSUPPORTED_BROWSER`
 * or `RENDER_OOM` so the ladder immediately moves to Path 3 (Server FFmpeg fallback).
 */
export async function renderWithBrowserWasm(
  input: BrowserRenderInput,
): Promise<BrowserRenderResult> {
  if (process.env.NEXT_PUBLIC_ENABLE_EXPERIMENTAL_BROWSER_RENDER === "false") {
    throw new ApiError(
      "RENDER_UNSUPPORTED_BROWSER",
      "Browser WASM rendering is disabled — routing to server render",
    );
  }

  return renderWithFfmpegWasmCore(input);
}
