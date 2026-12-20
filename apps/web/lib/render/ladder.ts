import { DEFAULT_LOOK, lookSchema, type Look } from "@alice/core/look";
import type { DubbingCue, RecapKeepRange, RecapPlan, TranscriptSegment } from "@alice/core/pipeline";
import {
  shouldUseBrowserRender,
  type RenderJobMode,
} from "@alice/core/render";
import { renderInBrowserCanvas } from "./browser-hw";
import { renderWithBrowserWasm } from "./browser-wasm";
import type { BrowserRenderInput, BrowserRenderResult } from "./types";

export type RenderPathName = "native-android" | "browser-hw" | "browser-wasm" | "server";

export type NativeAndroidRenderOptions = {
  preferHardwareEncoder?: boolean;
  includeSrt?: boolean;
  includeThumbnail?: boolean;
};

export type NativeAndroidProbeResult = {
  durationSeconds: number;
  width: number;
  height: number;
  hasAudio?: boolean;
  videoCodec?: string;
  audioCodec?: string;
};

export type NativeAndroidRenderRequest = BrowserRenderInput & {
  jobId: string;
  localFile?: File | null;
  preferHardwareEncoder: boolean;
  includeSrt: boolean;
  includeThumbnail: boolean;
  onProgress?: (pct: number, detail: string) => void;
};

export type NativeAndroidRenderResult = {
  outputPath: string;
  durationSeconds: number;
  bytes?: number;
  sha256?: string;
  engine: "native-android";
  encoder?: "h264_mediacodec" | "libx264";
  srtPath?: string;
  thumbBase64?: string;
};

export type NativeAndroidRenderBridge = {
  probe: (target: string, signal?: AbortSignal) => Promise<NativeAndroidProbeResult>;
  render: (req: NativeAndroidRenderRequest) => Promise<NativeAndroidRenderResult>;
  cancel: (jobId: string) => Promise<void> | void;
};

declare global {
  interface Window {
    __ALICE_NATIVE_ANDROID__?: boolean;
    AliceNativeRender?: NativeAndroidRenderBridge;
    Capacitor?: {
      isNativePlatform?: () => boolean;
      getPlatform?: () => string;
    };
  }
}

export function getNativeAndroidRenderBridge(): NativeAndroidRenderBridge | null {
  if (typeof window === "undefined") return null;
  return window.AliceNativeRender ?? null;
}

export function isNativeAndroid(): boolean {
  if (typeof window === "undefined") return false;
  if (window.__ALICE_NATIVE_ANDROID__ === true) return true;
  if (window.AliceNativeRender) return true;
  const cap = window.Capacitor;
  if (cap?.isNativePlatform?.() && cap.getPlatform?.() === "android") return true;
  return false;
}

export function isSupportedBrowserVideoFile(file: File | null | undefined): file is File {
  if (!file) return false;
  const name = file.name.toLowerCase();
  return file.type.startsWith("video/") || /\.(mp4|mov|webm|mkv)$/i.test(name);
}

export type RenderLadderOutcome = {
  path: RenderPathName;
  status: "DONE" | "QUEUED_SERVER_RENDER";
  attempts: Array<{ path: RenderPathName; ok: boolean; reason?: string }>;
  nativeResult?: NativeAndroidRenderResult;
};

export async function computeSha256Hex(buf: ArrayBuffer): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", buf);
  return Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export type SourceBundlePayload = {
  videoUrl: string | null;
  audioUrl: string | null;
  assUrl?: string | null;
  srtUrl?: string | null;
  mode?: RenderJobMode;
  sourceKind?: string;
  lang?: string;
  look: Look;
  dimensions: { width: number; height: number };
  durationSeconds: number;
  sourceSeconds?: number | null;
  sourceSize?: number | null;
  serverFfmpegEnabled?: boolean;
  hasSourceAudio?: boolean | null;
  requiresFfmpegAudioProcessing?: boolean;
  recapClips?: RecapKeepRange[] | null;
  dubbingCues?: DubbingCue[] | null;
  script?: {
    segments?: TranscriptSegment[];
    recap?: RecapPlan | null;
    dubbingCues?: DubbingCue[] | null;
    narrationSeconds?: number;
  } | null;
};

