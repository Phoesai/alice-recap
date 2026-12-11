import fs from "node:fs/promises";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_APP_PREFERENCES } from "@alice/core/theme";
import { getLocalPreferencesFilePath } from "@/lib/preferences-store";

const dbState = vi.hoisted(() => ({
  sessionUser: null as Record<string, unknown> | null,
  sessionError: null as Error | null,
  lastUserUpdate: null as Record<string, unknown> | null,
}));

vi.mock("@alice/db", () => ({
  prisma: {
    session: {
      findUnique: vi.fn(async () => {
        if (dbState.sessionError) throw dbState.sessionError;
        if (!dbState.sessionUser) return null;
        return {
          id: "sess_preferences_123456789012345678901234",
          expiresAt: new Date(Date.now() + 60_000),
          user: dbState.sessionUser,
        };
      }),
      deleteMany: vi.fn(async () => ({ count: 0 })),
    },
    plan: {
      findUnique: vi.fn(async () => ({ maxLenMin: 60, manualOnly: false, perDay: null })),
    },
    user: {
      findUnique: vi.fn(async () => {
        if (!dbState.sessionUser) return null;
        return {
          id: dbState.sessionUser.id,
          locale: dbState.sessionUser.locale,
          prefs: dbState.sessionUser.prefs,
        };
      }),
      update: vi.fn(async (args: Record<string, unknown>) => {
        dbState.lastUserUpdate = args;
        const data = args.data as Record<string, unknown> | undefined;
        if (dbState.sessionUser && data) {
          if (data.locale !== undefined) dbState.sessionUser.locale = data.locale;
          if (data.prefs && typeof data.prefs === "object") {
            dbState.sessionUser.prefs = data.prefs as Record<string, unknown>;
          }
        }
        return { id: "user_preferences_1" };
      }),
    },
  },
}));

import { GET, PATCH } from "@/app/api/preferences/route";
import {
  GET as getStudioPreferences,
  PUT as putStudioPreferences,
} from "@/app/api/me/preferences/route";

const prefsFile = getLocalPreferencesFilePath();
let previousFile: string | null = null;
let previousLocalSolo: string | undefined;

function makeRequest(method: "GET" | "PATCH", body?: unknown, sessionId?: string) {
  const csrf = "csrf_preferences_test_token_1234567890";
  const cookies = [`alice_csrf=${csrf}`];
  if (sessionId) cookies.push(`alice_session=${sessionId}`);
  return new NextRequest("http://localhost:3000/api/preferences", {
    method,
    headers: {
      cookie: cookies.join("; "),
      ...(method === "PATCH"
        ? { "content-type": "application/json", "x-csrf-token": csrf }
        : {}),
    },
    ...(method === "PATCH" ? { body: JSON.stringify(body) } : {}),
  });
}

function makeStudioPreferenceRequest(method: "GET" | "PUT", body?: unknown, sessionId?: string) {
  const csrf = "csrf_studio_preferences_test_token_1234567890";
  const cookies = [`alice_csrf=${csrf}`];
  if (sessionId) cookies.push(`alice_session=${sessionId}`);
  return new NextRequest("http://localhost:3000/api/me/preferences", {
    method,
    headers: {
      cookie: cookies.join("; "),
      ...(method === "PUT"
        ? { "content-type": "application/json", "x-csrf-token": csrf }
        : {}),
    },
    ...(method === "PUT" ? { body: JSON.stringify(body) } : {}),
  });
}

