import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { ADMIN_UNLIMITED_MAX_LEN_MIN, isUnlimitedAdmin } from "@alice/core/credit";
import { ApiError, toApiErrorBody } from "@alice/core/errors";
import {
  canonicalizeMediaUrl,
  isAllowedSourceUrl,
  sanitizeDiagnosticText,
  type LinkDownloadLogEntry,
} from "@alice/core/upload";
import {
  detectLinkPlatform,
  probeLinkMeta,
  resolvePlatformEnvCookies,
  resolveShortMediaUrl,
} from "@alice/pipeline";
import { requireLocalSoloOrAuth, requireNotMaintenance } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { cloudflareExecutionContext, env, isCloudflareWorkerRuntime } from "@/lib/env";
import { jsonError } from "@/lib/http";
import { startLinkSourceDownload, toPublicSourceRecord } from "@/lib/link-sources";
import {
  MAX_COOKIE_TEXT_BYTES,
  readUserSourceCookies,
} from "@/lib/source-cookies";

export const dynamic = "force-dynamic";

const linkRequestSchema = z.object({
  url: z.string().trim().url().max(2048),
  action: z.enum(["inspect", "download"]).default("download"),
  cookiesText: z.string().max(MAX_COOKIE_TEXT_BYTES).optional(),
  cookieText: z.string().max(MAX_COOKIE_TEXT_BYTES).optional(),
  cookies: z.string().max(MAX_COOKIE_TEXT_BYTES).optional(),
});

export async function POST(request: NextRequest) {
  const logs: LinkDownloadLogEntry[] = [];
  const pushLog = (entry: LinkDownloadLogEntry) => {
    logs.push({
      ts: entry.ts || new Date().toISOString(),
      level: entry.level,
      step: entry.step,
      detail: sanitizeDiagnosticText(entry.detail),
    });
    if (logs.length > 60) {
      logs.splice(0, logs.length - 60);
    }
  };

  try {
    verifyCsrf(request);
    const ctx = await requireLocalSoloOrAuth(request);
    await requireNotMaintenance();

    const parsed = linkRequestSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      throw new ApiError("VALIDATION_FAILED", "Please enter a valid video link URL.");
    }

    const { url, action } = parsed.data;
    if (!isAllowedSourceUrl(url)) {
      pushLog({
        ts: new Date().toISOString(),
        level: "error",
        step: "validate",
        detail: "Rejected URL outside supported video platforms.",
      });
      throw new ApiError(
        "LINK_UNREACHABLE",
        "Could not read that link. Try a YouTube, TikTok, Instagram, Facebook, Bilibili, or RedNote video link.",
      );
    }

    const requestCookiesText =
      (parsed.data.cookiesText ?? parsed.data.cookieText ?? parsed.data.cookies)?.trim() || null;
    const canonicalUrl = canonicalizeMediaUrl(url);
    const e = env();

    if (action === "inspect") {
      const dbCookies = requestCookiesText
        ? null
        : await readUserSourceCookies(ctx.user.id, canonicalUrl).catch(() => null);
      const effectiveCookies =
        requestCookiesText ?? dbCookies ?? resolvePlatformEnvCookies(canonicalUrl).cookiesText;

      const inspectSignal = AbortSignal.timeout(8_000);
      const resolvedUrl = await resolveShortMediaUrl(canonicalUrl, {
        cookiesText: effectiveCookies,
        aiMock: e.AI_MOCK,
        signal: inspectSignal,
        onLog: pushLog,
      }).catch(() => canonicalUrl);

      const meta = await probeLinkMeta({
        url: resolvedUrl,
        cookiesText: effectiveCookies,
        aiMock: e.AI_MOCK,
        signal: inspectSignal,
        onLog: pushLog,
      }).catch(() => ({
        platform: detectLinkPlatform(resolvedUrl),
        title: null,
        durationSeconds: null,
      }));

      return NextResponse.json(
        {
          url: resolvedUrl,
          resolvedUrl,
          originalUrl: url,
          platform: meta.platform,
          title: meta.title,
          durationSeconds: meta.durationSeconds,
          logs,
        },
        { status: 200, headers: { "Cache-Control": "no-store" } },
      );
    }

    // Immediate non-blocking download initiation (<150ms):
    // Short-link expansion, DB cookie resolution, metadata probing & yt-dlp/fallbacks
    // all run asynchronously in background inside startLinkSourceDownload.
    const maxLenMin = isUnlimitedAdmin(ctx.user)
      ? Math.max(ctx.wallet.maxLenMin, ADMIN_UNLIMITED_MAX_LEN_MIN)
      : ctx.wallet.maxLenMin;
    const workerUrl = e.RENDER_WORKER_URL?.trim();
    const workerSecret = e.RENDER_WORKER_SECRET?.trim() || e.WORKER_SHARED_SECRET?.trim();
    if (isCloudflareWorkerRuntime() && workerUrl && !workerSecret) {
      throw new ApiError("INTERNAL", "RENDER_WORKER_SECRET must be configured to delegate media downloads.");
    }
    const record = workerUrl && workerSecret && isCloudflareWorkerRuntime()
      ? await (async () => {
          const response = await fetch(`${workerUrl.replace(/\/$/, "")}/api/internal/render-worker`, {
            method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${workerSecret}` },
            body: JSON.stringify({ task: "link", userId: ctx.user.id, url: canonicalUrl, maxLenMin, cookiesText: requestCookiesText, aiMock: e.AI_MOCK }),
            signal: AbortSignal.timeout(8_000),
          });
          if (!response.ok) throw new ApiError("LINK_UNREACHABLE", "The Render media worker could not accept this link. Try again or upload the media file.");
          return await response.json() as Awaited<ReturnType<typeof startLinkSourceDownload>>;
        })()
      : await startLinkSourceDownload({
          userId: ctx.user.id, url: canonicalUrl, maxLenMin, cookiesText: requestCookiesText, aiMock: e.AI_MOCK,
          waitUntil: cloudflareExecutionContext()?.waitUntil,
        });
    const initialLogs = record.logs ?? [
      {
        ts: new Date().toISOString(),
        level: "info" as const,
        step: "init",
        detail: "Queued extraction...",
      },
    ];

    const pub = toPublicSourceRecord(record);
    return NextResponse.json(
      {
        sourceId: pub.sourceId,
        status: "downloading",
        resolvedUrl: pub.url,
        logs: initialLogs,
        source: {
          ...pub,
          resolvedUrl: pub.url,
          logs: initialLogs,
        },
      },
      { status: 202, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    if (logs.length > 0) {
      const { body, status } = toApiErrorBody(err);
      logs.push({
        ts: new Date().toISOString(),
        level: "error",
        step: "error",
        detail: sanitizeDiagnosticText(body.error),
      });
      return NextResponse.json(
        { ...body, logs },
        { status, headers: { "Cache-Control": "no-store" } },
      );
    }
    return jsonError(err);
  }
}
