import type { Look } from "@alice/core/look";
import {
  CLIENT_CHUNK_SIZE,
  FAST_UPLOAD_CHUNK_SIZE,
  FAST_UPLOAD_CONCURRENCY,
} from "@alice/core/upload";
import { CSRF_COOKIE, CSRF_HEADER } from "@/lib/session";

export type UploadProgress = {
  jobId: string;
  received: number;
  total: number;
  percent: number;
  retrying?: boolean;
};

export type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export class UploadClientError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details?: Record<string, unknown>;

  constructor(code: string, message: string, status: number, details?: Record<string, unknown>) {
    super(message);
    this.name = "UploadClientError";
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export async function resolveAudioPayloadOrOriginal(params: {
  original: File;
  signal?: AbortSignal;
  extract: (signal?: AbortSignal) => Promise<Blob | null>;
  onFallback?: (reason: string) => void;
}): Promise<{ payload: Blob; sourceKind: "AUDIO" | "VIDEO" }> {
  if (params.signal?.aborted) throw new DOMException("Upload aborted", "AbortError");
  try {
    const audio = await params.extract(params.signal);
    if (params.signal?.aborted) throw new DOMException("Upload aborted", "AbortError");
    if (audio) return { payload: audio, sourceKind: "AUDIO" };
    params.onFallback?.("Audio extraction is unavailable in this browser; uploading the original video instead.");
  } catch (err) {
    if (params.signal?.aborted || (err instanceof Error && err.name === "AbortError")) {
      throw new DOMException("Upload aborted", "AbortError");
    }
    const reason = err instanceof Error ? err.message : String(err);
    params.onFallback?.(`Audio extraction failed (${reason}); uploading the original video instead.`);
  }
  return { payload: params.original, sourceKind: "VIDEO" };
}

export function abortAndResetUploadPipeline(params: {
  controller: AbortController | null;
  reset: () => void;
  onStopped: () => void;
}): void {
  params.controller?.abort();
  params.reset();
  params.onStopped();
}

export function buildResumeKey(
  file: { name: string; size: number; lastModified: number },
  scope?: { mode?: string; sourceKind?: string; payloadSize?: number },
): string {
  const base = `alice_upl:${file.name}:${file.size}:${file.lastModified}`;
  if (!scope) return base;
  return `${base}:${scope.mode ?? ""}:${scope.sourceKind ?? ""}:${scope.payloadSize ?? ""}`;
}

function readCookieFromDocument(name: string): string | null {
  if (typeof document === "undefined") return null;
  const prefix = `${name}=`;
  for (const part of document.cookie.split(";")) {
    const trimmed = part.trim();
    if (trimmed.startsWith(prefix)) {
      return decodeURIComponent(trimmed.slice(prefix.length));
    }
  }
  return null;
}

export type ResumableUploadParams = {
  /** Original video file (used for resume key & duration metadata). */
  sourceMeta: { name: string; size: number; lastModified: number };
  /** Actual bytes to upload (audio-only blob or full video file). */
  payload: Blob;
  createPayload: {
    mode: "AI" | "PRO" | "SUBTITLE" | "MANUAL" | "DUBBING";
    sourceKind: "VIDEO" | "AUDIO";
    sourceName: string;
    sourceSeconds?: number;
    lang: "my" | "en";
    voiceId?: string;
    fontId?: string;
    look?: Look;
    dubbingVoices?: Look["dubbingVoices"];
    dubbingCues?: unknown[];
  };
  chunkSize?: number;
  onProgress?: (progress: UploadProgress) => void;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  storageImpl?: StorageLike;
  sleepImpl?: (ms: number) => Promise<void>;
  getCsrfToken?: () => Promise<string>;
};

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const CHUNK_TIMEOUT_MS = 90_000;
const DIRECT_PUT_TIMEOUT_MS = 30 * 60_000;

function audioUploadExtension(contentType: string): string {
  const mime = contentType.split(";")[0]?.trim().toLowerCase();
  if (mime === "audio/webm") return ".webm";
  if (mime === "audio/mp4" || mime === "audio/x-m4a") return ".m4a";
  if (mime === "audio/mpeg" || mime === "audio/mp3") return ".mp3";
  if (mime === "audio/ogg") return ".ogg";
  if (mime === "audio/aac") return ".aac";
  return ".wav";
}

function inferUploadContentType(
  fileName: string,
  payloadType: string | undefined,
  sourceKind: "VIDEO" | "AUDIO",
): string {
  const cleaned = (payloadType ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (cleaned && cleaned !== "application/octet-stream") {
    return cleaned;
  }
  const dot = fileName.lastIndexOf(".");
  const ext = dot >= 0 ? fileName.slice(dot).toLowerCase() : "";
  if (sourceKind === "AUDIO") {
    if (ext === ".mp3") return "audio/mpeg";
    if (ext === ".m4a") return "audio/mp4";
    if (ext === ".ogg") return "audio/ogg";
    if (ext === ".aac") return "audio/aac";
    return "audio/wav";
  }
  if (ext === ".mov") return "video/quicktime";
  if (ext === ".mkv") return "video/x-matroska";
  if (ext === ".webm") return "video/webm";
  if (ext === ".avi") return "video/x-msvideo";
  if (ext === ".flv") return "video/x-flv";
  return "video/mp4";
}

async function putPresignedBlobWithXhr(params: {
  url: string;
  contentType: string;
  payload: Blob;
  signal?: AbortSignal;
  onProgress?: (loadedBytes: number) => void;
}): Promise<{ status: number; bodyText: string }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", params.url, true);
    xhr.timeout = DIRECT_PUT_TIMEOUT_MS;
    // Direct R2 presigned PUT uses query-string SigV4 — never send session cookies cross-origin.
    xhr.withCredentials = false;
    if (params.contentType) {
      xhr.setRequestHeader("Content-Type", params.contentType);
    }

    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      xhr.abort();
      reject(new DOMException("Upload aborted", "AbortError"));
    };

    if (params.signal) {
      if (params.signal.aborted) {
        onAbort();
        return;
      }
      params.signal.addEventListener("abort", onAbort, { once: true });
    }

    const cleanup = () => {
      params.signal?.removeEventListener("abort", onAbort);
    };

    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && params.onProgress) {
        params.onProgress(ev.loaded);
      }
    };

    xhr.onload = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({ status: xhr.status, bodyText: xhr.responseText ?? "" });
    };

    xhr.onerror = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error("Network or CORS error during direct R2 PUT"));
    };

    xhr.ontimeout = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error("Direct R2 PUT timed out"));
    };

    xhr.send(params.payload);
  });
}

