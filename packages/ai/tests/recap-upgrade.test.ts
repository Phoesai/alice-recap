import { describe, expect, it, vi } from "vitest";
import {
  createAiRegistry,
  ensureProRecapLocalized,
  inferHeuristicMovieContext,
} from "../src/index";

describe("AI Movie Context, PRO localization, and Script Condensation", () => {
  it("infers heuristic movie vibe and injects movieContext into real translation prompts", async () => {
    const ctx = inferHeuristicMovieContext("The Room Below (2026)", "heuristic");
    expect(ctx.suggestedTone).toBe("horror");
    expect(ctx.suggestedBgm).toBe("horror-ambient");

    let capturedBody = "";
    const mockFetch = (async (_url: unknown, init?: RequestInit) => {
      capturedBody = String(init?.body ?? "");
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      segments: [{ i: 0, text: "မြေအောက်ခန်းထဲကို မဝင်ပါနဲ့။" }],
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    const ai = createAiRegistry({
      aiMock: false,
      geminiApiKey: "AIzaSyMockStudioUpgradeKey12345",
      fetchImpl: mockFetch,
    });

    const tr = await ai.translate({
      segments: [{ start: 0, end: 3, text: "Do not enter the basement." }],
      from: "en",
      to: "my",
      style: "recap",
      movieContext: ctx,
    });
    expect(tr.segments[0]?.translated).toBe("မြေအောက်ခန်းထဲကို မဝင်ပါနဲ့။");
    expect(capturedBody).toContain("The Room Below");
    expect(capturedBody).toContain("horror");
  });

  it("localizes PRO English fallback title, hook, and beats into Burmese in a single batch", async () => {
    const translateCalls: Array<{ texts: string[] }> = [];
    const localized = await ensureProRecapLocalized({
      plan: {
        keep: [
          { start: 0, end: 8, narration: "A strange noise echoes from the basement." },
          { start: 20, end: 30, narration: "သူမက တံခါးကို ဖွင့်ကြည့်လိုက်တယ်။" },
        ],
        order: [0, 1],
        title: "the-room-below.mp4",
        hook: "Something hides downstairs.",
      },
      sourceSegments: [],
      sourceLanguage: "en",
      targetLang: "my",
      titleHint: "The Room Below (2026)",
      translateFn: async (input) => {
        translateCalls.push({ texts: input.segments.map((s) => s.text) });
        return {
          segments: input.segments.map((s) => ({
            ...s,
            translated:
              s.text === "The Room Below (2026)"
                ? "အောက်ထပ်အခန်း (၂၀၂၆)"
                : s.text === "Something hides downstairs."
                  ? "အောက်ထပ်မှာ ထူးဆန်းတဲ့အရာတစ်ခု ပုန်းအောင်းနေတယ်။"
                  : "မြေအောက်ခန်းထဲကနေ ထူးဆန်းတဲ့အသံတစ်ခု ထွက်လာတယ်။",
          })),
        };
      },
    });

    expect(translateCalls).toHaveLength(1);
    // Already-Burmese beat #2 should not be re-translated!
    expect(translateCalls[0]?.texts).toEqual([
      "The Room Below (2026)",
      "Something hides downstairs.",
      "A strange noise echoes from the basement.",
    ]);
    expect(localized.title).not.toContain(".mp4");
    expect(localized.title).toBe("အောက်ထပ်အခန်း (၂၀၂၆)");
    expect(localized.keep[0]?.narration).toBe("မြေအောက်ခန်းထဲကနေ ထူးဆန်းတဲ့အသံတစ်ခု ထွက်လာတယ်။");
    expect(localized.keep[1]?.narration).toBe("သူမက တံခါးကို ဖွင့်ကြည့်လိုက်တယ်။");
  });

  it("condenses recap script beats to fit target duration in mock mode", async () => {
    const ai = createAiRegistry({ aiMock: true });
    const longLine = "ဒီဇာတ်လမ်းရဲ့ အဓိက ဇာတ်ကောင်ဟာ ညသန်းခေါင်အချိန်မှာ ".repeat(6);
    const out = await ai.condenseScript({
      title: "The Room Below",
      hook: "Midnight terror",
      items: [
        { index: 0, text: longLine },
        { index: 1, text: longLine },
      ],
      targetSeconds: 18,
      lang: "my",
      speechRate: 1,
    });
    expect(out.items).toHaveLength(2);
    expect(out.items[0]!.text.length).toBeLessThan(longLine.length);
  });

  it("lookupMovieContext caches results for 30 days across calls", async () => {
    const fetchSpy = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      title: "Parasite",
                      genre: "mystery",
                      suggestedTone: "mystery",
                      suggestedBgm: "mystery-pad",
                      vibeSummary: "Dark social satire thriller.",
                      toneKeywords: ["sharp", "tense"],
                      characters: ["Ki-taek", "Ki-woo"],
                      plotContext: "A poor family infiltrates a wealthy household.",
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const ai = createAiRegistry({
      aiMock: false,
      geminiApiKey: "AIzaSyMockMovieLookupKey12345",
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });

    const first = await ai.lookupMovieContext({ title: "Parasite" });
    const second = await ai.lookupMovieContext({ title: "Parasite" });
    expect(first.characters).toContain("Ki-taek");
    expect(second.title).toBe("Parasite");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("enforces 3–5 min cap and target-language constraints in PRO Visual Recap planner", async () => {
    let capturedSystem = "";
    const fetchSpy = vi.fn(async (_url: unknown, init?: RequestInit) => {
      capturedSystem = String(init?.body ?? "");
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      title: "အောက်ထပ်အခန်း (၂၀၂၆)",
                      hook: "ညသန်းခေါင်အချိန်မှာ မထင်မှတ်ထားတဲ့ လျှို့ဝှက်ချက်တစ်ခု ပေါ်ပေါက်လာတယ်။",
                      keep: [
                        { start: 0, end: 120, narration: "Elena ဟာ အိမ်ဟောင်းကြီးဆီ ရောက်လာပါတယ်။" },
                        { start: 200, end: 360, narration: "အောက်ထပ်တံခါးနောက်က အသံတွေကို ကြားလိုက်ရတယ်။" },
                        { start: 500, end: 700, narration: "နောက်ဆုံးမှာ အမှန်တရားကို ရှာတွေ့သွားပါတယ်။" },
                      ],
                      order: [0, 1, 2],
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const ai = createAiRegistry({
      aiMock: false,
      geminiApiKey: "AIzaSyMockProRecapPromptKey12345",
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });

    const ctx = inferHeuristicMovieContext("The Room Below (2026)", "heuristic");
    ctx.characters = ["Elena", "Marcus"];
    const plan = await ai.planRecap({
      segments: [{ start: 0, end: 1500, text: "A 25-minute horror mystery." }],
      durationSeconds: 1500,
      mode: "PRO",
      lang: "my",
      titleHint: "The Room Below (2026)",
      movieContext: ctx,
      targetLength: "standard",
    });

    expect(capturedSystem).toContain("180s and 300s");
    expect(capturedSystem).toContain("~450–750 words");
    expect(capturedSystem).toContain("Elena, Marcus");
    expect(capturedSystem).toContain("Burmese");

    const totalKept = plan.keep.reduce((sum, k) => sum + (k.end - k.start), 0);
    expect(totalKept).toBeLessThanOrEqual(300.25);
    expect(plan.title).toBe("အောက်ထပ်အခန်း (၂၀၂၆)");
  });
});
