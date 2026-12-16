import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import React from "react";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { hashPassword } from "@alice/core/passwords";

vi.mock("@alice/core/ai-gateway-server", () => ({
  fetchWithPublicDnsPinning: (input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init),
}));

type MockUserRow = {
  id: string;
  email: string;
  name: string | null;
  avatarUrl: string | null;
  passwordHash: string;
  role: "USER" | "ADMIN";
  planId: string;
  credits: number;
  beta: boolean;
  banned: boolean;
  locale: string;
  emailVerified: Date | null;
  prefs: unknown;
};

type MockSessionRow = {
  id: string;
  userId: string;
  ip: string;
  userAgent: string | null;
  expiresAt: Date;
};

const dbState = vi.hoisted(() => ({
  users: new Map<string, MockUserRow>(),
  sessions: new Map<string, MockSessionRow>(),
}));

vi.mock("@alice/db", () => ({
  prisma: {
    user: {
      create: async ({ data }: { data: Partial<MockUserRow> & { email: string; passwordHash: string } }) => {
        const row: MockUserRow = {
          id: `usr_${dbState.users.size + 1}`,
          email: data.email,
          name: data.name ?? null,
          avatarUrl: null,
          passwordHash: data.passwordHash,
          role: data.role ?? "USER",
          planId: data.planId ?? "free",
          credits: data.credits ?? 0,
          beta: false,
          banned: false,
          locale: "my",
          emailVerified: null,
          prefs: {},
        };
        dbState.users.set(row.id, row);
        return row;
      },
    },
    session: {
      create: async ({ data }: { data: MockSessionRow }) => {
        dbState.sessions.set(data.id, data);
        return data;
      },
      findUnique: async ({ where }: { where: { id: string } }) => {
        const sess = dbState.sessions.get(where.id);
        if (!sess) return null;
        const user = dbState.users.get(sess.userId);
        if (!user) return null;
        return { ...sess, user };
      },
      deleteMany: async ({ where }: { where: { id?: string } }) => {
        if (where.id) dbState.sessions.delete(where.id);
        return { count: 1 };
      },
    },
    plan: {
      findUnique: async ({ where }: { where: { id: string } }) => ({
        id: where.id,
        maxLenMin: 10,
        manualOnly: true,
        perDay: 3,
      }),
    },
  },
}));

import { prisma } from "@alice/db";

import { POST as creatorGeneratePOST } from "@/app/api/creator/generate/route";
import { GET as keysGET } from "@/app/api/keys/route";
import { PUT as keyPUT } from "@/app/api/keys/[provider]/route";
import { POST as storyToolGeneratePOST } from "@/app/api/tools/story/generate/route";
import { POST as contentToolGeneratePOST } from "@/app/api/tools/content/generate/route";
import { CreatorStudio } from "@/components/CreatorStudio";
import {
  buildCreatorSystemPrompt,
  buildMockCreatorOutput,
  buildThumbnailHandoffUrl,
  creatorGenerateRequestSchema,
  extractNarrationForStudio,
  formatCreatorMarkdown,
  parseCreatorGeminiJson,
  STORY_STYLE_PRESETS,
  type SocialCreatorOutput,
  type StoryCreatorOutput,
} from "@/lib/creator-prompts";
import { dictionary } from "@/lib/i18n";
import { CSRF_COOKIE, CSRF_HEADER, SESSION_COOKIE } from "@/lib/session";

const webRequire = createRequire(new URL("../package.json", import.meta.url));
const { renderToStaticMarkup } = webRequire("react-dom/server") as typeof import("react-dom/server");

const CSRF = "abcdef0123456789abcdef0123456789";

async function mkUserSession(email: string) {
  const user = await prisma.user.create({
    data: {
      email,
      passwordHash: await hashPassword("Password123!"),
      role: "USER",
      planId: "free",
      credits: 0,
    },
  });
  const sid = createHash("sha256").update(email + Math.random()).digest("hex");
  await prisma.session.create({
    data: {
      id: sid,
      userId: user.id,
      ip: "127.0.0.1",
      userAgent: "vitest",
      expiresAt: new Date(Date.now() + 60_000),
    },
  });
  return {
    user,
    headers: {
      Cookie: `${SESSION_COOKIE}=${sid}; ${CSRF_COOKIE}=${CSRF}`,
      [CSRF_HEADER]: CSRF,
    },
  };
}