async function uploadChunkWithXhr(params: {
  url: string;
  csrf: string;
  chunk: Blob;
  signal?: AbortSignal;
  onProgress?: (loadedBytes: number) => void;
}): Promise<{ status: number; bodyText: string }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", params.url, true);
    xhr.timeout = CHUNK_TIMEOUT_MS;
    xhr.withCredentials = true;
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    if (params.csrf) {
      xhr.setRequestHeader(CSRF_HEADER, params.csrf);
    }

    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      xhr.abort();
      reject(new DOMException("Upload aborted", "AbortError"));
    };

    if (params.signal) {
      if (params.signal.aborted) {
        onAbort();
        return;
      }
      params.signal.addEventListener("abort", onAbort, { once: true });
    }

    const cleanup = () => {
      params.signal?.removeEventListener("abort", onAbort);
    };

    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && params.onProgress) {
        params.onProgress(ev.loaded);
      }
    };

    xhr.onload = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({ status: xhr.status, bodyText: xhr.responseText ?? "" });
    };

    xhr.onerror = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error("Network error during chunk upload"));
    };

    xhr.ontimeout = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error("Chunk upload timed out"));
    };

    xhr.send(params.chunk);
  });
}

export async function uploadResumable(params: ResumableUploadParams): Promise<{
  jobId: string;
  status: string;
  received: number;
}> {
  const fetchFn = params.fetchImpl ?? fetch;
  const store = params.storageImpl ?? (typeof localStorage !== "undefined" ? localStorage : null);
  const sleep = params.sleepImpl ?? defaultSleep;
  const chunkSize = params.chunkSize ?? CLIENT_CHUNK_SIZE;
  const resumeKey = buildResumeKey(params.sourceMeta);

  const csrfToken = async (): Promise<string> => {
    if (params.getCsrfToken) return params.getCsrfToken();
    const existing = readCookieFromDocument(CSRF_COOKIE);
    if (existing && existing.length >= 16) return existing;
    if (params.signal?.aborted) throw new DOMException("Upload aborted", "AbortError");
    const meRes = await fetchFn("/api/auth/me", { cache: "no-store", signal: params.signal });
    const meJson = (await meRes.json().catch(() => ({}))) as { csrf?: string };
    return meJson.csrf ?? readCookieFromDocument(CSRF_COOKIE) ?? "";
  };

  let jobId = store?.getItem(resumeKey) ?? null;
  let received = 0;

  if (jobId) {
    const checkRes = await fetchFn(`/api/jobs/${encodeURIComponent(jobId)}/source`, {
      cache: "no-store",
    });
    if (checkRes.ok) {
      const state = (await checkRes.json()) as {
        received: number;
        size?: number | null;
        status: string;
        mode?: string;
        sourceKind?: string;
      };
      const sameMode = !state.mode || state.mode === params.createPayload.mode;
      const sameKind = !state.sourceKind || state.sourceKind === params.createPayload.sourceKind;
      const sameSize =
        state.size === null || state.size === undefined || Number(state.size) === params.payload.size;
      if (state.status === "AWAITING_VIDEO" && sameMode && sameKind && sameSize) {
        received = Number(state.received) || 0;
      } else if (state.status === "QUEUED" && sameMode && sameKind && sameSize) {
        store?.removeItem(resumeKey);
        return { jobId, status: state.status, received: Number(state.received) || params.payload.size };
      } else {
        jobId = null;
        store?.removeItem(resumeKey);
      }
    } else {
      jobId = null;
      store?.removeItem(resumeKey);
    }
  }

  if (!jobId) {
    const csrf = await csrfToken();
    const createRes = await fetchFn("/api/jobs", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        [CSRF_HEADER]: csrf,
      },
      body: JSON.stringify({
        ...params.createPayload,
        sourceSize: params.payload.size,
      }),
    });

    const createJson = (await createRes.json().catch(() => ({}))) as {
      job?: { id: string };
      error?: string;
      code?: string;
      details?: Record<string, unknown>;
    };

    if (!createRes.ok || !createJson.job?.id) {
      throw new UploadClientError(
        createJson.code ?? "INTERNAL",
        createJson.error ?? "Failed to create upload job",
        createRes.status,
        createJson.details,
      );
    }

    jobId = createJson.job.id;
    store?.setItem(resumeKey, jobId);
    received = 0;
  }

  const total = params.payload.size;
  params.onProgress?.({
    jobId,
    received,
    total,
    percent: total > 0 ? Math.round((received / total) * 100) : 0,
  });

  const canUseXhr = !params.fetchImpl && typeof XMLHttpRequest !== "undefined";
  let retries = 0;

  while (received < total) {
    if (params.signal?.aborted) {
      throw new DOMException("Upload aborted", "AbortError");
    }

    const end = Math.min(total, received + chunkSize);
    const slice = params.payload.slice(received, end);
    const chunkUrl = `/api/jobs/${encodeURIComponent(jobId)}/source?offset=${received}`;

    let status = 0;
    let bodyText = "";
    let networkErr: unknown = null;

    try {
      const csrf = await csrfToken();
      if (canUseXhr) {
        const xhrRes = await uploadChunkWithXhr({
          url: chunkUrl,
          csrf,
          chunk: slice,
          signal: params.signal,
          onProgress: (loaded) => {
            const inFlight = Math.min(total, received + loaded);
            params.onProgress?.({
              jobId: jobId!,
              received: inFlight,
              total,
              percent: total > 0 ? Math.min(99, Math.round((inFlight / total) * 100)) : 0,
            });
          },
        });
        status = xhrRes.status;
        bodyText = xhrRes.bodyText;
      } else {
        const res = await fetchFn(chunkUrl, {
          method: "PUT",
          headers: {
            "Content-Type": "application/octet-stream",
            [CSRF_HEADER]: csrf,
          },
          body: slice,
          signal: params.signal,
        });
        status = res.status;
        bodyText = await res.text();
      }
    } catch (err) {
      if (params.signal?.aborted || (err instanceof DOMException && err.name === "AbortError")) {
        throw err;
      }
      networkErr = err;
    }

    if (networkErr === null && status >= 200 && status < 300) {
      const body = (bodyText ? JSON.parse(bodyText) : {}) as { received: number };
      received = Number(body.received);
      retries = 0;
      params.onProgress?.({
        jobId,
        received,
        total,
        percent: total > 0 ? Math.round((received / total) * 100) : 100,
      });
      continue;
    }

    if (networkErr === null && status === 409) {
      let conflict: { received?: number; code?: string; error?: string } = {};
      try {
        conflict = bodyText ? JSON.parse(bodyText) : {};
      } catch {
        conflict = {};
      }
      if (typeof conflict.received === "number") {
        received = conflict.received;
        retries = 0;
        params.onProgress?.({
          jobId,
          received,
          total,
          percent: total > 0 ? Math.round((received / total) * 100) : 0,
        });
        continue;
      }
      throw new UploadClientError(
        conflict.code ?? "JOB_NOT_READY",
        conflict.error ?? "Upload state conflict",
        409,
      );
    }

    const transient =
      networkErr !== null || status >= 500 || status === 408 || status === 429 || status === 0;

    if (!transient) {
      let errJson: { code?: string; error?: string; details?: Record<string, unknown> } = {};
      try {
        errJson = bodyText ? JSON.parse(bodyText) : {};
      } catch {
        errJson = {};
      }
      throw new UploadClientError(
        errJson.code ?? "INTERNAL",
        errJson.error ?? `Upload failed (HTTP ${status})`,
        status,
        errJson.details,
      );
    }

    if (retries >= 6) {
      throw new UploadClientError(
        "UPLOAD_INCOMPLETE",
        "Upload failed after retries.",
        status || 503,
      );
    }

    const delayMs = Math.min(8000, 800 * 2 ** retries);
    retries += 1;
    console.warn(
      `[upload] retrying chunk at offset=${received} (attempt ${retries}/6, status=${status || "network"})`,
    );
    params.onProgress?.({
      jobId,
      received,
      total,
      percent: total > 0 ? Math.round((received / total) * 100) : 0,
      retrying: true,
    });
    await sleep(delayMs);

    const syncRes = await fetchFn(`/api/jobs/${encodeURIComponent(jobId)}/source`, {
      cache: "no-store",
    }).catch(() => null);
    if (syncRes?.ok) {
      const syncJson = (await syncRes.json()) as { received?: number };
      if (typeof syncJson.received === "number") received = syncJson.received;
    }
  }

  const csrf = await csrfToken();
  const completeRes = await fetchFn(
    `/api/jobs/${encodeURIComponent(jobId)}/source/complete`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        [CSRF_HEADER]: csrf,
      },
      body: JSON.stringify({ size: total }),
    },
  );

  const completeJson = (await completeRes.json().catch(() => ({}))) as {
    status?: string;
    code?: string;
    error?: string;
    details?: Record<string, unknown>;
  };

  if (!completeRes.ok) {
    throw new UploadClientError(
      completeJson.code ?? "UPLOAD_INCOMPLETE",
      completeJson.error ?? "Failed to finalize upload",
      completeRes.status,
      completeJson.details,
    );
  }

  store?.removeItem(resumeKey);
  return {
    jobId,
    status: completeJson.status ?? "QUEUED",
    received: total,
  };
}

