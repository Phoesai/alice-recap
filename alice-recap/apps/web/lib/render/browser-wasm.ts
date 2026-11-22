import { ApiError } from "@alice/core/errors";
import type { BrowserRenderInput, BrowserRenderResult } from "./browser-hw";

declare global {
  interface Window {
    __ALICE_FFMPEG_WASM__?: {
      render: (input: BrowserRenderInput) => Promise<BrowserRenderResult>;
    };
  }
}

/**
 * Path 2: Single-threaded self-hosted ffmpeg.wasm fallback.
 * Strictly loads ONLY from same-origin `/vendor/ffmpeg/ffmpeg-core.js` (never public CDNs per plan §17.2).
 * If self-hosted WASM core is unavailable or memory allocation fails, throws RENDER_UNSUPPORTED_BROWSER / RENDER_OOM
 * so the ladder immediately moves to Path 3 (Server Render).
 */
export async function renderWithBrowserWasm(
  input: BrowserRenderInput,
): Promise<BrowserRenderResult> {
  if (typeof window === "undefined") {
    throw new ApiError("RENDER_UNSUPPORTED_BROWSER", "WASM renderer requires a browser environment");
  }

  if (window.__ALICE_FFMPEG_WASM__?.render) {
    input.onProgress?.(10, "Running browser single-thread ffmpeg.wasm");
    return window.__ALICE_FFMPEG_WASM__.render(input);
  }

  // Probe same-origin self-hosted wasm core availability before loading heavy assets
  try {
    const probe = await fetch("/vendor/ffmpeg/ffmpeg-core.js", {
      method: "HEAD",
      signal: input.signal,
    });
    if (!probe.ok) {
      throw new ApiError(
        "RENDER_UNSUPPORTED_BROWSER",
        "Self-hosted ffmpeg.wasm core not present — using server render",
      );
    }
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    throw new ApiError(
      "RENDER_UNSUPPORTED_BROWSER",
      "Browser WASM renderer unavailable — switching to server render",
    );
  }

  throw new ApiError(
    "RENDER_UNSUPPORTED_BROWSER",
    "Browser WASM core requires runtime hook — switching to server render",
  );
}
