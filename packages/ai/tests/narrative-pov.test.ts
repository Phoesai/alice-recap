import { describe, expect, it } from "vitest";
import { buildRecapSystemInstruction, createGeminiRecapAdapter } from "../src/recap/script";
import { buildDubbingSystemPrompt } from "../src/dubbing/script";
import { buildTranslationSystemPrompt } from "../src/translate/common";

describe("narrative POV prompt wiring", () => {
  it("adapts recap script instructions for Burmese and English POVs", () => {
    const base = { mode: "PRO" as const, durationSeconds: 600, hasVisualFrames: false };
    const myFirst = buildRecapSystemInstruction({ ...base, lang: "my", narrativePov: "first_person" });
    const enThird = buildRecapSystemInstruction({ ...base, lang: "en", narrativePov: "third_person" });
    const myMulti = buildRecapSystemInstruction({ ...base, lang: "my", narrativePov: "multi_character" });
    expect(myFirst).toContain("ပထမပုဂ္ဂိုလ်");
    expect(enThird).toContain("objective third-person");
    expect(myMulti).toContain("MALE/FEMALE");
    expect(myMulti).toContain("natural spoken-storytelling cadence");
    expect(myMulti).toContain("avoid robotic AI clichés");
  });

  it("wires POV into recap translation and dialogue/dubbing prompts", () => {
    expect(buildTranslationSystemPrompt("en", "recap", undefined, undefined, "first_person")).toContain("first-person voice");
    expect(buildDubbingSystemPrompt("my", undefined, "multi_character")).toContain("MALE/FEMALE");
    expect(buildDubbingSystemPrompt("en", undefined, "third_person")).toContain("third-person storyteller");
  });
});