export type PreparedUploadSource = {
  sourceId: string;
  kind: "UPLOAD";
  sourceKind: "VIDEO" | "AUDIO";
  status: "UPLOADING" | "READY" | "FAILED";
  platform: string;
  title: string | null;
  url: string;
  durationSeconds: number | null;
  bytes: number | null;
  totalBytes: number | null;
  receivedBytes: number;
  uploadedRanges?: Array<[number, number]>;
  format: string | null;
};

function computeMissingChunkParts(
  total: number,
  chunkSize: number,
  uploadedRanges: Array<[number, number]> | undefined,
): Array<{ start: number; end: number }> {
  const ranges = (uploadedRanges ?? []).slice().sort((a, b) => a[0] - b[0]);
  const gaps: Array<[number, number]> = [];
  let cursor = 0;
  for (const [s, e] of ranges) {
    if (s > cursor) gaps.push([cursor, Math.min(total, s)]);
    if (e > cursor) cursor = Math.min(total, e);
  }
  if (cursor < total) gaps.push([cursor, total]);

  const chunks: Array<{ start: number; end: number }> = [];
  for (const [gs, ge] of gaps) {
    let pos = gs;
    while (pos < ge) {
      const end = Math.min(ge, pos + chunkSize);
      chunks.push({ start: pos, end });
      pos = end;
    }
  }
  return chunks;
}