export type LadderTransport = {
  fetchSourceBundle: (jobId: string, signal?: AbortSignal) => Promise<SourceBundlePayload>;
  tryNativeAndroid?: (req: NativeAndroidRenderRequest) => Promise<NativeAndroidRenderResult>;
  tryBrowserHw?: (input: BrowserRenderInput) => Promise<BrowserRenderResult>;
  tryBrowserWasm?: (input: BrowserRenderInput) => Promise<BrowserRenderResult>;
  presignBrowserOutput?: (
    jobId: string,
    csrfToken: string,
    signal?: AbortSignal,
  ) => Promise<
    | { directUpload: true; uploadUrl: string; objectKey: string; headers?: Record<string, string> }
    | { directUpload: false; fallbackUploadUrl: string }
  >;
  uploadPresignedBrowserOutput?: (
    uploadUrl: string,
    blob: Blob,
    headers?: Record<string, string>,
    signal?: AbortSignal,
  ) => Promise<void>;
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
      objectKey?: string;
      engine: "browser-hw" | "browser-wasm";
      durationSeconds: number;
      thumbBase64?: string;
    },
    csrfToken: string,
    signal?: AbortSignal,
  ) => Promise<{ ok: boolean; fallbackTriggered?: boolean }>;
  uploadFallbackVideo?: (
    jobId: string,
    file: Blob,
    csrfToken: string,
    signal?: AbortSignal,
  ) => Promise<{ ok: boolean }>;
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

    async presignBrowserOutput(jobId, csrfToken, signal) {
      const res = await fetchImpl(`/api/jobs/${encodeURIComponent(jobId)}/browser-render/presign`, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          "x-csrf-token": csrfToken,
        },
        body: JSON.stringify({}),
        signal,
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error ?? `presign failed (${res.status})`);
      return json;
    },

    async uploadPresignedBrowserOutput(uploadUrl, blob, headers, signal) {
      const res = await fetchImpl(uploadUrl, {
        method: "PUT",
        headers: headers ?? { "Content-Type": "video/mp4" },
        body: blob,
        signal,
      });
      if (!res.ok) throw new Error(`Direct R2 upload failed (${res.status})`);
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

    async uploadFallbackVideo(jobId, file, csrfToken, signal) {
      const res = await fetchImpl(`/api/jobs/${encodeURIComponent(jobId)}/render/source-video`, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/octet-stream",
          "x-csrf-token": csrfToken,
        },
        body: file,
        signal,
      });
      return { ok: res.ok };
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
 * v2 Cloud-First Blueprint:
 * Browser-first 3-tier rendering (`browser-hw -> browser-wasm -> server`) is
 * enabled by default. Set `NEXT_PUBLIC_ENABLE_EXPERIMENTAL_BROWSER_RENDER="false"`
 * only to force server-only rendering globally.
 */
export function isBrowserRenderEnabled(): boolean {
  return process.env.NEXT_PUBLIC_ENABLE_EXPERIMENTAL_BROWSER_RENDER !== "false";
}

/** Backwards-compatible alias kept for callers/tests. */
export function isExperimentalBrowserRenderEnabled(): boolean {
  return isBrowserRenderEnabled();
}

/**
 * 3-tier Cloud-First render ladder across SUBTITLE, AI, PRO, MANUAL, and DUBBING
 * (plus optional Native Android FFmpegKit bridge when running inside Capacitor APK):
 *   0) native-android (Capacitor plugin using com.antonkarpenko.ffmpegkit)
 *   1) browser-hw (WebCodecs H.264 + AAC AudioEncoder + Canvas)
 *   2) browser-wasm (self-hosted single-thread ffmpeg.wasm)
 *   3) server (FFmpeg render queue via /render/fallback — automatic fallback or link-ingested jobs)
 */
