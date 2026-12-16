"use client";

import { type LinkDownloadLogEntry } from "@alice/core/upload";
import { CSRF_COOKIE, CSRF_HEADER } from "@/lib/session";
import { getBrowserDeviceId } from "@/lib/license/device-client";

export type ApiErrorPayload = {
  error: string;
  code: string;
  details?: Record<string, unknown>;
  logs?: LinkDownloadLogEntry[];
  retryAfterMs?: number;
};

export function readBrowserCookie(name: string): string | null {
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

export async function ensureCsrfToken(signal?: AbortSignal): Promise<string> {
  const existing = readBrowserCookie(CSRF_COOKIE);
  if (existing && existing.length >= 16) return existing;
  const res = await fetch("/api/auth/me", { cache: "no-store", signal });
  const data = (await res.json()) as { csrf?: string };
  return data.csrf ?? readBrowserCookie(CSRF_COOKIE) ?? "";
}

function parseRetryAfterMs(value: string | null): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000);
  const at = Date.parse(value);
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : undefined;
}

export async function apiFetch<T>(
  path: string,
  init: RequestInit = {},
 ): Promise<{ ok: true; status: number; data: T } | { ok: false; status: number; error: ApiErrorPayload }> {
  const method = (init.method ?? "GET").toUpperCase();
  const headers = new Headers(init.headers);
  const deviceId = getBrowserDeviceId();
  if (deviceId) headers.set("x-alice-device-id", deviceId);

  try {
    if (method !== "GET" && method !== "HEAD") {
      const csrf = await ensureCsrfToken(init.signal ?? undefined);
      if (csrf) headers.set(CSRF_HEADER, csrf);
      if (init.body && !headers.has("Content-Type") && typeof init.body === "string") {
        headers.set("Content-Type", "application/json");
      }
    }

    const res = await fetch(path, { ...init, headers, cache: "no-store" });
    const json = (await res.json().catch(() => ({}))) as T & Partial<ApiErrorPayload>;
    const retryAfterMs = parseRetryAfterMs(res.headers.get("retry-after"));

    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        error: {
          error: json.error ?? "Request failed",
          code: json.code ?? "INTERNAL",
          details: json.details,
          ...(Array.isArray(json.logs) ? { logs: json.logs } : {}),
          ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
        },
      };
    }
    return { ok: true, status: res.status, data: json as T };
  } catch (err) {
    if (
      (err instanceof DOMException && err.name === "AbortError") ||
      (err instanceof Error && err.name === "AbortError")
    ) {
      return {
        ok: false,
        status: 499,
        error: {
          error: "Request cancelled.",
          code: "ABORTED",
        },
      };
    }
    return {
      ok: false,
      status: 0,
      error: {
        error: err instanceof Error ? err.message : "Network connection lost.",
        code: "NETWORK_ERROR",
      },
    };
  }
}
