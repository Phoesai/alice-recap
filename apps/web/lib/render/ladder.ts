import type { Look } from "@alice/core/look";
import type { TranscriptSegment } from "@alice/core/pipeline";
import { renderWithBrowserWebCodecs, type BrowserRenderInput, type BrowserRenderResult } from "./browser-hw";
import { renderWithBrowserWasm } from "./browser-wasm";

export type RenderPathName = "browser-hw" | "browser-wasm" | "server";

export type RenderLadderOutcome = {
  path: RenderPathName;
  status: "DONE" | "QUEUED_SERVER_RENDER";
  attempts: Array<{ path: RenderPathName; ok: boolean; reason?: string }>;
};

export async function computeSha256Hex(buf: ArrayBuffer): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", buf);
  return Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export type LadderTransport = {
  fetchSourceBundle: (jobId: string, signal?: AbortSignal) => Promise<{
    videoUrl: string;
    audioUrl: string | null;
    look: Look;
    dimensions: { width: number; height: number };
    durationSeconds: number;
    script?: { segments?: TranscriptSegment[] } | null;
  }>;
  tryBrowserHw?: (input: BrowserRenderInput) => Promise<BrowserRenderResult>;
  tryBrowserWasm?: (input: BrowserRenderInput) => Promise<BrowserRenderResult>;
  uploadBrowserOutput: (
    jobId: string,
    blob: Blob,
    csrfToken: string,
    signal?: AbortSignal,
  ) => Promise<{ bytes: number; sha256: string }>;
  completeBrowserRender: (
    jobId: string,
    payload: {
      bytes: number;
      sha256: string;
      engine: "browser-hw" | "browser-wasm";
      durationSeconds: number;
      thumbBase64?: string;
    },
    csrfToken: string,
    signal?: AbortSignal,
  ) => Promise<{ ok: boolean; fallbackTriggered?: boolean }>;
  triggerServerFallback: (
    jobId: string,
    reason: string,
    failedPath: "browser-hw" | "browser-wasm" | "unknown",
    csrfToken: string,
    signal?: AbortSignal,
  ) => Promise<{ ok: boolean }>;
};

export function createBrowserLadderTransport(fetchImpl: typeof fetch = fetch): LadderTransport {
  return {
    async fetchSourceBundle(jobId, signal) {
      const res = await fetchImpl(`/api/jobs/${encodeURIComponent(jobId)}/source-url`, {
        credentials: "same-origin",
        signal,
      });
      if (!res.ok) throw new Error(`source-url failed (${res.status})`);
      return res.json();
    },

    async uploadBrowserOutput(jobId, blob, csrfToken, signal) {
      const res = await fetchImpl(`/api/jobs/${encodeURIComponent(jobId)}/browser-render/upload`, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "video/mp4",
          "x-csrf-token": csrfToken,
        },
        body: blob,
        signal,
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error ?? `upload failed (${res.status})`);
      return { bytes: json.bytes, sha256: json.sha256 };
    },

    async completeBrowserRender(jobId, payload, csrfToken, signal) {
      const res = await fetchImpl(`/api/jobs/${encodeURIComponent(jobId)}/browser-render/complete`, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          "x-csrf-token": csrfToken,
        },
        body: JSON.stringify(payload),
        signal,
      });
      const json = await res.json();
      if (res.status === 422 && json?.fallbackTriggered) {
        return { ok: false, fallbackTriggered: true };
      }
      if (!res.ok) throw new Error(json?.error ?? `complete failed (${res.status})`);
      return { ok: true };
    },

    async triggerServerFallback(jobId, reason, failedPath, csrfToken, signal) {
      const res = await fetchImpl(`/api/jobs/${encodeURIComponent(jobId)}/render/fallback`, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          "x-csrf-token": csrfToken,
        },
        body: JSON.stringify({ reason, failedPath }),
        signal,
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error ?? `fallback failed (${res.status})`);
      return { ok: true };
    },
  };
}

/**
 * Explicit opt-in flag for experimental client-side rendering paths (`browser-hw` / `browser-wasm`).
 * Disabled by default in v1.0 because `browser-wasm` is an unimplemented stub and `browser-hw`
 * drops audio during WebCodecs muxing. Server FFmpeg handles rendering directly unless set to `"true"`.
 */
export function isExperimentalBrowserRenderEnabled(): boolean {
  return process.env.NEXT_PUBLIC_ENABLE_EXPERIMENTAL_BROWSER_RENDER === "true";
}

/**
 * Render ladder:
 *   - Default (v1.0): routes directly to Server FFmpeg via `/render/fallback`.
 *   - When `NEXT_PUBLIC_ENABLE_EXPERIMENTAL_BROWSER_RENDER === "true"` (and !preferServer):
 *     1) browser-hw (WebCodecs + Canvas)
 *     2) browser-wasm (self-hosted single-thread ffmpeg.wasm)
 *     3) server (FFmpeg render queue via /render/fallback)
 */
