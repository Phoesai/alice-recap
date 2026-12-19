import { createHash } from "node:crypto";
import React from "react";
import { createRequire } from "node:module";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildTranslationSystemPrompt, createAiRegistry } from "@alice/ai";
import {
  AiGatewayFailoverError,
  classifyHttpFailoverStatus,
  generateTextWithFailover,
  resolveAiGatewayKeys,
} from "@alice/core/ai-gateway";
import {
  buildKeepNamesPromptInstruction,
  parseKeepNamesGlossary,
  validateGlossaryCues,
} from "@alice/core/glossary";
import { buildManualGeminiPrompt } from "@alice/core/manual";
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
  licenseStatus: "ACTIVE";
  licensePlan: "LIFETIME";
  licenseExpiresAt: Date | null;
  registeredDevices: unknown;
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
  voiceProfiles: [
    {
      id: "vp_custom_1",
      userId: "usr_1",
      name: "Yangon Storyteller",
      gender: "FEMALE",
      provider: "edge",
      externalVoiceId: "my-MM-NilarNeural",
      sampleAudioUrl: null,
    },
  ],
}));

vi.mock("@alice/db", () => ({
  prisma: {
    user: {
      create: async ({
        data,
      }: {
        data: Partial<MockUserRow> & { email: string; passwordHash: string };
      }) => {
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
          licenseStatus: "ACTIVE",
          licensePlan: "LIFETIME",
          licenseExpiresAt: null,
          registeredDevices: [],
        };
        dbState.users.set(row.id, row);
        return row;
      },
      update: async ({ where, data }: { where: { id: string }; data: Partial<MockUserRow> }) => {
        const row = dbState.users.get(where.id);
        if (!row) throw new Error("User not found");
        const updated = { ...row, ...data };
        dbState.users.set(where.id, updated);
        return updated;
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
      deleteMany: async () => ({ count: 1 }),
    },
    plan: {
      findUnique: async ({ where }: { where: { id: string } }) => ({
        id: where.id,
        maxLenMin: 10,
        manualOnly: true,
        perDay: 3,
      }),
    },
    userVoiceProfile: {
      findMany: async ({ where }: { where: { userId: string } }) =>
        dbState.voiceProfiles.filter((vp) => vp.userId === where.userId),
    },
  },
}));

import { prisma } from "@alice/db";
import { POST as creatorGeneratePOST } from "@/app/api/creator/generate/route";
import { POST as voicePreviewPOST } from "@/app/api/voices/preview/route";
import { ByokLocalDrawer } from "@/components/ByokLocalDrawer";
import { StudioWizard } from "@/components/StudioWizard";
import { VoiceStudio } from "@/components/VoiceStudio";
import {
  BYOK_LOCAL_STORAGE_KEY,
  clearLocalByokKeys,
  hasAnyLocalByokKey,
  hasPrimaryAiByokKey,
  readLocalByokKeys,
  toAiGatewayKeys,
  toEphemeralUserKeys,
  writeLocalByokKeys,
  type LocalByokStorageLike,
} from "@/lib/byok-local";
import { CSRF_COOKIE, CSRF_HEADER, SESSION_COOKIE } from "@/lib/session";
import {
  buildVoicePreviewPayload,
  clampCuePreviewText,
  requestVoicePreviewBlob,
  VOICE_CUE_MAX_CHARS,
} from "@/lib/voice-preview";

const webRequire = createRequire(new URL("../package.json", import.meta.url));
const { renderToStaticMarkup } = webRequire(
  "react-dom/server",
) as typeof import("react-dom/server");

const CSRF = "fedcba9876543210fedcba9876543210";

function createMemoryStorage(): LocalByokStorageLike & { dump: () => Record<string, string> } {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, val) => {
      map.set(key, val);
    },
    removeItem: (key) => {
      map.delete(key);
    },
    dump: () => Object.fromEntries(map.entries()),
  };
}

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
  const sid = createHash("sha256")
    .update(email + Math.random())
    .digest("hex");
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