export async function uploadSourcePrepared(params: {
  sourceMeta: { name: string; size: number; lastModified: number };
  payload: Blob;
  audioPayload?: Blob;
  sourceKind: "VIDEO" | "AUDIO";
  durationSeconds?: number;
  chunkSize?: number;
  concurrency?: number;
  onSourceInit?: (source: PreparedUploadSource) => void;
  onLifecycleLog?: (entry: { stage: string; level: "info" | "warn" | "error" | "ok"; message: string }) => void;
  onProgress?: (progress: {
    sourceId: string;
    received: number;
    total: number;
    percent: number;
    retrying?: boolean;
  }) => void;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
  getCsrfToken?: () => Promise<string>;
}): Promise<PreparedUploadSource> {
  const fetchFn = params.fetchImpl ?? fetch;
  const sleep = params.sleepImpl ?? defaultSleep;
  const total = params.payload.size;
  const putNetworkErrSafeStatus = (detail: string): number | null => {
    const match = detail.match(/\bHTTP\s+(\d{3})\b/i);
    return match ? Number(match[1]) : null;
  };

  const csrfToken = async (): Promise<string> => {
    if (params.signal?.aborted) throw new DOMException("Upload aborted", "AbortError");
    if (params.getCsrfToken) {
      const token = await params.getCsrfToken();
      if (params.signal?.aborted) throw new DOMException("Upload aborted", "AbortError");
      return token;
    }
    const existing = readCookieFromDocument(CSRF_COOKIE);
    if (existing && existing.length >= 16) return existing;
    const meRes = await fetchFn("/api/auth/me", { cache: "no-store", signal: params.signal });
    const meJson = (await meRes.json().catch(() => ({}))) as { csrf?: string };
    return meJson.csrf ?? readCookieFromDocument(CSRF_COOKIE) ?? "";
  };

  const uploadAudioSidecar = async (source: PreparedUploadSource): Promise<PreparedUploadSource> => {
    if (!params.audioPayload || source.sourceKind !== "VIDEO") return source;
    const token = await csrfToken();
    const sidecarRes = await fetchFn(`/api/sources/upload/${encodeURIComponent(source.sourceId)}/audio`, {
      method: "POST",
      signal: params.signal,
      headers: { "Content-Type": params.audioPayload.type || "audio/wav", [CSRF_HEADER]: token },
      body: params.audioPayload,
    });
    const sidecarJson = (await sidecarRes.json().catch(() => ({}))) as {
      code?: string;
      error?: string;
    };
    if (!sidecarRes.ok) {
      throw new UploadClientError(
        sidecarJson.code ?? "UPLOAD_INCOMPLETE",
        sidecarJson.error ?? "Could not upload the browser-extracted audio track.",
        sidecarRes.status,
      );
    }
    params.onLifecycleLog?.({
      stage: "audio-sidecar",
      level: "ok",
      message: `Uploaded browser-extracted audio (${params.audioPayload.size} bytes) for sourceId=${source.sourceId}.`,
    });
    return source;
  };

  const csrf = await csrfToken();
  const contentType = inferUploadContentType(
    params.sourceMeta.name,
    params.payload.type,
    params.sourceKind,
  );
  const uploadName = params.sourceKind === "AUDIO"
    ? `${params.sourceMeta.name.replace(/\.[^.]*$/, "")}${audioUploadExtension(contentType)}`
    : params.sourceMeta.name;

  // Try direct browser-to-R2 presigned PUT first when R2 is enabled.
  // Falls back cleanly to chunked server upload when STORAGE_DRIVER !== "r2" or direct R2 PUT is unavailable.
  let forceNewChunkSession = false;
  const presignRes = await fetchFn("/api/sources/upload/presign", {
    method: "POST",
    signal: params.signal,
    headers: {
      "Content-Type": "application/json",
      [CSRF_HEADER]: csrf,
    },
    body: JSON.stringify({
      fileName: uploadName,
      size: total,
      contentType,
      lastModified: params.sourceMeta.lastModified,
      sourceKind: params.sourceKind,
      durationSeconds: params.durationSeconds,
    }),
  }).catch((err) => {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    if (err instanceof Error && err.name === "AbortError") throw err;
    return null;
  });

  if (presignRes && presignRes.status !== 404 && presignRes.status !== 501) {
    const presignJson = (await presignRes.json().catch(() => ({}))) as {
      directUpload?: boolean;
      alreadyReady?: boolean;
      source?: PreparedUploadSource;
      uploadUrl?: string | null;
      headers?: Record<string, string>;
      completeUrl?: string;
      code?: string;
      error?: string;
      details?: Record<string, unknown>;
    };

    if (!presignRes.ok) {
      throw new UploadClientError(
        presignJson.code ?? "INTERNAL",
        presignJson.error ?? "Failed to prepare file upload.",
        presignRes.status,
        presignJson.details,
      );
    }

    if (presignJson.directUpload && presignJson.source) {
      const presignedSource = presignJson.source;
      params.onSourceInit?.(presignedSource);
      params.onLifecycleLog?.({
        stage: "upload",
        level: "info",
        message: `Upload initialized: sourceId=${presignedSource.sourceId}, totalBytes=${total}, chunks=1 (direct R2).`,
      });

      if (presignJson.alreadyReady || presignedSource.status === "READY") {
        params.onProgress?.({
          sourceId: presignedSource.sourceId,
          received: total,
          total,
          percent: 100,
        });
        return await uploadAudioSidecar(presignedSource);
      }

      if (presignJson.uploadUrl) {
        params.onProgress?.({
          sourceId: presignedSource.sourceId,
          received: 0,
          total,
          percent: 0,
        });

        const putContentType = presignJson.headers?.["Content-Type"] ?? contentType;
        let putSucceeded = false;
        let directTransportFailed = false;
        let directFailureDetail = "unknown direct PUT failure";

        // Direct transfer should fail over promptly; a network/CORS error is not helped by retries.
        for (let attempt = 0; attempt <= 1; attempt += 1) {
          if (params.signal?.aborted) {
            throw new DOMException("Upload aborted", "AbortError");
          }
          let putStatus = 0;
          let putNetworkErr: unknown = null;

          try {
            if (params.fetchImpl || typeof XMLHttpRequest === "undefined") {
              const putRes = await fetchFn(presignJson.uploadUrl, {
                method: "PUT",
                signal: params.signal,
                headers: putContentType ? { "Content-Type": putContentType } : undefined,
                body: params.payload,
              });
              putStatus = putRes.status;
              if (!putRes.ok) {
                const responseDetail = await putRes.text().catch(() => "");
                directFailureDetail = `HTTP ${putRes.status} ${putRes.statusText}${responseDetail ? `: ${responseDetail.slice(0, 240)}` : ""}`;
              }
              if (putRes.ok) {
                params.onProgress?.({
                  sourceId: presignedSource.sourceId,
                  received: total,
                  total,
                  percent: 100,
                });
              }
            } else {
              const xhrRes = await putPresignedBlobWithXhr({
                url: presignJson.uploadUrl,
                contentType: putContentType,
                payload: params.payload,
                signal: params.signal,
                onProgress: (loadedBytes) => {
                  const clamped = Math.min(total, Math.max(0, loadedBytes));
                  params.onProgress?.({
                    sourceId: presignedSource.sourceId,
                    received: clamped,
                    total,
                    percent: total > 0 ? Math.min(99, Math.round((clamped / total) * 100)) : 0,
                  });
                },
              });
              putStatus = xhrRes.status;
              if (putStatus < 200 || putStatus >= 300) {
                directFailureDetail = `HTTP ${putStatus || "unavailable"}; XHR direct PUT returned a non-success status`;
              }
            }
          } catch (err) {
            if (err instanceof DOMException && err.name === "AbortError") throw err;
            if (err instanceof Error && err.name === "AbortError") throw err;
            putNetworkErr = err;
            directFailureDetail = `network/CORS error: ${err instanceof Error ? err.message : String(err)}`;
          }

          if (putNetworkErr === null && putStatus >= 200 && putStatus < 300) {
            putSucceeded = true;
            break;
          }

          const transientPut =
            putNetworkErr === null && (putStatus >= 500 || putStatus === 408 || putStatus === 429);
          if (transientPut && attempt < 1) {
            params.onProgress?.({
              sourceId: presignedSource.sourceId,
              received: 0,
              total,
              percent: 0,
              retrying: true,
            });
            await sleep(500);
            continue;
          }

          directTransportFailed = true;
          break;
        }

        if (putSucceeded) {
          const completeCsrf = await csrfToken();
          const completeEndpoint =
            presignJson.completeUrl ??
            `/api/sources/upload/${encodeURIComponent(presignedSource.sourceId)}/complete`;
          params.onLifecycleLog?.({ stage: "upload-complete", level: "info", message: `POST ${completeEndpoint} started for sourceId=${presignedSource.sourceId}.` });
          const completeRes = await fetchFn(completeEndpoint, {
            method: "POST",
            signal: params.signal,
            headers: {
              "Content-Type": "application/json",
              [CSRF_HEADER]: completeCsrf,
            },
            body: JSON.stringify({}),
          });
          const completeJson = (await completeRes.json().catch(() => ({}))) as {
            source?: PreparedUploadSource;
            code?: string;
            error?: string;
            details?: Record<string, unknown>;
          };
          params.onLifecycleLog?.({
            stage: "upload-complete",
            level: completeRes.ok ? "ok" : "error",
            message: `POST ${completeEndpoint} returned HTTP ${completeRes.status}${!completeRes.ok ? `: ${JSON.stringify(completeJson)}` : "."}`,
          });
          if (!completeRes.ok || !completeJson.source) {
            throw new UploadClientError(
              completeJson.code ?? "UPLOAD_INCOMPLETE",
              completeJson.error ?? "Failed to verify uploaded file.",
              completeRes.status,
              completeJson.details,
            );
          }
          params.onProgress?.({
            sourceId: completeJson.source.sourceId,
            received: total,
            total,
            percent: 100,
          });
          return await uploadAudioSidecar(completeJson.source);
        }

        if (directTransportFailed) {
          forceNewChunkSession = true;
          const diagnostic = {
            status: putNetworkErrSafeStatus(directFailureDetail),
            detail: directFailureDetail,
            origin: typeof location !== "undefined" ? location.origin : "server/unknown",
            expectedHeaders: putContentType ? { "Content-Type": putContentType } : {},
            hint: directFailureDetail.includes("CORS") || directFailureDetail.includes("network/CORS")
              ? "Check R2 bucket CORS for this preview origin and allow PUT plus the Content-Type header."
              : undefined,
          };
          console.warn("[upload] direct R2 presigned PUT failed; falling back to chunked server upload", diagnostic);
          params.onLifecycleLog?.({
            stage: "upload-direct-fallback",
            level: "warn",
            message: `Direct R2 PUT failed (${diagnostic.detail}); HTTP status=${diagnostic.status ?? "unavailable"}; origin=${diagnostic.origin}; CORS/PUT configuration may be blocking the request. Falling back to server upload.`,
          });
        }
      }
    }
  }

  params.onLifecycleLog?.({ stage: "upload-init", level: "info", message: `POST /api/sources/upload started: name=${uploadName}, totalBytes=${total}.` });
  const initRes = await fetchFn("/api/sources/upload", {
    method: "POST",
    signal: params.signal,
    headers: {
      "Content-Type": "application/json",
      [CSRF_HEADER]: csrf,
    },
    body: JSON.stringify({
      fileName: uploadName,
      size: total,
      lastModified: params.sourceMeta.lastModified,
      sourceKind: params.sourceKind,
      durationSeconds: params.durationSeconds,
      forceNewSession: forceNewChunkSession,
    }),
  });

  const initJson = (await initRes.json().catch(() => ({}))) as {
    source?: PreparedUploadSource;
    chunkSize?: number;
    code?: string;
    error?: string;
    details?: Record<string, unknown>;
  };

  params.onLifecycleLog?.({
    stage: "upload-init",
    level: initRes.ok ? "ok" : "error",
    message: `POST /api/sources/upload returned HTTP ${initRes.status}${!initRes.ok ? `: ${JSON.stringify(initJson)}` : `; sourceId=${initJson.source?.sourceId ?? "unknown"}.`}`,
  });
  if (!initRes.ok || !initJson.source) {
    throw new UploadClientError(
      initJson.code ?? "INTERNAL",
      initJson.error ?? "Failed to start file upload.",
      initRes.status,
      initJson.details,
    );
  }

  let source = initJson.source;
  // Keep the legacy app-proxied fallback below Vercel's 4.5 MB body ceiling.
  // R2 remains the preferred path above; this is the maximum binary chunk size.
  const chunkSize = Math.min(
    params.chunkSize ?? initJson.chunkSize ?? FAST_UPLOAD_CHUNK_SIZE,
    3_670_016,
  );
  const concurrency = Math.max(
    1,
    params.concurrency ?? (params.fetchImpl ? 1 : FAST_UPLOAD_CONCURRENCY),
  );

  let completedBytes = source.receivedBytes ?? 0;
  const inFlightBytes = new Map<number, number>();
  let maxReported = completedBytes;

  const emitProgress = (retrying?: boolean) => {
    let inflight = 0;
    for (const v of inFlightBytes.values()) inflight += v;
    const current = Math.min(total, Math.max(maxReported, completedBytes + inflight));
    maxReported = current;
    params.onProgress?.({
      sourceId: source.sourceId,
      received: current,
      total,
      percent: total > 0 ? Math.min(100, Math.round((current / total) * 100)) : 0,
      retrying,
    });
  };

  params.onSourceInit?.(source);
  emitProgress();

  if (source.status === "READY") {
    return await uploadAudioSidecar(source);
  }

  const initialRanges =
    source.uploadedRanges && source.uploadedRanges.length > 0
      ? source.uploadedRanges
      : completedBytes > 0
        ? ([[0, completedBytes]] as Array<[number, number]>)
        : [];
  const queue = computeMissingChunkParts(total, chunkSize, initialRanges);
  params.onLifecycleLog?.({
    stage: "upload",
    level: "info",
    message: `Upload initialized: sourceId=${source.sourceId}, totalBytes=${total}, chunkSize=${chunkSize}, chunks=${Math.ceil(total / chunkSize)} (remaining=${queue.length}).`,
  });

  // Upload chunk 0 first when starting from scratch so invalid file formats fail fast
  let firstChunk: { start: number; end: number } | undefined;
  if (queue.length > 1 && queue[0]?.start === 0) {
    firstChunk = queue.shift();
  }

  let queueIndex = 0;
  let fatalError: unknown = null;
  let readySource: PreparedUploadSource | null = null;

  const uploadSinglePart = async (part: { start: number; end: number }) => {
    let retries = 0;
    const partSize = part.end - part.start;
    const slice = params.payload.slice(part.start, part.end);

    while (true) {
      if (fatalError) return;
      if (params.signal?.aborted) {
        throw new DOMException("Upload aborted", "AbortError");
      }

      const activeCsrf = await csrfToken();
      const putUrl = `/api/sources/upload/${encodeURIComponent(source.sourceId)}?offset=${part.start}`;

      let status = 0;
      let bodyText = "";
      let networkErr: unknown = null;

      try {
        if (params.fetchImpl || typeof XMLHttpRequest === "undefined") {
          const res = await fetchFn(putUrl, {
            method: "PUT",
            signal: params.signal,
            headers: {
              "Content-Type": "application/octet-stream",
              [CSRF_HEADER]: activeCsrf,
            },
            body: slice,
          });
          status = res.status;
          bodyText = await res.text().catch(() => "");
        } else {
          const res = await uploadChunkWithXhr({
            url: putUrl,
            csrf: activeCsrf,
            chunk: slice,
            signal: params.signal,
            onProgress: (loadedBytes) => {
              inFlightBytes.set(part.start, Math.min(partSize, loadedBytes));
              emitProgress();
            },
          });
          status = res.status;
          bodyText = res.bodyText;
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") throw err;
        if (err instanceof Error && err.name === "AbortError") throw err;
        networkErr = err;
      }

      if (networkErr === null && status >= 200 && status < 300) {
        inFlightBytes.delete(part.start);
        const body = (bodyText ? JSON.parse(bodyText) : {}) as {
          received?: number;
          status?: string;
          source?: PreparedUploadSource;
        };
        if (typeof body.received === "number" && body.received > completedBytes) {
          completedBytes = body.received;
        } else {
          completedBytes = Math.min(total, completedBytes + partSize);
        }
        if (body.source) {
          source = body.source;
          if (body.source.status === "READY") {
            readySource = body.source;
          }
        }
        emitProgress();
        return;
      }

      if (networkErr === null && status === 409) {
        let conflict: { received?: number; code?: string; error?: string } = {};
        try {
          conflict = bodyText ? JSON.parse(bodyText) : {};
        } catch {
          conflict = {};
        }
        if (typeof conflict.received === "number") {
          inFlightBytes.delete(part.start);
          retries += 1;
          if (retries > 6) {
            throw new UploadClientError(
              "UPLOAD_OFFSET_CONFLICT",
              "Upload offset conflict persisted.",
              409,
            );
          }
          emitProgress(true);
          continue;
        }
        throw new UploadClientError(
          conflict.code ?? "JOB_NOT_READY",
          conflict.error ?? "Upload state conflict",
          409,
        );
      }

      const transient =
        networkErr !== null || status >= 500 || status === 408 || status === 429 || status === 0;

      if (!transient) {
        let errJson: { code?: string; error?: string; details?: Record<string, unknown> } = {};
        try {
          errJson = bodyText ? JSON.parse(bodyText) : {};
        } catch {
          errJson = {};
        }
        throw new UploadClientError(
          errJson.code ?? "INTERNAL",
          errJson.error ?? `Upload failed (HTTP ${status})`,
          status,
          errJson.details,
        );
      }

      if (retries >= 6) {
        throw new UploadClientError(
          "UPLOAD_INCOMPLETE",
          "Upload failed after retries.",
          status || 503,
        );
      }

      inFlightBytes.delete(part.start);
      const delayMs = Math.min(8000, 800 * 2 ** retries);
      retries += 1;
      emitProgress(true);
      await sleep(delayMs);
    }
  };

  if (firstChunk) {
    await uploadSinglePart(firstChunk);
  }

  const workerCount = Math.min(concurrency, Math.max(1, queue.length));
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (!fatalError) {
        const idx = queueIndex;
        queueIndex += 1;
        const part = queue[idx];
        if (!part) return;
        try {
          await uploadSinglePart(part);
        } catch (err) {
          fatalError = err;
          return;
        }
      }
    }),
  );

  if (fatalError) {
    throw fatalError;
  }

  if (readySource) {
    return await uploadAudioSidecar(readySource);
  }

  // Final status fetch if last worker completed before source was attached
  const finalRes = await fetchFn(
    `/api/sources/upload/${encodeURIComponent(source.sourceId)}`,
    { cache: "no-store" },
  );
  const finalJson = (await finalRes.json().catch(() => ({}))) as { source?: PreparedUploadSource };
  if (finalRes.ok && finalJson.source?.status === "READY") {
    return await uploadAudioSidecar(finalJson.source);
  }
  throw new UploadClientError("UPLOAD_INCOMPLETE", "Upload did not finalize cleanly.", 500);
}
