import type { Look } from "@alice/core/look";
import { CHUNK_SIZE } from "@alice/core/upload";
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

export function buildResumeKey(file: { name: string; size: number; lastModified: number }): string {
  return `alice_upl:${file.name}:${file.size}:${file.lastModified}`;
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
    mode: "AI" | "PRO" | "SUBTITLE" | "MANUAL";
    sourceKind: "VIDEO" | "AUDIO";
    sourceName: string;
    sourceSeconds?: number;
    lang: "my" | "th" | "en";
    voiceId?: string;
    fontId?: string;
    look?: Look;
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

export async function uploadResumable(params: ResumableUploadParams): Promise<{
  jobId: string;
  status: string;
  received: number;
}> {
  const fetchFn = params.fetchImpl ?? fetch;
  const store = params.storageImpl ?? (typeof localStorage !== "undefined" ? localStorage : null);
  const sleep = params.sleepImpl ?? defaultSleep;
  const chunkSize = params.chunkSize ?? CHUNK_SIZE;
  const resumeKey = buildResumeKey(params.sourceMeta);

  const csrfToken = async (): Promise<string> => {
    if (params.getCsrfToken) return params.getCsrfToken();
    const existing = readCookieFromDocument(CSRF_COOKIE);
    if (existing && existing.length >= 16) return existing;
    const meRes = await fetchFn("/api/auth/me", { cache: "no-store" });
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
      const state = (await checkRes.json()) as { received: number; status: string };
      if (state.status === "AWAITING_VIDEO") {
        received = Number(state.received) || 0;
      } else if (state.status === "QUEUED") {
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

  let retries = 0;

  while (received < total) {
    if (params.signal?.aborted) {
      throw new DOMException("Upload aborted", "AbortError");
    }

    const end = Math.min(total, received + chunkSize);
    const slice = params.payload.slice(received, end);

    let res: Response | null = null;
    let networkErr: unknown = null;

    try {
      const csrf = await csrfToken();
      res = await fetchFn(
        `/api/jobs/${encodeURIComponent(jobId)}/source?offset=${received}`,
        {
          method: "PUT",
          headers: {
            "Content-Type": "application/octet-stream",
            [CSRF_HEADER]: csrf,
          },
          body: slice,
          signal: params.signal,
        },
      );
    } catch (err) {
      if (params.signal?.aborted) throw err;
      networkErr = err;
    }

    if (res && res.ok) {
      const body = (await res.json()) as { received: number };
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

    if (res && res.status === 409) {
      const conflict = (await res.json().catch(() => ({}))) as {
        received?: number;
        code?: string;
        error?: string;
      };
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
      networkErr !== null ||
      (res !== null && (res.status >= 500 || res.status === 408 || res.status === 429));

    if (!transient && res !== null) {
      const errJson = (await res.json().catch(() => ({}))) as {
        code?: string;
        error?: string;
        details?: Record<string, unknown>;
      };
      throw new UploadClientError(
        errJson.code ?? "INTERNAL",
        errJson.error ?? "Upload failed",
        res.status,
        errJson.details,
      );
    }

    if (retries >= 6) {
      throw new UploadClientError("UPLOAD_INCOMPLETE", "Upload failed after retries.", res?.status ?? 503);
    }

    const delayMs = Math.min(8000, 800 * 2 ** retries);
    retries += 1;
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