describe("Story & Content Prompt Maker (/creator)", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    dbState.users.clear();
    dbState.sessions.clear();
    process.env.AI_MOCK = "true";
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    process.env.AI_MOCK = "true";
    delete process.env.GEMINI_API_KEY;
  });

  it("validates request payloads, builds prompts, parses JSON, and encodes /thumbnail handoff URLs cleanly", () => {
    const valid = creatorGenerateRequestSchema.safeParse({
      mode: "story",
      topic: "A stray puppy searching for home",
      language: "my",
      stylePreset: "Pixar-Style Animation",
      durationPreset: "3m_12",
      aspectRatio: "9:16",
    });
    expect(valid.success).toBe(true);

    const invalid = creatorGenerateRequestSchema.safeParse({
      mode: "story",
      topic: "x",
    });
    expect(invalid.success).toBe(false);

    const sysPrompt = buildCreatorSystemPrompt(valid.data!);
    expect(sysPrompt).toContain("EXACTLY 12 scenes");
    expect(sysPrompt).toContain("Pixar-Style Animation");
    expect(sysPrompt).toContain("9:16");

    const handoff = buildThumbnailHandoffUrl({
      title: "သစ္စာဖောက် & Mystery?",
      badge: "EP-01",
      ratio: "9:16",
    });
    expect(handoff.startsWith("/thumbnail?")).toBe(true);
    const parsedUrl = new URL("http://localhost" + handoff);
    expect(parsedUrl.pathname).toBe("/thumbnail");
    expect(parsedUrl.searchParams.get("title")).toBe("သစ္စာဖောက် & Mystery?");
    expect(parsedUrl.searchParams.get("badge")).toBe("EP-01");
    expect(parsedUrl.searchParams.get("ratio")).toBe("9:16");

    // Markdown & Studio narration helpers
    const mockStory = buildMockCreatorOutput(valid.data!) as StoryCreatorOutput;
    expect(mockStory.scenes.length).toBe(12);
    const narration = extractNarrationForStudio("story", mockStory);
    expect(narration.split("\n").length).toBe(12);
    const md = formatCreatorMarkdown("story", mockStory, {
      topic: valid.data!.topic,
      stylePreset: "Pixar-Style Animation",
      aspectRatio: "9:16",
    });
    expect(md).toContain("## Character Bible");
    expect(md).toContain("### Scene 12");

    // Malformed Gemini output falls back safely
    const parsedFallback = parseCreatorGeminiJson("story", "```json\n{bad json\n```", mockStory);
    expect(parsedFallback).toEqual(mockStory);
  });

  it("uses duration-aware Burmese and English mock narration for social content", () => {
    for (const language of ["my", "en"] as const) {
      const base = {
        mode: "social" as const,
        topic: "A hidden mystery at the night market",
        language,
        stylePreset: "Storytelling Breakdown",
        aspectRatio: "9:16" as const,
        goal: "engagement" as const,
      };
      const short = buildMockCreatorOutput({ ...base, durationPreset: "1m_6" }) as SocialCreatorOutput;
      const long = buildMockCreatorOutput({ ...base, durationPreset: "3m_12" }) as SocialCreatorOutput;
      expect(long.narrationScript).toContain(base.topic);
      expect(long.narrationScript.length).toBeGreaterThan(short.narrationScript.length * 3);
    }
  });

  it("routes Story and Content through mode-specific generation endpoints", async () => {
    const caller = await mkUserSession("dedicated-tools@example.com");
    const requestFor = (url: string, mode: "story" | "social") => new NextRequest(url, {
      method: "POST",
      headers: { ...caller.headers, "Content-Type": "application/json" },
      body: JSON.stringify({ mode, topic: "A hidden city beneath the market" }),
    });

    const storyResponse = await storyToolGeneratePOST(requestFor("http://localhost/api/tools/story/generate", "story"));
    expect(storyResponse.status).toBe(200);
    expect((await storyResponse.json()).mode).toBe("story");

    const contentResponse = await contentToolGeneratePOST(requestFor("http://localhost/api/tools/content/generate", "social"));
    expect(contentResponse.status).toBe(200);
    expect((await contentResponse.json()).mode).toBe("social");

    const wrongMode = await storyToolGeneratePOST(requestFor("http://localhost/api/tools/story/generate", "social"));
    expect(wrongMode.status).toBe(400);
    expect((await wrongMode.json()).code).toBe("VALIDATION_FAILED");
  });

  it("enforces CSRF & Auth and returns deterministic bilingual JSON for story and social modes in AI_MOCK=true without DB BYOK persistence", async () => {
    const caller = await mkUserSession("creator@example.com");

    // Missing CSRF -> 403
    const noCsrf = await creatorGeneratePOST(
      new NextRequest("http://localhost:3000/api/creator/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "story", topic: "Haunted train station" }),
      }),
    );
    expect(noCsrf.status).toBe(403);

    // Valid CSRF but unauthenticated -> 401
    const noAuth = await creatorGeneratePOST(
      new NextRequest("http://localhost:3000/api/creator/generate", {
        method: "POST",
        headers: {
          Cookie: `${CSRF_COOKIE}=${CSRF}`,
          [CSRF_HEADER]: CSRF,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ mode: "story", topic: "Haunted train station" }),
      }),
    );
    expect(noAuth.status).toBe(401);

    // Story mode with transient BYOK key in body
    const storyRes = await creatorGeneratePOST(
      new NextRequest("http://localhost:3000/api/creator/generate", {
        method: "POST",
        headers: { ...caller.headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "story",
          topic: "Mango detective solves a midnight market heist",
          language: "my",
          stylePreset: "Anthropomorphic Fruit Characters",
          durationPreset: "1m_6",
          aspectRatio: "9:16",
          byokGeminiKey: "test-byok-gemini-body-key",
        }),
      }),
    );
    expect(storyRes.status).toBe(200);
    const storyData = (await storyRes.json()) as {
      mode: string;
      keySource: string;
      provider: string;
      result: StoryCreatorOutput;
    };
    expect(storyData.mode).toBe("story");
    expect(storyData.keySource).toBe("byok");
    expect(storyData.provider).toBe("mock");
    expect(storyData.result.characterBible.length).toBeGreaterThanOrEqual(2);
    expect(storyData.result.scenes.length).toBe(6);
    expect(storyData.result.posterPrompt).toContain("Anthropomorphic Fruit Characters");

    // Social mode with transient BYOK key in header
    const socialRes = await creatorGeneratePOST(
      new NextRequest("http://localhost:3000/api/creator/generate", {
        method: "POST",
        headers: {
          ...caller.headers,
          "Content-Type": "application/json",
          "x-gemini-api-key": "test-byok-gemini-header-key",
        },
        body: JSON.stringify({
          mode: "social",
          topic: "The Midnight Time-Loop Express",
          language: "en",
          stylePreset: "Viral Movie Hook",
          aspectRatio: "16:9",
        }),
      }),
    );
    expect(socialRes.status).toBe(200);
    const socialData = (await socialRes.json()) as {
      mode: string;
      keySource: string;
      result: SocialCreatorOutput;
    };
    expect(socialData.mode).toBe("social");
    expect(socialData.keySource).toBe("byok");
    expect(socialData.result.hook).toContain("The Midnight Time-Loop Express");
    expect(socialData.result.hashtags.length).toBeGreaterThanOrEqual(4);
    expect(socialData.result.thumbnailTitle).toBeTruthy();

    // Server-side BYOK persistence is retired; keys stay local to the browser.
    const serverStorageAttempt = await keyPUT(
      new NextRequest("http://localhost:3000/api/keys/gemini", {
        method: "PUT",
        headers: { ...caller.headers, "Content-Type": "application/json" },
        body: JSON.stringify({ key: "test-server-storage-gemini-key" }),
      }),
    );
    expect(serverStorageAttempt.status).toBe(410);
    expect(await serverStorageAttempt.json()).toMatchObject({
      code: "BYOK_LOCAL_ONLY",
      storage: "local-only",
    });

    const storedKeysRes = await keysGET(
      new NextRequest("http://localhost:3000/api/keys", { headers: caller.headers }),
    );
    expect(storedKeysRes.status).toBe(200);
    const storedKeys = (await storedKeysRes.json()) as {
      keys: { gemini: { set: boolean; last4: string | null; lastTestedAt: string | null } };
      storage: string;
    };
    expect(storedKeys.storage).toBe("local-only");
    expect(storedKeys.keys.gemini).toEqual({ set: false, last4: null, lastTestedAt: null });
    expect(JSON.stringify(storedKeys)).not.toContain("test-byok-gemini-body-key");
    expect(JSON.stringify(storedKeys)).not.toContain("test-byok-gemini-header-key");
  });

  it("handles Gemini 429 rate limits gracefully without leaking keys", async () => {
    const caller = await mkUserSession("ratelimit@example.com");
    process.env.AI_MOCK = "false";
    const secretKey = "test-rate-limit-gemini-key-secret";

    globalThis.fetch = vi.fn(async () => {
      return new Response(JSON.stringify({ error: { code: 429, message: "Quota exceeded" } }), {
        status: 429,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    const res = await creatorGeneratePOST(
      new NextRequest("http://localhost:3000/api/creator/generate", {
        method: "POST",
        headers: { ...caller.headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "social",
          topic: "Space rescue thriller",
          language: "en",
          byokGeminiKey: secretKey,
        }),
      }),
    );

    expect(res.status).toBe(429);
    const jsonText = await res.text();
    expect(jsonText).toContain("429");
    expect(jsonText).toContain("Local BYOK");
    expect(jsonText).not.toContain(secretKey);
  });

  it("renders CreatorStudio in EN & MY via SSR with presets, BYOK badge, handoffs, and /creator Navbar link", () => {
    const enDict = dictionary("en");
    const myDict = dictionary("my");

    const mockStory = buildMockCreatorOutput({
      mode: "story",
      topic: "Lost Puppy",
      language: "en",
      stylePreset: "Cinematic 3D",
      durationPreset: "1m_6",
      aspectRatio: "9:16",
      goal: "engagement",
    }) as StoryCreatorOutput;

    const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;");

    const htmlEn = renderToStaticMarkup(
      React.createElement(CreatorStudio, {
        locale: "en",
        initialMode: "story",
        initialTopic: "Lost Puppy",
        initialResult: { mode: "story", result: mockStory, keySource: "mock" },
      }),
    );
    expect(htmlEn).toContain(escapeHtml(enDict["creator.title"]));
    expect(htmlEn).toContain(escapeHtml(enDict["creator.tabStory"]));
    expect(htmlEn).toContain(escapeHtml(enDict["creator.tabSocial"]));
    for (const style of STORY_STYLE_PRESETS) {
      expect(htmlEn).toContain(style);
    }
    expect(htmlEn).toContain('data-testid="creator-byok-pill"');
    expect(htmlEn).toContain('data-testid="handoff-thumbnail-link"');
    expect(htmlEn).toContain("/thumbnail?title=");
    expect(htmlEn).toContain('data-testid="copy-narration-btn"');
    expect(htmlEn).toContain(escapeHtml(enDict["creator.copyForStudio"]));

    const mockSocial = buildMockCreatorOutput({
      mode: "social",
      topic: "ဇာတ်ကားအကျဉ်း",
      language: "my",
      stylePreset: "Viral Movie Hook",
      durationPreset: "1m_6",
      aspectRatio: "16:9",
      goal: "engagement",
    }) as SocialCreatorOutput;

    const htmlMy = renderToStaticMarkup(
      React.createElement(CreatorStudio, {
        locale: "my",
        initialMode: "social",
        initialTopic: "ဇာတ်ကားအကျဉ်း",
        initialResult: { mode: "social", result: mockSocial, keySource: "byok" },
      }),
    );
    expect(htmlMy).toContain(escapeHtml(myDict["creator.title"]));
    expect(htmlMy).toContain(escapeHtml(myDict["creator.sendToThumbnail"]));
    expect(htmlMy).toContain(escapeHtml(myDict["creator.copyForStudio"]));
    expect(htmlMy).toContain(escapeHtml(mockSocial.hook));

    const navbarSource = fs.readFileSync(
      path.resolve(process.cwd(), "apps/web/components/Navbar.tsx"),
      "utf8",
    );
    expect(navbarSource).toContain('href="/creator"');
    expect(navbarSource).toContain('t["nav.creator"]');
  });
});
