import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@alice/db";
import {
  DEFAULT_APP_PREFERENCES,
  mergeAppPreferences,
  normalizeAppPreferences,
  type AppPreferences,
} from "@alice/core/theme";
import { getAuthContext, isPrismaConnectivityError, LOCAL_SOLO_USER_ID } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { isLocalSoloModeEnabled } from "@/lib/env";
import { jsonError, parseJson } from "@/lib/http";
import { readLocalPreferences, writeLocalPreferences } from "@/lib/preferences-store";

export const dynamic = "force-dynamic";

const preferencesPatchSchema = z
  .object({
    brandTheme: z.enum(["midnight-crimson", "obsidian-gold", "urban-chic", "coral-cream"]).optional(),
    language: z.enum(["my", "en"]).optional(),
    aiProvider: z.enum(["auto", "gemini", "groq", "openrouter"]).optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, "At least one preference is required.");

type PreferencesSource = "user" | "local" | "anonymous";

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function response(preferences: AppPreferences, source: PreferencesSource, persisted: boolean) {
  return NextResponse.json(
    { preferences, source, persisted },
    { status: 200, headers: { "Cache-Control": "no-store" } },
  );
}

async function readRequestPreferences(request: NextRequest): Promise<{
  preferences: AppPreferences;
  source: PreferencesSource;
  userId?: string;
  rawPrefs?: Record<string, unknown>;
}> {
  if (isLocalSoloModeEnabled()) {
    return { preferences: await readLocalPreferences(), source: "local" };
  }

  try {
    const ctx = await getAuthContext(request);
    if (!ctx) return { preferences: { ...DEFAULT_APP_PREFERENCES }, source: "anonymous" };

    if (ctx.user.id === LOCAL_SOLO_USER_ID) {
      return { preferences: await readLocalPreferences(), source: "local" };
    }

    const rawPrefs = asRecord(ctx.user.prefs);
    return {
      preferences: normalizeAppPreferences(
        { ...rawPrefs, language: ctx.user.locale },
        DEFAULT_APP_PREFERENCES,
      ),
      source: "user",
      userId: ctx.user.id,
      rawPrefs,
    };
  } catch (err) {
    // Preferences are cosmetic and must remain usable during a temporary DB outage
    // or when the serverless Prisma client cannot initialize. Keep the API response
    // successful with defaults, but leave a low-noise breadcrumb for unexpected faults.
    if (!isPrismaConnectivityError(err)) {
      console.warn("[preferences] Read failed; falling back to default preferences.");
    }
    return { preferences: { ...DEFAULT_APP_PREFERENCES }, source: "anonymous" };
  }
}

export async function GET(request: NextRequest) {
  try {
    const result = await readRequestPreferences(request);
    return response(result.preferences, result.source, result.source !== "anonymous");
  } catch {
    return response({ ...DEFAULT_APP_PREFERENCES }, "anonymous", false);
  }
}

export async function PATCH(request: NextRequest) {
  try {
    verifyCsrf(request);
    const patch = await parseJson(request, preferencesPatchSchema);

    if (isLocalSoloModeEnabled()) {
      const current = await readLocalPreferences();
      const preferences = mergeAppPreferences(current, patch);
      await writeLocalPreferences(preferences);
      return response(preferences, "local", true);
    }

    const currentResult = await readRequestPreferences(request);
    const preferences = mergeAppPreferences(currentResult.preferences, patch);

    if (currentResult.source === "local") {
      await writeLocalPreferences(preferences);
      return response(preferences, "local", true);
    }

    if (currentResult.source !== "user" || !currentResult.userId) {
      // Anonymous visitors still get localStorage persistence in the ThemeProvider;
      // this endpoint deliberately stays successful instead of forcing sign-in.
      return response(preferences, "anonymous", false);
    }

    const mergedPrefs: Record<string, unknown> = {
      ...(currentResult.rawPrefs ?? {}),
      ...preferences,
    };
    // Drop the retired independent light/dark preference from existing user records.
    delete mergedPrefs.colorMode;
    try {
      await prisma.user.update({
        where: { id: currentResult.userId },
        data: { locale: preferences.language, prefs: mergedPrefs as object },
      });
      return response(preferences, "user", true);
    } catch (err) {
      if (!isPrismaConnectivityError(err)) {
        console.warn("[preferences] Could not persist user preferences.");
      }
      return response(preferences, "anonymous", false);
    }
  } catch (err) {
    return jsonError(err);
  }
}
