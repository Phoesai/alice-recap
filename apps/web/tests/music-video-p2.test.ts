import { createHash } from "node:crypto";
import React from "react";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import en from "@alice/core/i18n/en.json";
import my from "@alice/core/i18n/my.json";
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
  },
}));

import { prisma } from "@alice/db";
import { GET as keysGET } from "@/app/api/keys/route";
import { POST as transcribePOST } from "@/app/api/music-video/transcribe/route";
import { MusicVideoStudio } from "@/components/MusicVideoStudio";
import {
  arrayBufferToBase64,
  chunkMonoSamplesToWavSegments,
  compressAudioForGemini,
  encodePcm16MonoWav,
  GEMINI_TARGET_SAMPLE_RATE,
  MAX_COMPRESSED_AUDIO_BYTES,
  resampleMonoLinear,
} from "@/lib/mv-audio-compress";
import {
  clampVarispeedRate,
  mixChannelVoiceTagsPcm,
  resampleChannelsVarispeed,
} from "@/lib/mv-freebeat-dsp";
import { createInitialTrackMeta } from "@/lib/mv-metadata";
import { createDefaultRenderConfig, drawMusicVideoFrame } from "@/lib/mv-renderer";
import {
  formatSrtTimestamp,
  injectBeatCreditIntoDescription,
  lyricsToSrt,
  nudgeLyricTimestamp,
  scaleLyricsForVarispeed,
  segmentBurmeseGraphemes,
  wrapGraphemeSafeLines,
} from "@/lib/mv-srt";
import { MAX_TRANSCRIBE_PAYLOAD_BYTES, mvTranscribeRequestSchema } from "@/lib/mv-transcribe";
import { CSRF_COOKIE, CSRF_HEADER, SESSION_COOKIE } from "@/lib/session";

const webRequire = createRequire(new URL("../package.json", import.meta.url));
const { renderToStaticMarkup } = webRequire("react-dom/server") as typeof import("react-dom/server");

const CSRF = "fedcba9876543210fedcba9876543210";

async function mkSessionHeaders(email: string) {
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
    Cookie: `${SESSION_COOKIE}=${sid}; ${CSRF_COOKIE}=${CSRF}`,
    [CSRF_HEADER]: CSRF,
  };
}

function createMockCanvas2d() {
  const drawnTexts: string[] = [];
  const gradStub = { addColorStop: () => undefined };
  const ctx = {
    fillStyle: "#000000",
    strokeStyle: "#ffffff",
    globalAlpha: 1,
    lineWidth: 1,
    lineCap: "butt",
    lineJoin: "miter",
    shadowColor: "transparent",
    shadowBlur: 0,
    font: "16px sans-serif",
    textAlign: "left",
    textBaseline: "alphabetic",
    save: () => undefined,
    restore: () => undefined,
    beginPath: () => undefined,
    closePath: () => undefined,
    moveTo: () => undefined,
    lineTo: () => undefined,
    arc: () => undefined,
    quadraticCurveTo: () => undefined,
    rect: () => undefined,
    clip: () => undefined,
    fill: () => undefined,
    stroke: () => undefined,
    fillRect: () => undefined,
    clearRect: () => undefined,
    drawImage: () => undefined,
    measureText: (s: string) => ({ width: Array.from(s).length * 14 }),
    createLinearGradient: () => gradStub,
    createRadialGradient: () => gradStub,
    fillText: (text: string) => {
      drawnTexts.push(text);
    },
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, drawnTexts };
}

