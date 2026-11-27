import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { ApiError } from "@alice/core/errors";
import { requireAuth, requireNotMaintenance } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { jsonError } from "@/lib/http";
import {
  clearUserSourceCookies,
  hasUserSourceCookies,
  MAX_COOKIE_TEXT_BYTES,
  saveUserSourceCookies,
} from "@/lib/source-cookies";

export const dynamic = "force-dynamic";

const cookieJsonSchema = z.object({
  cookiesText: z.string().max(MAX_COOKIE_TEXT_BYTES),
});

export async function GET(request: NextRequest) {
  try {
    const ctx = await requireAuth(request);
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
    const ctx = await requireAuth(request);
    await requireNotMaintenance();

    const contentType = request.headers.get("content-type") ?? "";
    let rawCookies = "";

    if (contentType.includes("multipart/form-data")) {
      const form = await request.formData().catch(() => null);
      if (!form) {
        throw new ApiError("VALIDATION_FAILED", "Expected multipart/form-data.");
      }
      const file = form.get("file");
      const textField = form.get("cookiesText");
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
      rawCookies = parsed.data.cookiesText;
    }

    const result = await saveUserSourceCookies(ctx.user.id, rawCookies);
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
    const ctx = await requireAuth(request);
    await clearUserSourceCookies(ctx.user.id);
    return NextResponse.json(
      { hasCookies: false, updatedAt: null },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}
