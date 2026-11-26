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
 *
 * v1.0 Gate: Gated behind `NEXT_PUBLIC_ENABLE_EXPERIMENTAL_BROWSER_RENDER === "true"`
 * (default false) because this path is an unimplemented stub (`__ALICE_FFMPEG_WASM__`
 * is not bundled for v1.0). Kept intact for v1.2+ if revisited.
 *
 * Strictly loads ONLY from same-origin `/vendor/ffmpeg/ffmpeg-core.js` (never public CDNs per plan §17.2).
 * If self-hosted WASM core is unavailable or memory allocation fails, throws RENDER_UNSUPPORTED_BROWSER / RENDER_OOM
 * so the ladder immediately moves to Path 3 (Server Render).
 */
export async function renderWithBrowserWasm(
  input: BrowserRenderInput,
): Promise<BrowserRenderResult> {
  if (process.env.NEXT_PUBLIC_ENABLE_EXPERIMENTAL_BROWSER_RENDER !== "true") {
    throw new ApiError(
      "RENDER_UNSUPPORTED_BROWSER",
      "Experimental browser WASM rendering is disabled for v1.0 — routing to server render",
    );
  }

  if (typeof window === "undefined") {
    throw new ApiError("RENDER_UNSUPPORTED_BROWSER", "WASM renderer requires a browser environment");
  }

  if (window.__ALICE_FFMPEG_WASM__?.render) {
    input.onProgress?.(10, "Running browser single-thread ffmpeg.wasm");
    return window.__ALICE_FFMPEG_WASM__.render(input);
  }

  throw new ApiError(
    "RENDER_UNSUPPORTED_BROWSER",
    "Browser WASM core unavailable — switching to server render",
  );
}
