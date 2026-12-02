import fs from "node:fs/promises";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_APP_PREFERENCES } from "@alice/core/theme";
import { getLocalPreferencesFilePath } from "@/lib/preferences-store";

const dbState = vi.hoisted(() => ({
  sessionUser: null as Record<string, unknown> | null,
  lastUserUpdate: null as Record<string, unknown> | null,
}));

vi.mock("@alice/db", () => ({
  prisma: {
    session: {
      findUnique: vi.fn(async () => {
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
      update: vi.fn(async (args: Record<string, unknown>) => {
        dbState.lastUserUpdate = args;
        return { id: "user_preferences_1" };
      }),
    },
  },
}));

import { GET, PATCH } from "@/app/api/preferences/route";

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

describe("GET/PATCH /api/preferences", () => {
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

  it("reads and persists LOCAL_SOLO_MODE preferences in .storage/local-preferences.json", async () => {
    process.env.LOCAL_SOLO_MODE = "true";
    const getBefore = await GET(makeRequest("GET"));
    expect(getBefore.status).toBe(200);
    expect((await getBefore.json()).preferences).toEqual(DEFAULT_APP_PREFERENCES);

    const patch = await PATCH(
      makeRequest("PATCH", {
        brandTheme: "terracotta-amber",
        colorMode: "light",
        language: "en",
        aiProvider: "groq",
      }),
    );
    expect(patch.status).toBe(200);
    const saved = await patch.json();
    expect(saved.source).toBe("local");
    expect(saved.persisted).toBe(true);
    expect(saved.preferences).toEqual({
      brandTheme: "terracotta-amber",
      colorMode: "light",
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
      prefs: { voice: "my-nilar", brandTheme: "terracotta-amber", aiProvider: "groq" },
      banned: false,
    };
    const sessionId = "sess_preferences_123456789012345678901234";

    const getRes = await GET(makeRequest("GET", undefined, sessionId));
    expect(getRes.status).toBe(200);
    const current = await getRes.json();
    expect(current.source).toBe("user");
    expect(current.preferences).toEqual({
      brandTheme: "terracotta-amber",
      colorMode: "dark",
      language: "my",
      aiProvider: "groq",
    });

    const patchRes = await PATCH(
      makeRequest("PATCH", { colorMode: "light", language: "en" }, sessionId),
    );
    expect(patchRes.status).toBe(200);
    const updated = await patchRes.json();
    expect(updated.source).toBe("user");
    expect(updated.preferences).toEqual({
      brandTheme: "terracotta-amber",
      colorMode: "light",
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
    expect(write?.data?.prefs?.colorMode).toBe("light");
  });
});