describe("Preference API endpoints", () => {
  beforeEach(async () => {
    previousLocalSolo = process.env.LOCAL_SOLO_MODE;
    try {
      previousFile = await fs.readFile(prefsFile, "utf8");
    } catch {
      previousFile = null;
    }
    await fs.rm(prefsFile, { force: true });
    process.env.LOCAL_SOLO_MODE = "false";
    dbState.sessionUser = null;
    dbState.sessionError = null;
    dbState.lastUserUpdate = null;
  });

  afterEach(async () => {
    if (previousLocalSolo === undefined) delete process.env.LOCAL_SOLO_MODE;
    else process.env.LOCAL_SOLO_MODE = previousLocalSolo;
    if (previousFile === null) {
      await fs.rm(prefsFile, { force: true });
    } else {
      await fs.mkdir(path.dirname(prefsFile), { recursive: true });
      await fs.writeFile(prefsFile, previousFile, "utf8");
    }
  });

  it("returns a successful default preference payload for anonymous visitors", async () => {
    const res = await GET(makeRequest("GET"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.source).toBe("anonymous");
    expect(body.preferences).toEqual(DEFAULT_APP_PREFERENCES);
  });

  it("returns default preferences instead of failing when Prisma is uninitialized", async () => {
    dbState.sessionError = Object.assign(
      new Error("Prisma Client could not locate the Query Engine"),
      { name: "PrismaClientInitializationError" },
    );

    const testEnv = process.env as Record<string, string | undefined>;
    const previousNodeEnv = testEnv.NODE_ENV;
    testEnv.NODE_ENV = "production";
    let res: Response;
    try {
      res = await GET(makeRequest("GET", undefined, "sess_preferences_123456789012345678901234"));
    } finally {
      if (previousNodeEnv === undefined) delete testEnv.NODE_ENV;
      else testEnv.NODE_ENV = previousNodeEnv;
    }
    expect(res!.status).toBe(200);
    expect(await res!.json()).toMatchObject({
      preferences: DEFAULT_APP_PREFERENCES,
      source: "anonymous",
      persisted: false,
    });
  });

  it("reads and persists LOCAL_SOLO_MODE preferences in .storage/local-preferences.json", async () => {
    process.env.LOCAL_SOLO_MODE = "true";
    const getBefore = await GET(makeRequest("GET"));
    expect(getBefore.status).toBe(200);
    expect((await getBefore.json()).preferences).toEqual(DEFAULT_APP_PREFERENCES);

    const patch = await PATCH(
      makeRequest("PATCH", {
        brandTheme: "urban-chic",
        language: "en",
        aiProvider: "groq",
      }),
    );
    expect(patch.status).toBe(200);
    const saved = await patch.json();
    expect(saved.source).toBe("local");
    expect(saved.persisted).toBe(true);
    expect(saved.preferences).toEqual({
      brandTheme: "urban-chic",
      language: "en",
      aiProvider: "groq",
    });

    const diskValue = JSON.parse(await fs.readFile(prefsFile, "utf8"));
    expect(diskValue).toEqual(saved.preferences);
    const getAfter = await GET(makeRequest("GET"));
    expect((await getAfter.json()).preferences).toEqual(saved.preferences);
  });

  it("reads and merges preferences for an authenticated Prisma user without dropping other prefs", async () => {
    process.env.LOCAL_SOLO_MODE = "false";
    dbState.sessionUser = {
      id: "user_preferences_1",
      email: "prefs@example.com",
      name: "Prefs User",
      avatarUrl: null,
      role: "USER",
      planId: "free",
      credits: 12,
      beta: false,
      locale: "my",
      emailVerified: null,
      prefs: { voice: "my-nilar", brandTheme: "urban-chic", colorMode: "dark", aiProvider: "groq" },
      banned: false,
    };
    const sessionId = "sess_preferences_123456789012345678901234";

    const getRes = await GET(makeRequest("GET", undefined, sessionId));
    expect(getRes.status).toBe(200);
    const current = await getRes.json();
    expect(current.source).toBe("user");
    expect(current.preferences).toEqual({
      brandTheme: "urban-chic",
      language: "my",
      aiProvider: "groq",
    });

    const patchRes = await PATCH(
      makeRequest("PATCH", { brandTheme: "midnight-crimson", language: "en" }, sessionId),
    );
    expect(patchRes.status).toBe(200);
    const updated = await patchRes.json();
    expect(updated.source).toBe("user");
    expect(updated.preferences).toEqual({
      brandTheme: "midnight-crimson",
      language: "en",
      aiProvider: "groq",
    });

    const write = dbState.lastUserUpdate as {
      where?: { id?: string };
      data?: { locale?: string; prefs?: Record<string, unknown> };
    } | null;
    expect(write?.where?.id).toBe("user_preferences_1");
    expect(write?.data?.locale).toBe("en");
    expect(write?.data?.prefs?.voice).toBe("my-nilar");
    expect(write?.data?.prefs?.brandTheme).toBe("midnight-crimson");
    expect(write?.data?.prefs).not.toHaveProperty("colorMode");
  });

  it("round-trips saved Studio AI-provider and audio preferences", async () => {
    process.env.LOCAL_SOLO_MODE = "false";
    dbState.sessionUser = {
      id: "user_preferences_1",
      email: "prefs@example.com",
      name: "Prefs User",
      avatarUrl: null,
      role: "USER",
      planId: "free",
      credits: 12,
      beta: false,
      locale: "en",
      emailVerified: null,
      prefs: { aiProvider: "groq", preferAudio: true, voice: "my-nilar", keepNamesText: "Alice" },
      banned: false,
    };
    const sessionId = "sess_preferences_123456789012345678901234";

    const before = await getStudioPreferences(makeStudioPreferenceRequest("GET", undefined, sessionId));
    expect(before.status).toBe(200);
    expect((await before.json()).prefs).toMatchObject({ aiProvider: "groq", preferAudio: true });

    const put = await putStudioPreferences(
      makeStudioPreferenceRequest("PUT", { aiProvider: "openrouter", preferAudio: false }, sessionId),
    );
    expect(put.status).toBe(200);
    expect((await put.json()).prefs).toMatchObject({ aiProvider: "openrouter", preferAudio: false });

    const write = dbState.lastUserUpdate as {
      where?: { id?: string };
      data?: { prefs?: Record<string, unknown> };
    } | null;
    expect(write?.where?.id).toBe("user_preferences_1");
    expect(write?.data?.prefs?.aiProvider).toBe("openrouter");
    expect(write?.data?.prefs?.preferAudio).toBe(false);
    expect(write?.data?.prefs?.keepNamesText).toBe("Alice");

    const after = await getStudioPreferences(makeStudioPreferenceRequest("GET", undefined, sessionId));
    expect((await after.json()).prefs).toMatchObject({ aiProvider: "openrouter", preferAudio: false });
  });
});
