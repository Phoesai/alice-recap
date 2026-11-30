import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { ApiError } from "@alice/core/errors";
import { MEDIA_COOKIE_PLATFORMS, type MediaCookiePlatform } from "@alice/core/upload";
import { requireLocalSoloOrAuth, requireNotMaintenance } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { jsonError } from "@/lib/http";
import {
  clearUserSourceCookies,
  hasUserSourceCookies,
  MAX_COOKIE_TEXT_BYTES,
  saveUserSourceCookies,
} from "@/lib/source-cookies";

export const dynamic = "force-dynamic";

const platformInputSchema = z.enum(["auto", ...MEDIA_COOKIE_PLATFORMS]);
const deletePlatformSchema = z.enum(["all", ...MEDIA_COOKIE_PLATFORMS]);

const cookieJsonSchema = z
  .object({
    platform: platformInputSchema.optional().default("auto"),
    cookieText: z.string().max(MAX_COOKIE_TEXT_BYTES).optional(),
    cookiesText: z.string().max(MAX_COOKIE_TEXT_BYTES).optional(),
    persist: z.boolean().optional(),
    savePermanently: z.boolean().optional(),
  })
  .refine((d) => typeof d.cookieText === "string" || typeof d.cookiesText === "string", {
    message: "cookieText or cookiesText is required.",
  });

export async function GET(request: NextRequest) {
  try {
    const ctx = await requireLocalSoloOrAuth(request);
    const status = await hasUserSourceCookies(ctx.user.id);
    return NextResponse.json(status, {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    verifyCsrf(request);
    const ctx = await requireLocalSoloOrAuth(request);
    await requireNotMaintenance();

    const contentType = request.headers.get("content-type") ?? "";
    let rawCookies = "";
    let platform: "auto" | MediaCookiePlatform = "auto";
    let persist = true;

    if (contentType.includes("multipart/form-data")) {
      const form = await request.formData().catch(() => null);
      if (!form) {
        throw new ApiError("VALIDATION_FAILED", "Expected multipart/form-data.");
      }
      const file = form.get("file");
      const textField = form.get("cookieText") ?? form.get("cookiesText");
      const platformField = form.get("platform");
      const persistField = form.get("persist") ?? form.get("savePermanently");

      if (typeof platformField === "string" && platformField.trim()) {
        const pParsed = platformInputSchema.safeParse(platformField.trim());
        if (!pParsed.success) {
          throw new ApiError("VALIDATION_FAILED", "Invalid cookie platform.");
        }
        platform = pParsed.data;
      }
      if (typeof persistField === "string") {
        persist = persistField !== "false" && persistField !== "0";
      }

      if (file instanceof File) {
        if (file.size <= 0 || file.size > MAX_COOKIE_TEXT_BYTES) {
          throw new ApiError("VALIDATION_FAILED", "cookies.txt file must be under 64 KB.");
        }
        rawCookies = await file.text();
      } else if (typeof textField === "string") {
        rawCookies = textField;
      } else {
        throw new ApiError("VALIDATION_FAILED", "No cookie data provided.");
      }
    } else {
      const parsed = cookieJsonSchema.safeParse(await request.json().catch(() => null));
      if (!parsed.success) {
        throw new ApiError("VALIDATION_FAILED", "Invalid cookie payload.");
      }
      rawCookies = parsed.data.cookieText ?? parsed.data.cookiesText ?? "";
      platform = parsed.data.platform;
      persist = parsed.data.persist ?? parsed.data.savePermanently ?? true;
    }

    const result = await saveUserSourceCookies(ctx.user.id, rawCookies, {
      platform,
      persist,
    });
    return NextResponse.json(result, {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    return jsonError(err);
  }
}

export async function DELETE(request: NextRequest) {
  try {
    verifyCsrf(request);
    const ctx = await requireLocalSoloOrAuth(request);

    const queryPlatform = request.nextUrl.searchParams.get("platform");
    let rawPlatform: string | null = queryPlatform;
    if (!rawPlatform) {
      const body = (await request.json().catch(() => null)) as { platform?: string } | null;
      if (typeof body?.platform === "string") rawPlatform = body.platform;
    }

    let target: "all" | MediaCookiePlatform = "all";
    if (rawPlatform?.trim()) {
      const parsed = deletePlatformSchema.safeParse(rawPlatform.trim());
      if (!parsed.success) {
        throw new ApiError("VALIDATION_FAILED", "Invalid cookie platform.");
      }
      target = parsed.data;
    }

    await clearUserSourceCookies(ctx.user.id, target);
    const status = await hasUserSourceCookies(ctx.user.id);
    return NextResponse.json(status, {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    return jsonError(err);
  }
}