export async function runRenderLadder(opts: {
  jobId: string;
  csrfToken: string;
  preferServer?: boolean;
  onStatus?: (msg: string, pct?: number) => void;
  signal?: AbortSignal;
  transport?: LadderTransport;
}): Promise<RenderLadderOutcome> {
  const transport = opts.transport ?? createBrowserLadderTransport();
  const attempts: RenderLadderOutcome["attempts"] = [];

  if (opts.preferServer || !isExperimentalBrowserRenderEnabled()) {
    const reason = opts.preferServer ? "USER_SELECTED_SERVER" : "SERVER_FFMPEG_DEFAULT_V1";
    opts.onStatus?.(
      opts.preferServer
        ? "Switching directly to server render..."
        : "Rendering on server (FFmpeg)...",
      90,
    );
    await transport.triggerServerFallback(opts.jobId, reason, "unknown", opts.csrfToken, opts.signal);
    attempts.push({ path: "server", ok: true });
    return { path: "server", status: "QUEUED_SERVER_RENDER", attempts };
  }

  const tryHw = transport.tryBrowserHw ?? renderWithBrowserWebCodecs;
  const tryWasm = transport.tryBrowserWasm ?? renderWithBrowserWasm;

  const bundle = await transport.fetchSourceBundle(opts.jobId, opts.signal);
  const renderInput: BrowserRenderInput = {
    videoUrl: bundle.videoUrl,
    audioUrl: bundle.audioUrl,
    segments: bundle.script?.segments ?? [],
    look: bundle.look,
    width: bundle.dimensions.width,
    height: bundle.dimensions.height,
    durationSeconds: bundle.durationSeconds,
    onProgress: (pct, detail) => opts.onStatus?.(detail, pct),
    signal: opts.signal,
  };

  let clientResult: BrowserRenderResult | null = null;
  let lastFailedPath: "browser-hw" | "browser-wasm" = "browser-hw";
  let lastReason = "BROWSER_UNAVAILABLE";

  // Path 1: browser-hw
  try {
    opts.onStatus?.("Path 1/3: Rendering in browser (WebCodecs)...", 20);
    clientResult = await tryHw(renderInput);
    attempts.push({ path: "browser-hw", ok: true });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    const reason = err instanceof Error ? err.message : "HW render failed";
    lastFailedPath = "browser-hw";
    lastReason = reason;
    attempts.push({ path: "browser-hw", ok: false, reason });
  }

  // Path 2: browser-wasm
  if (!clientResult) {
    try {
      opts.onStatus?.("Path 2/3: Trying browser WASM renderer...", 25);
      clientResult = await tryWasm(renderInput);
      attempts.push({ path: "browser-wasm", ok: true });
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") throw err;
      const reason = err instanceof Error ? err.message : "WASM render failed";
      lastFailedPath = "browser-wasm";
      lastReason = reason;
      attempts.push({ path: "browser-wasm", ok: false, reason });
    }
  }

  // Upload & verify client result; auto-fallback to server if server rejects verification
  if (clientResult) {
    opts.onStatus?.("Uploading rendered MP4...", 92);
    const arrayBuf = await clientResult.blob.arrayBuffer();
    const clientSha = await computeSha256Hex(arrayBuf);
    const uploaded = await transport.uploadBrowserOutput(
      opts.jobId,
      clientResult.blob,
      opts.csrfToken,
      opts.signal,
    );

    const completed = await transport.completeBrowserRender(
      opts.jobId,
      {
        bytes: uploaded.bytes,
        sha256: uploaded.sha256 || clientSha,
        engine: clientResult.engine,
        durationSeconds: clientResult.durationSeconds,
        thumbBase64: clientResult.thumbBase64 || undefined,
      },
      opts.csrfToken,
      opts.signal,
    );

    if (completed.ok) {
      opts.onStatus?.("Done!", 100);
      return { path: clientResult.engine, status: "DONE", attempts };
    }

    attempts.push({
      path: "server",
      ok: true,
      reason: "Server rejected browser MP4; auto-fallback active",
    });
    return { path: "server", status: "QUEUED_SERVER_RENDER", attempts };
  }

  // Path 3: Server fallback
  opts.onStatus?.("Path 3/3: Switching to server render...", 88);
  await transport.triggerServerFallback(
    opts.jobId,
    lastReason.slice(0, 180),
    lastFailedPath,
    opts.csrfToken,
    opts.signal,
  );
  attempts.push({ path: "server", ok: true });
  return { path: "server", status: "QUEUED_SERVER_RENDER", attempts };
}