export async function runRenderLadder(opts: {
  jobId: string;
  csrfToken: string;
  preferServer?: boolean;
  preferredEngine?: "auto" | "webcodecs" | "wasm" | "server" | "native-android";
  localFile?: File | null;
  mode?: RenderJobMode;
  isLinkIngested?: boolean;
  preferHardwareEncoder?: boolean;
  includeSrt?: boolean;
  includeThumbnail?: boolean;
  onStatus?: (msg: string, pct?: number) => void;
  signal?: AbortSignal;
  transport?: LadderTransport;
}): Promise<RenderLadderOutcome> {
  const transport = opts.transport ?? createBrowserLadderTransport();
  const localVideoFile = isSupportedBrowserVideoFile(opts.localFile) ? opts.localFile : null;
  const attempts: RenderLadderOutcome["attempts"] = [];
  const forceServer = Boolean(opts.preferServer || opts.preferredEngine === "server");
  const nativeBridge = getNativeAndroidRenderBridge();
  const canTryNative =
    !forceServer &&
    (Boolean(transport.tryNativeAndroid) || (isNativeAndroid() && Boolean(nativeBridge)));

  if (!canTryNative) {
    const preRouting = shouldUseBrowserRender({
      mode: opts.mode,
      isLinkIngested: opts.isLinkIngested,
      hasLocalFile: Boolean(localVideoFile),
      forceServer,
      browserRenderEnabled: isBrowserRenderEnabled(),
    });

    if (!preRouting.browserFirst) {
      opts.onStatus?.(
        preRouting.reason === "USER_SELECTED_SERVER"
          ? "Switching directly to server render..."
          : preRouting.reason === "LINK_INGESTED_SERVER_DEFAULT"
            ? "Link-ingested job — rendering on server (FFmpeg)..."
            : "Rendering on server (FFmpeg)...",
        90,
      );
      await transport.triggerServerFallback(
        opts.jobId,
        preRouting.reason,
        "unknown",
        opts.csrfToken,
        opts.signal,
      );
      attempts.push({ path: "server", ok: true });
      return { path: "server", status: "QUEUED_SERVER_RENDER", attempts };
    }
  }

  const tryHw = transport.tryBrowserHw ?? renderInBrowserCanvas;
  const tryWasm = transport.tryBrowserWasm ?? renderWithBrowserWasm;

  const bundle = await transport.fetchSourceBundle(opts.jobId, opts.signal);
  // Source bundles cross an HTTP/JSON boundary and older stored Looks may omit
  // newer nested settings. Re-apply schema defaults before feature detection or
  // handing the Look to either renderer.
  const renderLook = lookSchema.parse(bundle.look ?? DEFAULT_LOOK);

  if (!canTryNative) {
    const postRouting = shouldUseBrowserRender({
      mode: bundle.mode ?? opts.mode,
      isLinkIngested: opts.isLinkIngested || bundle.sourceKind === "LINK",
      hasLocalFile: Boolean(localVideoFile),
      forceServer,
      browserRenderEnabled: isBrowserRenderEnabled(),
    });

    if (!postRouting.browserFirst) {
      opts.onStatus?.("Link-ingested job — rendering on server (FFmpeg)...", 90);
      await transport.triggerServerFallback(
        opts.jobId,
        postRouting.reason,
        "unknown",
        opts.csrfToken,
        opts.signal,
      );
      attempts.push({ path: "server", ok: true });
      return { path: "server", status: "QUEUED_SERVER_RENDER", attempts };
    }
  }

  let localObjectUrl: string | null = null;
  if (localVideoFile && typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
    localObjectUrl = URL.createObjectURL(localVideoFile);
  }

  try {
    const effectiveVideoUrl = localObjectUrl ?? bundle.videoUrl ?? "";
    const resolvedMode = bundle.mode ?? opts.mode;
    const recapPlan = bundle.script?.recap ?? null;
    const recapClips = bundle.recapClips ?? null;
    const dubbingCues = bundle.dubbingCues ?? bundle.script?.dubbingCues ?? null;
    const effectiveOutputDuration =
      resolvedMode === "PRO" && recapClips && recapClips.length > 0
        ? recapClips.reduce(
            (sum, c) => sum + Math.max(0.5, c.targetSeconds ?? c.end - c.start),
            0,
          )
        : bundle.script?.narrationSeconds ?? bundle.durationSeconds;

    const baseRenderInput: BrowserRenderInput = {
      videoUrl: effectiveVideoUrl,
      audioUrl: bundle.audioUrl,
      assUrl: bundle.assUrl,
      srtUrl: bundle.srtUrl,
      mode: resolvedMode,
      lang: bundle.lang,
      segments: bundle.script?.segments ?? [],
      recap: recapPlan,
      recapClips,
      dubbingCues,
      look: renderLook,
      width: bundle.dimensions.width,
      height: bundle.dimensions.height,
      durationSeconds: effectiveOutputDuration,
      sourceVideoSeconds: bundle.sourceSeconds ?? bundle.durationSeconds,
      sourceSize: localVideoFile?.size ?? bundle.sourceSize ?? null,
      hasSourceAudio: bundle.hasSourceAudio ?? (bundle.sourceKind === "AUDIO" ? false : undefined),
      onProgress: (pct, detail) => opts.onStatus?.(detail, pct),
      signal: opts.signal,
    };

    // Path 0: Native Android FFmpegKit bridge (Capacitor APK)
    if (canTryNative && effectiveVideoUrl) {
      const tryNative = transport.tryNativeAndroid ?? nativeBridge?.render.bind(nativeBridge);
      if (tryNative) {
        const cancelHandler = () => {
          void nativeBridge?.cancel(opts.jobId);
        };
        opts.signal?.addEventListener("abort", cancelHandler, { once: true });
        try {
          opts.onStatus?.("Rendering on Android (native FFmpeg)...", 15);
          const nativeResult = await tryNative({
            ...baseRenderInput,
            jobId: opts.jobId,
            localFile: localVideoFile,
            preferHardwareEncoder: opts.preferHardwareEncoder ?? true,
            includeSrt: opts.includeSrt ?? false,
            includeThumbnail: opts.includeThumbnail ?? true,
          });
          attempts.push({ path: "native-android", ok: true });
          opts.onStatus?.("Done!", 100);
          return {
            path: "native-android",
            status: "DONE",
            attempts,
            nativeResult,
          };
        } catch (err) {
          if (err instanceof DOMException && err.name === "AbortError") throw err;
          const reason =
            err instanceof Error ? err.message : String(err ?? "Unknown native Android error");
          opts.onStatus?.(`Native Android render failed: ${reason}`);
          attempts.push({ path: "native-android", ok: false, reason });
          if (opts.preferredEngine === "native-android") {
            throw err;
          }
        } finally {
          opts.signal?.removeEventListener("abort", cancelHandler);
        }
      }
    }

    let clientResult: BrowserRenderResult | null = null;
    let lastFailedPath: "browser-hw" | "browser-wasm" = "browser-hw";
    let lastReason = "BROWSER_UNAVAILABLE";

    const hasNarration = Boolean(bundle.audioUrl);
    const mayUploadLocalVideoForFallback = localVideoFile !== null && localVideoFile.size <= 50 * 1024 * 1024;
    const serverFfmpegEnabled = bundle.serverFfmpegEnabled !== false;
    // An AUDIO source without a local video has no video track to render. When a
    // local browser video is attached, however, the local video is the render
    // source; don't infer a source-audio sidechain requirement from the job's
    // original AUDIO metadata unless the bundle explicitly reports source audio.
    const hasSourceAudio = bundle.hasSourceAudio ?? bundle.sourceKind !== "AUDIO";
    const requiresFfmpegAudioProcessing = bundle.requiresFfmpegAudioProcessing ?? (
      hasNarration &&
      ((hasSourceAudio && renderLook.originalAudio === "duck") ||
        (renderLook.bgm.preset !== "none" &&
          renderLook.bgm.volume > 0 &&
          renderLook.bgm.autoDuck !== false))
    );
    const hasKineticText = renderLook.textAnimation !== "none";
    const forceWasm = !hasKineticText && (resolvedMode === "DUBBING" || requiresFfmpegAudioProcessing);

    if (!effectiveVideoUrl) {
      lastFailedPath = "unknown" as "browser-hw";
      lastReason = "NO_BROWSER_VIDEO_SOURCE";
      if (forceWasm) {
        attempts.push({ path: "browser-wasm", ok: false, reason: lastReason });
      } else {
        attempts.push({ path: "browser-hw", ok: false, reason: lastReason });
        attempts.push({ path: "browser-wasm", ok: false, reason: lastReason });
      }
    } else {
      // Prefer the direct Canvas/WebCodecs compositor for local video files and
      // Auto/Hardware selections; the WASM tier is only a fallback when requested.
      if (hasKineticText || ((!forceWasm || opts.preferredEngine === "webcodecs") && opts.preferredEngine !== "wasm")) {
        try {
          opts.onStatus?.("Path 1/3: Rendering in browser (WebCodecs)...", 20);
          clientResult = await tryHw(baseRenderInput);
          attempts.push({ path: "browser-hw", ok: true });
        } catch (err) {
          if (err instanceof DOMException && err.name === "AbortError") throw err;
          const reason = err instanceof Error ? err.message : String(err ?? "Unknown WebCodecs error");
          console.error("[render] Path 1/3 WebCodecs failed before fallback:", reason, err);
          opts.onStatus?.(`WebCodecs render failed: ${reason}`);
          lastFailedPath = "browser-hw";
          lastReason = reason;
          attempts.push({ path: "browser-hw", ok: false, reason });
        }
      }

      // Path 2: browser-wasm (self-hosted single-thread ffmpeg.wasm)
      if (!hasKineticText && !clientResult && (forceWasm || opts.preferredEngine !== "webcodecs")) {
        try {
          opts.onStatus?.("Path 2/3: Trying browser WASM renderer...", 25);
          clientResult = await tryWasm(baseRenderInput);
          attempts.push({ path: "browser-wasm", ok: true });
        } catch (err) {
          if (err instanceof DOMException && err.name === "AbortError") throw err;
          const reason = err instanceof Error ? err.message : String(err ?? "Unknown ffmpeg.wasm error");
          opts.onStatus?.(`Browser WASM render failed: ${reason}`);
          lastFailedPath = "browser-wasm";
          lastReason = reason;
          attempts.push({ path: "browser-wasm", ok: false, reason });
        }
      }
    }

    // Upload & verify client result; auto-fallback to same-origin upload if direct R2 fails
    if (clientResult) {
      opts.onStatus?.("Uploading rendered MP4...", 92);
      const arrayBuf = await clientResult.blob.arrayBuffer();
      const clientSha = await computeSha256Hex(arrayBuf);
      const uploadPlan = await transport
        .presignBrowserOutput?.(opts.jobId, opts.csrfToken, opts.signal)
        .catch(() => null);
      let uploaded: { bytes: number; sha256: string } | undefined;
      let objectKey: string | undefined;

      if (uploadPlan?.directUpload && transport.uploadPresignedBrowserOutput) {
        try {
          await transport.uploadPresignedBrowserOutput(
            uploadPlan.uploadUrl,
            clientResult.blob,
            uploadPlan.headers,
            opts.signal,
          );
          objectKey = uploadPlan.objectKey;
          uploaded = { bytes: clientResult.blob.size, sha256: clientSha };
        } catch (directErr) {
          if (directErr instanceof DOMException && directErr.name === "AbortError") throw directErr;
          opts.onStatus?.("Direct upload failed — retrying via server upload...", 93);
          uploaded = await transport.uploadBrowserOutput(
            opts.jobId,
            clientResult.blob,
            opts.csrfToken,
            opts.signal,
          );
        }
      } else {
        uploaded = await transport.uploadBrowserOutput(
          opts.jobId,
          clientResult.blob,
          opts.csrfToken,
          opts.signal,
        );
      }

      const completed = await transport.completeBrowserRender(
        opts.jobId,
        {
          bytes: uploaded.bytes,
          sha256: uploaded.sha256 || clientSha,
          ...(objectKey ? { objectKey } : {}),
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

      if (hasKineticText) {
        throw new Error(`Kinetic text MP4 completed in browser but verification failed; server rendering is intentionally disabled for this browser-only effect. ${lastReason}`);
      }
      if (!serverFfmpegEnabled) {
        throw new Error(`Browser render completed but server FFmpeg fallback is disabled. Browser error: ${lastReason}`);
      }
      if (!bundle.videoUrl && mayUploadLocalVideoForFallback && transport.uploadFallbackVideo) {
        await transport
          .uploadFallbackVideo(opts.jobId, localVideoFile, opts.csrfToken, opts.signal)
          .catch(() => {});
      }

      attempts.push({
        path: "server",
        ok: true,
        reason: "Server rejected browser MP4; auto-fallback active",
      });
      return { path: "server", status: "QUEUED_SERVER_RENDER", attempts };
    }

    // Kinetic text is a browser-only compositor feature; never route it through server RAM.
    if (hasKineticText) {
      throw new Error(`Kinetic text requires browser WebCodecs and could not be rendered locally. ${lastFailedPath}: ${lastReason}`);
    }

    // Never transfer a potentially large local source video to a server that cannot
    // render it, or when it exceeds the source-upload safety threshold.
    if (!serverFfmpegEnabled) {
      throw new Error(`Browser rendering failed and server FFmpeg fallback is disabled. ${lastFailedPath}: ${lastReason}`);
    }
    if (!bundle.videoUrl && localVideoFile && !mayUploadLocalVideoForFallback) {
      throw new Error(`Browser rendering failed (${lastFailedPath}: ${lastReason}); local source is over 50 MB and cannot be uploaded for server fallback.`);
    }
    if (!bundle.videoUrl && localVideoFile && transport.uploadFallbackVideo) {
      opts.onStatus?.("Uploading local video for server fallback...", 84);
      await transport
        .uploadFallbackVideo(opts.jobId, localVideoFile, opts.csrfToken, opts.signal)
        .catch(() => {});
    }

    opts.onStatus?.("Path 3/3: Switching to server render...", 88);
    await transport.triggerServerFallback(
      opts.jobId,
      lastReason.slice(0, 180),
      lastFailedPath === "browser-hw" || lastFailedPath === "browser-wasm"
        ? lastFailedPath
        : "unknown",
      opts.csrfToken,
      opts.signal,
    );
    attempts.push({ path: "server", ok: true });
    return { path: "server", status: "QUEUED_SERVER_RENDER", attempts };
  } finally {
    if (localObjectUrl && typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
      URL.revokeObjectURL(localObjectUrl);
    }
  }
}
