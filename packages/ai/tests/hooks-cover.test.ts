import { describe, expect, it, vi } from "vitest";
import {
  generateAiPosterCover,
  generatePosterHooks,
  KeyPool,
  renderCinematicFallbackPosterPng,
} from "../src/index";

describe("Step 4 auto hooks & AI cover generation (@alice/ai)", () => {
  const sampleContext = {
    title: "The Room Below",
    genre: "horror" as const,
    vibeSummary: "Dark haunted house mystery with suspenseful twists",
    toneKeywords: ["dark", "suspense", "eerie"],
    suggestedTone: "horror" as const,
    suggestedBgm: "horror-ambient" as const,
    characters: ["Elena", "Marcus"],
    plotContext: "Elena unlocks a hidden basement chamber with horrifying secrets.",
    source: "mock" as const,
  };

  it("generates movie-specific Burmese & English hooks and avoids generic titleTag", async () => {
    const myHooks0 = await generatePosterHooks({
      title: "The.Room.Below.2026.1080p.mp4",
      movieContext: sampleContext,
      lang: "my",
      variationSeed: 0,
      aiMock: true,
    });
    expect(myHooks0.titleTag).toBe("The Room Below 2026");
    expect(myHooks0.titleTag).not.toBe("Movie Recap (2026)");
    expect(myHooks0.hookLine1).toMatch(/[\u1000-\u109F]/);
    expect(myHooks0.hookLine2.length).toBeGreaterThan(3);

    const myHooks1 = await generatePosterHooks({
      title: "The Room Below",
      movieContext: sampleContext,
      lang: "my",
      variationSeed: 1,
      aiMock: true,
    });
    expect(`${myHooks1.hookLine1}|${myHooks1.hookLine2}`).not.toBe(
      `${myHooks0.hookLine1}|${myHooks0.hookLine2}`,
    );

    const enHooks = await generatePosterHooks({
      title: "The Room Below",
      movieContext: sampleContext,
      lang: "en",
      variationSeed: 0,
      aiMock: true,
    });
    expect(enHooks.titleTag).toBe("The Room Below");
    expect(enHooks.hookLine1.length).toBeGreaterThan(5);
    expect(enHooks.hookLine2.length).toBeGreaterThan(5);
  });

  it("parses Gemini LLM JSON hooks when live key + fetch mock are provided", async () => {
    const pool = new KeyPool({ keys: ["AIzaFakeTestKey123456"] });
    const mockFetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      titleTag: "The Room Below",
                      hookLine1: "မြေအောက်ခန်းထဲက ကြောက်မက်ဖွယ် အသံ",
                      hookLine2: "Elena နောက်ဆုံး ဘာတွေ့သွားမလဲ?",
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    ) as unknown as typeof fetch;

    const res = await generatePosterHooks({
      title: "The Room Below",
      movieContext: sampleContext,
      lang: "my",
      variationSeed: 2,
      aiMock: false,
      geminiPool: pool,
      fetchImpl: mockFetch,
    });
    expect(res.provider).toBe("gemini");
    expect(res.titleTag).toBe("The Room Below");
    expect(res.hookLine1).toContain("မြေအောက်ခန်း");
  });

  it("creates valid high-contrast 9:16 fallback PNG cover and accepts Gemini image bytes", async () => {
    const png = renderCinematicFallbackPosterPng({
      width: 90,
      height: 160,
      genre: "horror",
      seedText: "The Room Below",
    });
    expect(png.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    expect(png.readUInt32BE(16)).toBe(90);
    expect(png.readUInt32BE(20)).toBe(160);

    const fallbackCover = await generateAiPosterCover({
      title: "The Room Below",
      movieContext: sampleContext,
      hookLine1: "Dark Secret",
      lang: "en",
      aiMock: true,
    });
    expect(fallbackCover.provider).toBe("cinematic-fallback");
    expect(fallbackCover.format).toBe("png");
    expect(fallbackCover.bytes.subarray(0, 4)).toEqual(Buffer.from([137, 80, 78, 71]));

    const fakeJpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(1024, 7)]);
    const pool = new KeyPool({ keys: ["AIzaFakeImageKey987654"] });
    const mockFetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    inlineData: {
                      mimeType: "image/jpeg",
                      data: fakeJpg.toString("base64"),
                    },
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    ) as unknown as typeof fetch;

    const aiCover = await generateAiPosterCover({
      title: "The Room Below",
      movieContext: sampleContext,
      customPrompt: "blood moon window silhouette",
      lang: "en",
      aiMock: false,
      geminiPool: pool,
      fetchImpl: mockFetch,
    });
    expect(aiCover.format).toBe("jpg");
    expect(aiCover.provider).toContain("gemini");
    expect(aiCover.bytes.subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
  });
});