describe("Cross-Upgrade Features (AI Failover, Keep Names Glossary, Single-Cue Play Audio)", () => {
  const originalFetch = globalThis.fetch;
  const originalAiMock = process.env.AI_MOCK;

  beforeEach(() => {
    dbState.users.clear();
    dbState.sessions.clear();
    process.env.AI_MOCK = "true";
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalAiMock === undefined) delete process.env.AI_MOCK;
    else process.env.AI_MOCK = originalAiMock;
  });

  describe("1. Multi-Provider AI Gateway & Automatic Failover", () => {
    it("persists extended BYOK keys (openrouter, groq, openai-compat) cleanly under alice_byok_keys_v1", () => {
      const storage = createMemoryStorage();

      const saved = writeLocalByokKeys(
        {
          geminiApiKey: "AIza-primary-key",
          sttProvider: "groq",
          sttApiKey: "gsk_stt_123",
          openrouterKey: "sk-or-v1-fallback-456",
          groqKey: "gsk_llm_789",
          openaiCompatKey: "sk-compat-abc",
          openaiCompatBaseUrl: "https://api.example.com/v1/chat/completions",
        },
        storage,
      );

      expect(storage.dump()[BYOK_LOCAL_STORAGE_KEY]).toBeTruthy();
      expect(saved.geminiApiKey).toBe("AIza-primary-key");
      expect(saved.openrouterKey).toBe("sk-or-v1-fallback-456");
      expect(saved.groqKey).toBe("gsk_llm_789");
      expect(saved.openaiCompatKey).toBe("sk-compat-abc");
      expect(saved.openaiCompatBaseUrl).toBe("https://api.example.com/v1");
      expect(hasAnyLocalByokKey(saved)).toBe(true);
      expect(hasPrimaryAiByokKey(saved)).toBe(true);
      expect(hasPrimaryAiByokKey({ geminiApiKey: "", sttProvider: "groq", sttApiKey: "groq-stt-only" })).toBe(false);
      expect(hasPrimaryAiByokKey({ geminiApiKey: "", sttProvider: "none", sttApiKey: "", groqKey: "groq-text" })).toBe(true);

      const loaded = readLocalByokKeys(storage);
      expect(loaded).toEqual(saved);

      const gatewayKeys = toAiGatewayKeys(loaded);
      expect(gatewayKeys).toEqual({
        geminiKey: "AIza-primary-key",
        openrouterKey: "sk-or-v1-fallback-456",
        groqKey: "gsk_llm_789",
        openaiCompatKey: "sk-compat-abc",
        openaiCompatBaseUrl: "https://api.example.com/v1",
      });

      const ephemeral = toEphemeralUserKeys(loaded);
      expect(ephemeral).toEqual({
        gemini: "AIza-primary-key",
        groq: "gsk_stt_123",
        openrouter: "sk-or-v1-fallback-456",
        openai: "sk-compat-abc",
        openaiBaseUrl: "https://api.example.com/v1",
      });

      clearLocalByokKeys(storage);
      expect(readLocalByokKeys(storage).openrouterKey).toBeUndefined();
      expect(hasAnyLocalByokKey(readLocalByokKeys(storage))).toBe(false);
    });

    it("fails over automatically Gemini (429) -> Groq (timeout) -> OpenRouter (503) -> OpenAI-compatible (200) and honors AI_PROVIDER_ORDER", async () => {
      const calls: string[] = [];
      const mockFetch: typeof fetch = async (input, init) => {
        const url = String(input);
        calls.push(url);

        if (url.includes("generativelanguage.googleapis.com")) {
          return new Response(JSON.stringify({ error: { message: "Quota exceeded" } }), {
            status: 429,
          });
        }
        if (url.includes("openrouter.ai")) {
          return new Response(JSON.stringify({ error: { message: "Upstream 503" } }), {
            status: 503,
          });
        }
        if (url.includes("api.groq.com")) {
          return await new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => {
              const abortErr = new Error("Aborted");
              abortErr.name = "AbortError";
              reject(abortErr);
            });
          });
        }
        if (url.includes("compat.example/v1/chat/completions")) {
          return new Response(
            JSON.stringify({
              choices: [{ message: { content: '{"ok":true,"from":"compat"}' } }],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response("Unexpected URL", { status: 500 });
      };

      const res = await generateTextWithFailover({
        systemPrompt: "Return JSON",
        userPrompt: "Hello",
        timeoutMs: 250,
        fetchImpl: mockFetch,
        envMap: {},
        keys: {
          geminiKey: "gem-secret-1111",
          openrouterKey: "or-secret-2222",
          groqKey: "groq-secret-3333",
          openaiCompatKey: "compat-secret-4444",
          openaiCompatBaseUrl: "https://compat.example/v1",
        },
      });

      expect(res.providerUsed).toBe("openai-compat");
      expect(res.failoverUsed).toBe(true);
      expect(res.text).toBe('{"ok":true,"from":"compat"}');
      expect(calls).toHaveLength(4);
      expect(res.attempts.map((a) => [a.provider, a.reason ?? "ok"])).toEqual([
        ["gemini", "rate_limit"],
        ["groq", "timeout"],
        ["openrouter", "service_unavailable"],
        ["openai-compat", "ok"],
      ]);

      const customOrdered = await generateTextWithFailover({
        systemPrompt: "Return JSON",
        userPrompt: "Hello",
        timeoutMs: 250,
        fetchImpl: mockFetch,
        envMap: { AI_PROVIDER_ORDER: "gemini,openrouter,groq,openai" },
        keys: {
          geminiKey: "gem-secret-1111",
          openrouterKey: "or-secret-2222",
          groqKey: "groq-secret-3333",
          openaiCompatKey: "compat-secret-4444",
          openaiCompatBaseUrl: "https://compat.example/v1",
        },
      });
      expect(customOrdered.attempts.map((a) => [a.provider, a.reason ?? "ok"])).toEqual([
        ["gemini", "rate_limit"],
        ["openrouter", "service_unavailable"],
        ["groq", "timeout"],
        ["openai-compat", "ok"],
      ]);
    });

    it("fails over on HTTP 403/451 region-block errors and falls back to env keys", async () => {
      const resolved = resolveAiGatewayKeys(undefined, {
        GEMINI_API_KEY: "env-gemini-secret",
        OPENROUTER_API_KEY: "env-openrouter-secret",
      });
      expect(resolved.geminiKey).toBe("env-gemini-secret");
      expect(resolved.openrouterKey).toBe("env-openrouter-secret");

      expect(classifyHttpFailoverStatus(403, "User location is not supported for the API use.")).toEqual({
        retryable: true,
        reason: "region_blocked",
      });
      expect(classifyHttpFailoverStatus(451, "")).toEqual({
        retryable: true,
        reason: "region_blocked",
      });

      const res = await generateTextWithFailover({
        userPrompt: "Translate greeting",
        envMap: {
          GEMINI_API_KEY: "env-gemini-secret",
          OPENROUTER_API_KEY: "env-openrouter-secret",
        },
        fetchImpl: async (url) => {
          if (String(url).includes("googleapis.com")) {
            return new Response("User location is not supported for the API use.", {
              status: 403,
            });
          }
          return new Response(
            JSON.stringify({ choices: [{ message: { content: "မင်္ဂလာပါ" } }] }),
            { status: 200 },
          );
        },
      });

      expect(res.providerUsed).toBe("openrouter");
      expect(res.failoverUsed).toBe(true);
      expect(res.text).toBe("မင်္ဂလာပါ");
      expect(res.attempts[0]?.reason).toBe("region_blocked");
    });

    it("redacts API keys when every configured provider fails", async () => {
      const secret = "AIzaVerySecretKeyValue999";
      await expect(
        generateTextWithFailover({
          userPrompt: "Test",
          envMap: {},
          keys: { geminiKey: secret },
          fetchImpl: async () => new Response(`Invalid key: ${secret}`, { status: 429 }),
        }),
      ).rejects.toSatisfy((err: unknown) => {
        expect(err).toBeInstanceOf(AiGatewayFailoverError);
        const fErr = err as AiGatewayFailoverError;
        expect(fErr.code).toBe("RATE_LIMITED_PROVIDER");
        expect(fErr.message).not.toContain(secret);
        expect(JSON.stringify(fErr.attempts)).not.toContain(secret);
        return true;
      });
    });

    it("fails over MANUAL translate registry from user-gemini (429) to user-openrouter (200)", async () => {
      const mockFetch: typeof fetch = async (input) => {
        const url = String(input);
        if (url.includes("googleapis.com")) {
          return new Response(JSON.stringify({ error: { message: "429" } }), { status: 429 });
        }
        if (url.includes("openrouter.ai")) {
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      segments: [{ i: 0, text: "Mg Mg သည် Yangon သို့ သွားသည်။" }],
                    }),
                  },
                },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response("Not Found", { status: 404 });
      };

      const registry = createAiRegistry({ aiMock: false, fetchImpl: mockFetch });
      const out = await registry.translate(
        {
          segments: [{ start: 0, end: 3, text: "Mg Mg goes to Yangon." }],
          from: "en",
          to: "my",
          style: "literal",
          keepNames: ["Mg Mg", "Yangon"],
        },
        {
          mode: "MANUAL",
          userKeys: {
            gemini: "byok-gemini-429",
            openrouter: "byok-openrouter-ok",
          },
        },
      );

      expect(out.provider).toBe("user-openrouter");
      expect(out.fallback).toEqual({
        from: "user-gemini",
        to: "user-openrouter",
        reason: "RATE_LIMITED_PROVIDER",
      });
      expect(out.segments[0]?.translated).toContain("Mg Mg");
      expect(out.segments[0]?.translated).toContain("Yangon");
      expect(out.glossaryValidation?.valid).toBe(true);
    });

    it("fails over /api/creator/generate from Gemini 429 to OpenRouter 200 using localByokKeys", async () => {
      const caller = await mkUserSession("failover-creator@example.com");
      process.env.AI_MOCK = "false";

      globalThis.fetch = vi.fn(async (input) => {
        const url = String(input);
        if (url.includes("googleapis.com")) {
          return new Response(JSON.stringify({ error: { message: "Quota limit" } }), {
            status: 429,
          });
        }
        if (url.includes("openrouter.ai")) {
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      hook: "Yangon Express arrives at midnight.",
                      postBody: "A sharp thriller recap from Yangon.",
                      narrationScript: "Mg Mg boards the Yangon Express.",
                      hashtags: ["#Yangon", "#Recap", "#Thriller"],
                      companionImagePrompt: "Moody neon train station in Yangon",
                      thumbnailTitle: "MIDNIGHT EXPRESS",
                    }),
                  },
                },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response("Unexpected", { status: 500 });
      }) as typeof fetch;

      const res = await creatorGeneratePOST(
        new NextRequest("http://localhost:3000/api/creator/generate", {
          method: "POST",
          headers: { ...caller.headers, "Content-Type": "application/json" },
          body: JSON.stringify({
            mode: "social",
            topic: "Yangon midnight train thriller",
            language: "en",
            localByokKeys: {
              geminiApiKey: "byok-gemini-fail-429",
              openrouterKey: "byok-openrouter-success",
            },
          }),
        }),
      );

      expect(res.status).toBe(200);
      const data = (await res.json()) as {
        provider: string;
        failoverUsed: boolean;
        keySource: string;
        result: { thumbnailTitle: string };
      };
      expect(data.provider).toBe("openrouter");
      expect(data.failoverUsed).toBe(true);
      expect(data.keySource).toBe("byok");
      expect(data.result.thumbnailTitle).toBe("MIDNIGHT EXPRESS");
    });
  });

  describe("2. Proper-Noun Glossary (Keep Names) Lock", () => {
    it("parses, deduplicates, and formats Keep Names terms while preserving original capitalization", () => {
      const parsed = parseKeepNamesGlossary(" Mg Mg, Yangon , Drill, mg mg,  yangon ;  ALICE ");
      expect(parsed).toEqual(["Mg Mg", "Yangon", "Drill", "ALICE"]);
    });

    it("injects strict glossary lock rules into both AI translation & manual Gemini prompt builders", () => {
      const terms = ["Mg Mg", "Yangon", "Drill"];
      const instruction = buildKeepNamesPromptInstruction(terms);
      expect(instruction).toContain("PROPER-NOUN GLOSSARY LOCK (KEEP EXACT)");
      expect(instruction).toContain("Mg Mg, Yangon, Drill");

      const systemPrompt = buildTranslationSystemPrompt("my", "recap", undefined, terms);
      expect(systemPrompt).toContain("Mg Mg, Yangon, Drill");
      expect(systemPrompt).toContain("PROPER-NOUN GLOSSARY LOCK (KEEP EXACT)");

      const manualPkg = buildManualGeminiPrompt({
        segments: [{ start: 0, end: 2, text: "Mg Mg performs Drill in Yangon." }],
        targetLang: "my",
        style: "literal",
        keepNames: terms,
      });
      expect(manualPkg.prompt).toContain("Mg Mg, Yangon, Drill");
      expect(manualPkg.prompt).toContain("PROPER-NOUN GLOSSARY LOCK (KEEP EXACT)");
    });

    it("validates translated cues and restores case variants while flagging missing terms", () => {
      const validation = validateGlossaryCues(
        [
          { start: 0, end: 2, text: "Mg Mg lives in Yangon.", translated: "mg mg သည် yangon တွင် နေထိုင်သည်။" },
          { start: 2, end: 5, text: "He loves Drill music.", translated: "သူက ဂီတကို နှစ်သက်သည်။" },
        ],
        ["Mg Mg", "Yangon", "Drill"],
      );

      expect(validation.normalizedSegments[0]?.translated).toBe(
        "Mg Mg သည် Yangon တွင် နေထိုင်သည်။",
      );
      expect(validation.valid).toBe(false);
      expect(validation.totalViolations).toBe(1);
      expect(validation.violations[0]).toMatchObject({
        index: 1,
        missingTerms: ["Drill"],
      });
    });

    it("renders Studio Step 2 Keep Names / Glossary drawer cleanly via SSR", () => {
      const collapsedHtml = renderToStaticMarkup(
        React.createElement(StudioWizard, { locale: "en", initialStep: 2 }),
      );
      expect(collapsedHtml).not.toContain('data-testid="step2-glossary-toggle"');
      expect(collapsedHtml).not.toContain("Advanced / Translation Glossary");
      expect(collapsedHtml).not.toContain('data-testid="studio-keep-names-input"');
      expect(collapsedHtml).toContain('data-testid="step2-top-look-tabs"');
      expect(collapsedHtml).toContain("Advanced");
      expect(collapsedHtml).not.toContain("Mg Mg, Yangon, Drill");
    });
  });

  describe("3. Single-Line Play Audio Cue Preview (/voices & subtitle editing)", () => {
    it("clamps single-line preview cues strictly to <= 200 characters and calls /api/voices/preview", async () => {
      const longLine = "Yangon ".repeat(50);
      const clamped = clampCuePreviewText(longLine);
      expect(clamped.length).toBeLessThanOrEqual(VOICE_CUE_MAX_CHARS);

      const payload = buildVoicePreviewPayload({
        voiceId: "my-nilar",
        lang: "my",
        text: longLine,
        speechRate: 1.15,
        voiceGenre: "action",
      });
      expect(payload.text.length).toBeLessThanOrEqual(200);
      expect(payload.speechRate).toBe(1.15);
      expect(payload.voiceGenre).toBe("action");

      let sentBody = "";
      let sentCsrf = "";
      const previewRes = await requestVoicePreviewBlob({
        csrfToken: CSRF,
        payload: {
          voiceId: "my-nilar",
          lang: "my",
          text: "မင်္ဂလာပါ — Mg Mg ရဲ့ Yangon Drill ဇာတ်လမ်း။",
        },
        fetchImpl: async (_url, init) => {
          sentBody = String(init?.body ?? "");
          sentCsrf = (init?.headers as Record<string, string>)["X-CSRF-Token"] ?? "";
          return new Response(new Uint8Array([0x52, 0x49, 0x46, 0x46]), {
            status: 200,
            headers: { "Content-Type": "audio/wav" },
          });
        },
      });

      expect(previewRes.ok).toBe(true);
      expect(sentCsrf).toBe(CSRF);
      expect(JSON.parse(sentBody).text).toBe("မင်္ဂလာပါ — Mg Mg ရဲ့ Yangon Drill ဇာတ်လမ်း။");
    });

    it("synthesizes single-line Burmese/English audio via POST /api/voices/preview", async () => {
      const caller = await mkUserSession("voice-audition@example.com");
      const req = new NextRequest("http://localhost:3000/api/voices/preview", {
        method: "POST",
        headers: { ...caller.headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          voiceId: "my-nilar",
          lang: "my",
          text: "Mg Mg သည် Yangon တွင် Drill သီချင်း ဆိုနေသည်။",
          speechRate: 1.05,
          voiceGenre: "auto",
        }),
      });

      const res = await voicePreviewPOST(req);
      expect(res.status).toBe(200);
      expect(res.headers.get("Content-Type")).toMatch(/^audio\/(wav|mpeg)$/);
      const bytes = await res.arrayBuffer();
      expect(bytes.byteLength).toBeGreaterThan(4);
    });

    it("renders VoiceStudio (/voices) and ByokLocalDrawer failover controls cleanly in EN & MY", () => {
      const voicesEn = renderToStaticMarkup(React.createElement(VoiceStudio, { locale: "en" }));
      expect(voicesEn).toContain("Voice Cloning &amp; TTS Studio");
      expect(voicesEn).toContain("Play Sample Line");
      expect(voicesEn).toContain("Play Audio");
      expect(voicesEn).toContain('data-testid="voice-sample-input"');
      expect(voicesEn).toContain('maxLength="200"');
      expect(voicesEn).toContain('data-testid="voice-play-sample-btn"');
      expect(voicesEn).toContain('data-testid="voice-cue-play-btn"');

      const voicesMy = renderToStaticMarkup(React.createElement(VoiceStudio, { locale: "my" }));
      expect(voicesMy).toContain("အသံတု ဖန်တီးခြင်းနှင့် TTS Studio");
      expect(voicesMy).toContain("Play Sample Line");
      expect(voicesMy).toContain("Play Audio");

      const byokHtml = renderToStaticMarkup(
        React.createElement(ByokLocalDrawer, { locale: "en", open: true }),
      );
      expect(byokHtml).toContain('data-testid="byok-failover-toggle"');
      expect(byokHtml).toContain("Multi-Provider Failover Keys");
    });
  });
});
