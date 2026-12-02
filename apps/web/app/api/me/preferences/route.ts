import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@alice/db";
import { LOCALE_COOKIE, normaliseLocale } from "@alice/core/i18n";
import { DEFAULT_LOOK, lookSchema } from "@alice/core/look";
import {
  AI_ENGINE_PREFERENCES,
  normalizeAiEnginePreference,
} from "@alice/core/ai-gateway";
import {
  isPrismaConnectivityError,
  requireAuth,
  requireLocalSoloOrAuth,
} from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { isLocalSoloModeEnabled } from "@/lib/env";
import { jsonError, parseJson } from "@/lib/http";

export const dynamic = "force-dynamic";

const prefsSchema = z.object({
  locale: z.enum(["my", "en"]).optional(),
  font: z.string().trim().min(1).max(64).optional(),
  voice: z.string().trim().min(1).max(64).optional(),
  quality: z.enum(["720p", "1080p"]).optional(),
  aiProvider: z.enum(AI_ENGINE_PREFERENCES).optional(),
  preferAudio: z.boolean().optional(),
  look: lookSchema.optional(),
});

export async function GET(request: NextRequest) {
  try {
    const ctx = await requireLocalSoloOrAuth(request);
    const dbUser = await prisma.user.findUnique({ where: { id: ctx.user.id } }).catch((err) => {
      if (
        (isLocalSoloModeEnabled() || process.env.NODE_ENV !== "production") &&
        isPrismaConnectivityError(err)
      ) {
        return null;
      }
      throw err;
    });
    const rawPrefs = (dbUser?.prefs ?? ctx.user.prefs ?? {}) as Record<string, unknown>;

    return NextResponse.json(
      {
        prefs: {
          locale: normaliseLocale(dbUser?.locale ?? ctx.user.locale),
          font: typeof rawPrefs.font === "string" ? rawPrefs.font : DEFAULT_LOOK.fontId,
          voice: typeof rawPrefs.voice === "string" ? rawPrefs.voice : "my-nilar",
          quality: rawPrefs.quality === "720p" ? "720p" : "1080p",
          aiProvider: normalizeAiEnginePreference(
            typeof rawPrefs.aiProvider === "string" ? rawPrefs.aiProvider : undefined,
          ),
          preferAudio: typeof rawPrefs.preferAudio === "boolean" ? rawPrefs.preferAudio : true,
          look: lookSchema.safeParse(rawPrefs.look).success
            ? lookSchema.parse(rawPrefs.look)
            : DEFAULT_LOOK,
        },
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}

export async function PUT(request: NextRequest) {
  try {
    verifyCsrf(request);
    const ctx = await requireAuth(request);
    const body = await parseJson(request, prefsSchema);

    const dbUser = await prisma.user.findUnique({ where: { id: ctx.user.id } });
    const currentPrefs = (dbUser?.prefs ?? {}) as Record<string, unknown>;

    const nextLook = body.look ?? (lookSchema.safeParse(currentPrefs.look).success
      ? lookSchema.parse(currentPrefs.look)
      : DEFAULT_LOOK);

    if (body.font) nextLook.fontId = body.font;
    if (body.quality) nextLook.quality = body.quality;

    const nextAiProvider =
      body.aiProvider !== undefined
        ? normalizeAiEnginePreference(body.aiProvider)
        : normalizeAiEnginePreference(
            typeof currentPrefs.aiProvider === "string" ? currentPrefs.aiProvider : undefined,
          );
    const nextPreferAudio =
      body.preferAudio ??
      (typeof currentPrefs.preferAudio === "boolean" ? currentPrefs.preferAudio : true);
    const mergedPrefs = {
      ...currentPrefs,
      font: body.font ?? nextLook.fontId,
      voice: body.voice ?? (typeof currentPrefs.voice === "string" ? currentPrefs.voice : "my-nilar"),
      quality: body.quality ?? nextLook.quality,
      aiProvider: nextAiProvider,
      preferAudio: nextPreferAudio,
      look: nextLook,
    };

    const nextLocale = body.locale ? normaliseLocale(body.locale) : normaliseLocale(ctx.user.locale);

    await prisma.user.update({
      where: { id: ctx.user.id },
      data: {
        locale: nextLocale,
        prefs: mergedPrefs as object,
      },
    });

    const response = NextResponse.json(
      { prefs: { ...mergedPrefs, locale: nextLocale } },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );

    if (body.locale) {
      response.cookies.set(LOCALE_COOKIE, nextLocale, {
        path: "/",
        maxAge: 60 * 60 * 24 * 365,
        sameSite: "lax",
      });
    }

    return response;
  } catch (err) {
    return jsonError(err);
  }
}
