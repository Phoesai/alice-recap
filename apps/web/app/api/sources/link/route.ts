import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { ADMIN_UNLIMITED_MAX_LEN_MIN, isUnlimitedAdmin } from "@alice/core/credit";
import { ApiError } from "@alice/core/errors";
import { isAllowedSourceUrl } from "@alice/core/upload";
import { probeLinkMeta, resolveShortMediaUrl } from "@alice/pipeline";
import { requireAuth, requireNotMaintenance } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { env } from "@/lib/env";
import { jsonError } from "@/lib/http";
import { startLinkSourceDownload } from "@/lib/link-sources";
import {
  MAX_COOKIE_TEXT_BYTES,
  readUserSourceCookies,
  saveUserSourceCookies,
} from "@/lib/source-cookies";

export const dynamic = "force-dynamic";

const linkRequestSchema = z.object({
  url: z.string().trim().url().max(2048),
  action: z.enum(["inspect", "download"]).default("download"),
  cookiesText: z.string().max(MAX_COOKIE_TEXT_BYTES).optional(),
});

export async function POST(request: NextRequest) {
  try {
    verifyCsrf(request);
    const ctx = await requireAuth(request);
    await requireNotMaintenance();

    const parsed = linkRequestSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      throw new ApiError("VALIDATION_FAILED", "Please enter a valid video link URL.");
    }

    const { url, action, cookiesText } = parsed.data;
    if (!isAllowedSourceUrl(url)) {
      throw new ApiError(
        "LINK_UNREACHABLE",
        "Could not read that link. Try a YouTube, TikTok, Instagram, Facebook, Bilibili, or RedNote video link.",
      );
    }

    const inlineCookies = cookiesText?.trim();
    if (inlineCookies) {
      await saveUserSourceCookies(ctx.user.id, inlineCookies);
    }
    const effectiveCookies =
      inlineCookies || (await readUserSourceCookies(ctx.user.id).catch(() => null));

    const e = env();
    const resolvedUrl = await resolveShortMediaUrl(url, {
      cookiesText: effectiveCookies,
      aiMock: e.AI_MOCK,
    });

    if (action === "inspect") {
      const meta = await probeLinkMeta({
        url: resolvedUrl,
        cookiesText: effectiveCookies,
        aiMock: e.AI_MOCK,
      });
      return NextResponse.json(
        {
          url: resolvedUrl,
          resolvedUrl,
          originalUrl: url,
          platform: meta.platform,
          title: meta.title,
          durationSeconds: meta.durationSeconds,
        },
        { status: 200, headers: { "Cache-Control": "no-store" } },
      );
    }

    const maxLenMin = isUnlimitedAdmin(ctx.user)
      ? Math.max(ctx.wallet.maxLenMin, ADMIN_UNLIMITED_MAX_LEN_MIN)
      : ctx.wallet.maxLenMin;
    const record = await startLinkSourceDownload({
      userId: ctx.user.id,
      url: resolvedUrl,
      maxLenMin,
      cookiesText: effectiveCookies,
      aiMock: e.AI_MOCK,
    });

    return NextResponse.json(
      {
        resolvedUrl: record.url,
        source: {
          sourceId: record.sourceId,
          status: record.status,
          platform: record.platform,
          title: record.title,
          url: record.url,
          resolvedUrl: record.url,
          durationSeconds: record.durationSeconds,
          bytes: record.bytes,
          format: record.format,
          errorCode: record.errorCode,
          errorMessage: record.errorMessage,
        },
      },
      { status: 202, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}