describe("Music Video Module 2 — Audio Compression, Burmese Karaoke & Gemini Lyrics", () => {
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

  it("resamples to 16 kHz mono and keeps a 4-minute track strictly under 1.2 MB per segment", async () => {
    // Resample 48 kHz -> 16 kHz
    const src48k = new Float32Array(48_000 * 2);
    for (let i = 0; i < src48k.length; i++) {
      src48k[i] = 0.5 * Math.sin((2 * Math.PI * 440 * i) / 48_000);
    }
    const mono16k = resampleMonoLinear(src48k, 48_000, GEMINI_TARGET_SAMPLE_RATE);
    expect(mono16k.length).toBe(32_000);

    // WAV header validation
    const wav = encodePcm16MonoWav(mono16k, 16_000);
    expect(String.fromCharCode(...wav.slice(0, 4))).toBe("RIFF");
    expect(String.fromCharCode(...wav.slice(8, 12))).toBe("WAVE");

    // 4-minute (240s) track @ 16 kHz mono chunked cleanly under 1.2 MB per chunk
    const fourMin16k = new Float32Array(16_000 * 240);
    const segments = chunkMonoSamplesToWavSegments(
      fourMin16k,
      16_000,
      MAX_COMPRESSED_AUDIO_BYTES,
    );
    expect(segments.length).toBeGreaterThanOrEqual(7);
    for (const seg of segments) {
      expect(seg.byteLength).toBeLessThan(1_200_000);
      expect(seg.mimeType).toBe("audio/wav");
    }

    // compressAudioForGemini on a short AudioBuffer-like object
    const fakeShortAudioBuffer = {
      sampleRate: 44_100,
      numberOfChannels: 2,
      length: 44_100 * 5,
      duration: 5,
      getChannelData: () => new Float32Array(44_100 * 5).fill(0.1),
    } as unknown as AudioBuffer;
    const compressed = await compressAudioForGemini(fakeShortAudioBuffer);
    expect(compressed.segments.length).toBe(1);
    expect(compressed.segments[0]!.byteLength).toBeLessThan(1_200_000);
    expect(compressed.sampleRate).toBe(16_000);
  });

  it("segments Burmese syllables without breaking Myanmar diacritics and exports varispeed-safe .SRT", () => {
    const burmeseLine = "ရန်ကုန်ညရဲ့ လမ်းမထက်မှာ 808 Bass တွေ တုန်ခါနေတယ်";
    const clusters = segmentBurmeseGraphemes(burmeseLine);
    expect(clusters.length).toBeGreaterThan(10);
    // No standalone trailing Myanmar mark cluster (e.g. orphan ် or ့ or ာ)
    for (const c of clusters) {
      expect(/^[\u102B-\u1030\u1032\u1036-\u103A\u103C-\u103E\u1087-\u108D]+$/.test(c)).toBe(
        false,
      );
    }

    const wrapped = wrapGraphemeSafeLines(burmeseLine, (s) => s.length * 14, 260);
    expect(wrapped.length).toBeGreaterThan(1);
    expect(wrapped.join(" ")).toContain("ရန်ကုန်ညရဲ့");

    expect(formatSrtTimestamp(8.5)).toBe("00:00:08,500");
    expect(formatSrtTimestamp(3661.045)).toBe("01:01:01,045");

    const baseLyrics = [
      { id: "l1", startSec: 10.0, endSec: 14.0, text: burmeseLine, isHook: true },
      { id: "l2", startSec: 15.0, endSec: 19.0, text: "Straight out Yangon", isHook: false },
    ];
    const nudged = nudgeLyricTimestamp(baseLyrics, "l1", -0.1, "both");
    expect(nudged[0]!.startSec).toBe(9.9);
    expect(nudged[0]!.endSec).toBe(13.9);

    const varispeedScaled = scaleLyricsForVarispeed(baseLyrics, 0.98);
    expect(varispeedScaled[0]!.startSec).toBeCloseTo(10.0 / 0.98, 2);
    expect(varispeedScaled[0]!.endSec).toBeCloseTo(14.0 / 0.98, 2);

    const srt = lyricsToSrt(varispeedScaled);
    expect(srt).toContain("1\n00:00:10,204 --> 00:00:14,286");
    expect(srt).toContain(burmeseLine);

    const desc = injectBeatCreditIntoDescription(
      "Official Lyric Video",
      "Prod. Yangon 808",
      "free-for-profit-credit",
    );
    expect(desc).toContain("Beat Produced by Prod. Yangon 808");
    expect(desc).toContain("Free For Profit (With Credit)");
    // Idempotent injection
    expect(
      injectBeatCreditIntoDescription(desc, "Prod. Yangon 808", "free-for-profit-credit"),
    ).toBe(desc);
  });

  it("mixes channel intro voice tag with -4 dB beat ducking and applies 0.98x-1.02x varispeed", () => {
    const sr = 16_000;
    const beat = [new Float32Array(sr * 6).fill(0.8)];
    const tag = [new Float32Array(sr * 1).fill(0.1)];

    const mixed = mixChannelVoiceTagsPcm(beat, sr, tag, sr, {
      position: "intro",
      duckDb: -4,
    });
    // During intro tag window (~0.5s), beat is ducked (~0.8 * 10^(-4/20) + 0.1 ≈ 0.605)
    expect(mixed[0]![Math.round(sr * 0.5)]!).toBeLessThan(0.66);
    // After tag completes (~3.0s), beat recovers to full 0.8
    expect(mixed[0]![Math.round(sr * 3.0)]!).toBeCloseTo(0.8, 3);

    expect(clampVarispeedRate(0.95)).toBe(0.98);
    expect(clampVarispeedRate(1.1)).toBe(1.02);

    const stretched = resampleChannelsVarispeed(beat, 0.98);
    expect(stretched[0]!.length).toBeGreaterThan(beat[0]!.length);
  });

  it("renders burned-in Burmese karaoke overlay in drawMusicVideoFrame without splitting lines", () => {
    const { ctx, drawnTexts } = createMockCanvas2d();
    const meta = {
      ...createInitialTrackMeta(),
      title: "မိုးရွာည",
      artist: "ALICE",
      durationSec: 60,
    };
    const config = {
      ...createDefaultRenderConfig(),
      lyrics: [
        {
          id: "h1",
          startSec: 2,
          endSec: 8,
          text: "အမှောင်ထုထဲက အလင်းတန်း — ငါတို့အသံတွေ မိုးထိပျံ",
          isHook: true,
        },
      ],
    };

    drawMusicVideoFrame(
      ctx,
      {
        width: 1920,
        height: 1080,
        meta,
        config,
        analysis: null,
        coverImage: null,
      },
      5.0,
    );

    expect(
      drawnTexts.some((txt) => txt.includes("အမှောင်ထုထဲက")),
    ).toBe(true);
  });

  it("enforces auth/CSRF/payload guards and supports Auto-Transcribe, Forced-Align, and transient BYOK on POST /api/music-video/transcribe", async () => {
    const sampleWav = encodePcm16MonoWav(new Float32Array(16_000).fill(0.05), 16_000);
    const sampleB64 = arrayBufferToBase64(sampleWav);

    // 1. Missing CSRF fails
    const noCsrfReq = new NextRequest("http://localhost:3000/api/music-video/transcribe", {
      method: "POST",
      body: JSON.stringify({ audioBase64: sampleB64 }),
    });
    const noCsrfRes = await transcribePOST(noCsrfReq);
    expect(noCsrfRes.status).toBe(403);

    const headers = await mkSessionHeaders("mv-p2@alice.test");

    // 2. Oversized > 3.5 MB decoded audio fails cleanly
    const oversizedB64 = Buffer.alloc(MAX_TRANSCRIBE_PAYLOAD_BYTES + 1024, 1).toString("base64");
    expect(mvTranscribeRequestSchema.safeParse({ audioBase64: oversizedB64 }).success).toBe(true);
    const oversizedReq = new NextRequest("http://localhost:3000/api/music-video/transcribe", {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({
        mode: "transcribe",
        audioBase64: oversizedB64,
        audioMimeType: "audio/wav",
      }),
    });
    const oversizedRes = await transcribePOST(oversizedReq);
    expect(oversizedRes.status).toBe(413);

    // 3. Auto-Transcribe Mode + Beat Credit + Transient BYOK (never written to DB)
    const transcribeReq = new NextRequest("http://localhost:3000/api/music-video/transcribe", {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({
        mode: "transcribe",
        audioBase64: sampleB64,
        audioMimeType: "audio/wav",
        durationSec: 20,
        title: "Yangon Rain",
        artist: "ALICE",
        bpm: 92,
        beatProducer: "Prod. Kyaw Gyi",
        licenseType: "free-for-profit-credit",
        byokGeminiKey: "AIzaTransientTestKey1234567890",
      }),
    });
    const transcribeRes = await transcribePOST(transcribeReq);
    expect(transcribeRes.status).toBe(200);
    const tJson = await transcribeRes.json();
    expect(tJson.keySource).toBe("byok");
    expect(tJson.result.lyrics.length).toBeGreaterThanOrEqual(2);
    expect(tJson.result.youtubeSeo.titles.length).toBeGreaterThanOrEqual(1);
    expect(tJson.result.youtubeSeo.description).toContain("Prod. Kyaw Gyi");

    const storedKeysRes = await keysGET(
      new NextRequest("http://localhost:3000/api/keys", { headers }),
    );
    expect(storedKeysRes.status).toBe(200);
    const storedKeys = await storedKeysRes.json();
    expect(storedKeys.storage).toBe("local-only");
    expect(storedKeys.keys.gemini.set).toBe(false);
    expect(JSON.stringify(storedKeys)).not.toContain("AIzaTransientTestKey1234567890");

    // 4. Forced-Alignment Mode preserves raw Burmese & English lines
    const alignReq = new NextRequest("http://localhost:3000/api/music-video/transcribe", {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({
        mode: "align",
        audioBase64: sampleB64,
        audioMimeType: "audio/wav",
        durationSec: 18,
        rawLyrics: "ပထမစာကြောင်း\nHook — ဒုတိယစာကြောင်း",
      }),
    });
    const alignRes = await transcribePOST(alignReq);
    expect(alignRes.status).toBe(200);
    const aJson = await alignRes.json();
    expect(aJson.result.mode).toBe("align");
    expect(aJson.result.lyrics.map((l: { text: string }) => l.text)).toEqual([
      "ပထမစာကြောင်း",
      "Hook — ဒုတိယစာကြောင်း",
    ]);
    expect(aJson.result.lyrics[1].isHook).toBe(true);

    // 5. Live Gemini fetch path (AI_MOCK=false) handles structured response cleanly
    process.env.AI_MOCK = "false";
    globalThis.fetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      lyrics: [
                        { startSec: 1.2, endSec: 4.8, text: "မင်္ဂလာပါ ရန်ကုန်", isHook: false },
                      ],
                      detectedMoodId: "yangon-boombap",
                      subGenre: "Yangon Boom-Bap",
                      youtubeSeo: {
                        titles: ["ALICE - Yangon Boom-Bap (Official Lyric Video)"],
                        description: "Yangon underground anthem.",
                        tags: ["Myanmar Hip Hop", "Burmese Rap"],
                      },
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const liveReq = new NextRequest("http://localhost:3000/api/music-video/transcribe", {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({
        mode: "transcribe",
        audioBase64: sampleB64,
        audioMimeType: "audio/wav",
        byokGeminiKey: "AIzaLiveTestKey1234567890",
      }),
    });
    const liveRes = await transcribePOST(liveReq);
    expect(liveRes.status).toBe(200);
    const liveJson = await liveRes.json();
    expect(liveJson.provider).toBe("gemini");
    expect(liveJson.result.lyrics[0].text).toBe("မင်္ဂလာပါ ရန်ကုန်");
  });

  it("maintains strict 1:1 EN/MY i18n parity for Module 2 keys and SSR renders Module 2 Studio panels", () => {
    const enKeys = Object.keys(en).filter((k) => k.startsWith("mv."));
    const myKeys = Object.keys(my).filter((k) => k.startsWith("mv."));
    expect(enKeys).toEqual(myKeys);
    expect(enKeys.some((k) => k.startsWith("mv.lyrics."))).toBe(true);
    expect(enKeys.some((k) => k.startsWith("mv.seo."))).toBe(true);
    expect(enKeys.some((k) => k.startsWith("mv.protection."))).toBe(true);

    const htmlEn = renderToStaticMarkup(React.createElement(MusicVideoStudio, { locale: "en" }));
    const htmlMy = renderToStaticMarkup(React.createElement(MusicVideoStudio, { locale: "my" }));
    expect(htmlEn).toContain("mv-lyrics-panel");
    expect(htmlEn).toContain("mv-freebeat-panel");
    expect(htmlEn).toContain("mv-btn-transcribe");
    expect(htmlEn).toContain("mv-btn-download-srt");
    expect(htmlMy).toContain("AI စာသားဖော်ခြင်းနှင့် Forced Alignment");
  });
});