describe("Burmese Humanizer recap and subtitle prompts", () => {
  it("adds specific natural-storytelling rules while retaining names and strict recap JSON", () => {
    const recapPrompt = buildRecapSystemInstruction({
      mode: "PRO",
      lang: "my",
      durationSeconds: 1_200,
      hasVisualFrames: false,
      keepNames: ["Alice", "Yangon"],
    });
    expect(recapPrompt).toContain("ဒီနေ့မှာတော့ ကျွန်တော်တို့ ကြည့်ရှုသွားမှာကတော့...");
    expect(recapPrompt).toContain("မင်္ဂလာပါ ပရိသတ်ကြီးခင်ဗျာ...");
    expect(recapPrompt).toContain("နိဂုံးချုပ်အနေနဲ့ ပြောရမယ်ဆိုရင်...");
    expect(recapPrompt).toContain("စကားပြေ");
    expect(recapPrompt).toContain("Edge TTS Nilar / Thiha");
    expect(recapPrompt).toContain("ထို့အပြင်, ၎င်းနောက်, တစ်ဖန်, or အဆုံးသတ်တွင်");
    expect(recapPrompt).toContain("Alice, Yangon");
    expect(recapPrompt).toContain('Return strict JSON only: { "keep":');
    expect(recapPrompt).toContain("OPENING 60-SECOND HOOK");
    expect(recapPrompt).toContain("25–27 SECOND NARRATIVE BEATS");
    expect(recapPrompt).toContain('"ဒီနေ့မှာတော့ ကျွန်တော်တို့ ကြည့်ရှုသွားမှာကတော့..."');
    expect(recapPrompt).toContain('"မင်္ဂလာပါ ပရိသတ်ကြီးခင်ဗျာ..."');
    expect(recapPrompt).toContain("suggestedPersonalTake");
    expect(recapPrompt).toContain("thumbnail overlays");
    expect(recapPrompt).toContain("Burmese label");

    const subtitlePrompt = buildTranslationSystemPrompt("my", "recap", undefined, ["Alice"]);
    expect(subtitlePrompt).toContain("စကားပြေ");
    expect(subtitlePrompt).toContain("PROPER-NOUN GLOSSARY LOCK");
    expect(subtitlePrompt).toContain('{ "segments": [ { "i": 0, "text": "..." } ] }');

    const literalPrompt = buildTranslationSystemPrompt("my", "literal");
    expect(literalPrompt).toContain("preserve the source meaning and information");
    expect(literalPrompt).not.toContain("ဒီနေ့မှာတော့ ကျွန်တော်တို့ ကြည့်ရှုသွားမှာကတော့...");
  });

  it("parses same-call Creator Post Kit payloads while retaining their full structured fields", async () => {
    const postKit = {
      youtubeTitles: ["တစ်", "နှစ်", "သုံး"],
      youtubeDescription: "SEO မြန်မာဖော်ပြချက်",
      youtubeChapters: [{ timestamp: "00:00", title: "အစ" }],
      socialCaption: "TikTok နှင့် Facebook caption",
      hashtags: ["#မြန်မာ", "#MovieRecap"],
      thumbnailTexts: ["စကား တစ် နှစ်", "စကား သုံး လေး", "စကား ငါး ခြောက်"],
    };
    const adapter = createGeminiRecapAdapter({
      apiKey: "AIzaSyStructuredPostKitTest123",
      fetchImpl: (async () => new Response(JSON.stringify({
        candidates: [{ content: { parts: [{ text: JSON.stringify({
          keep: [{ start: 10, end: 20, narration: "ဇာတ်လမ်းစတင်သည်။" }],
          title: "ဇာတ်လမ်း",
          hook: "ဘယ်လိုဖြစ်မလဲ။",
          endingStyle: "question",
          suggestedPersonalTake: "ကိုယ်ပိုင်အမြင်တစ်ကြောင်း။",
          postKit,
        }) }] } }],
      }), { status: 200, headers: { "Content-Type": "application/json" } })) as typeof fetch,
    });
    const result = await adapter.plan({
      segments: [{ start: 0, end: 100, text: "A story begins." }],
      durationSeconds: 1_200,
      mode: "AI",
      lang: "my",
    });
    expect(result.endingStyle).toBe("question");
    expect(result.suggestedPersonalTake).toBe("ကိုယ်ပိုင်အမြင်တစ်ကြောင်း။");
    expect(result.postKit).toEqual(postKit);
  });

  it("parses Gemini's strict recap JSON and preserves valid clip timestamp ranges", async () => {
    const geminiResponse = {
      candidates: [{ content: { parts: [{ text: JSON.stringify({
        keep: [
          { start: 15.25, end: 25.5, narration: "အခန်းတံခါးက အလိုလို ပွင့်သွားတယ်။" },
          { start: 100.75, end: 116.25, narration: "သူမက အမှန်တရားကို ရှာတွေ့သွားတယ်။" },
        ],
        order: [0, 1],
        title: "လျှို့ဝှက်အခန်း",
        hook: "တံခါးနောက်မှာ ဘာရှိနေတာလဲ။",
      }) }] } }],
    };
    const adapter = createGeminiRecapAdapter({
      apiKey: "AIzaSyHumanizerPromptTest12345",
      fetchImpl: (async () => new Response(JSON.stringify(geminiResponse), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })) as typeof fetch,
    });

    const parsed = await adapter.plan({
      segments: [{ start: 0, end: 120, text: "A door opens by itself." }],
      durationSeconds: 1_200,
      mode: "PRO",
      lang: "my",
      keepNames: ["Alice"],
    });
    expect(parsed.keep.map(({ start, end }) => [start, end])).toEqual([
      [15.25, 25.5],
      [100.75, 116.25],
    ]);
    expect(parsed.order).toEqual([0, 1]);
    expect(parsed.title).toBe("လျှို့ဝှက်အခန်း");
    expect(parsed.endingStyle).toBe("human-nature");
    expect(parsed.postKit?.youtubeTitles).toHaveLength(3);
    expect(parsed.postKit?.youtubeChapters[0]?.timestamp).toBe("00:00");
  });
});
