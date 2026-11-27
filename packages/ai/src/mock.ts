import {
  buildFallbackRecapPlan,
  sanitizeMovieTitle,
  type RecapPlan,
} from "@alice/core/pipeline";
import type { RecapScriptAdapter, Segment, SttAdapter, TranslateAdapter, TtsAdapter } from "./types";

const MOCK_LINES_EN = [
  "Welcome back! Today we break down the key moments from this story.",
  "Notice how the main character makes a surprising choice right at the start.",
  "Every detail here sets up the turning point in the second half.",
  "Look closely at what happens when the secret finally comes out.",
  "In the final scene, everything comes together with an unforgettable twist.",
  "Thanks for watching — let us know what you think in the comments.",
];

const MOCK_TRANSLATIONS: Record<string, string[]> = {
  my: [
    "ပြန်လည်ကြိုဆိုပါတယ် — ဒီဇာတ်လမ်းရဲ့ အဓိကအချက်တွေကို ကြည့်ကြရအောင်။",
    "အစပိုင်းမှာတင် အဓိကဇာတ်ကောင်ရဲ့ ထူးခြားတဲ့ ဆုံးဖြတ်ချက်ကို တွေ့ရမှာပါ။",
    "ဒီအသေးစိတ်တွေက ဒုတိယပိုင်း အလှည့်အပြောင်းအတွက် အခြေခံဖြစ်ပါတယ်။",
    "လျှို့ဝှက်ချက် ပေါ်ထွက်လာတဲ့အချိန် ဘာဖြစ်လဲဆိုတာ သေချာကြည့်ပါ။",
    "နောက်ဆုံးအခန်းမှာ မထင်မှတ်ထားတဲ့ အလှည့်အပြောင်းနဲ့ အဆုံးသတ်သွားပါတယ်။",
    "ကြည့်ရှုပေးလို့ ကျေးဇူးတင်ပါတယ် — မှတ်ချက်ရေးပေးခဲ့ပါဦး။",
  ],
  th: [
    "ยินดีต้อนรับกลับมา วันนี้เราจะสรุปช่วงสำคัญของเรื่องนี้กัน",
    "สังเกตการตัดสินใจที่น่าประหลาดใจของตัวละครหลักตั้งแต่ต้นเรื่อง",
    "ทุกรายละเอียดตรงนี้ปูทางไปสู่จุดเปลี่ยนสำคัญในช่วงครึ่งหลัง",
    "ลองดูให้ดีว่าเกิดอะไรขึ้นเมื่อความลับถูกเปิดเผยออกมา",
    "ในฉากสุดท้าย ทุกอย่างคลี่คลายด้วยจุดหักมุมที่คาดไม่ถึง",
    "ขอบคุณที่รับชม แล้วคอมเมนต์บอกความคิดเห็นกันได้เลย",
  ],
};

export const mockSttAdapter: SttAdapter = {
  id: "mock",
  async transcribe(input, opts) {
    if (opts?.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const totalSec = Math.max(8, Math.min(900, input.durationHintSec ?? 30));
    const count = Math.max(3, Math.min(MOCK_LINES_EN.length, Math.round(totalSec / 5)));
    const slice = totalSec / count;

    const segments: Segment[] = Array.from({ length: count }, (_, i) => ({
      start: Number((i * slice).toFixed(2)),
      end: Number(((i + 1) * slice - 0.15).toFixed(2)),
      text: MOCK_LINES_EN[i % MOCK_LINES_EN.length]!,
    }));

    return {
      segments,
      language: input.languageCode ?? "en",
    };
  },
  async healthCheck() {
    return { ok: true, message: "Mock STT ready (AI_MOCK=true)" };
  },
};

export const mockTranslateAdapter: TranslateAdapter = {
  id: "mock",
  async translate(input, opts) {
    if (opts?.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const targetList = MOCK_TRANSLATIONS[input.to];
    const segments: Segment[] = input.segments.map((seg, idx) => ({
      ...seg,
      translated: targetList
        ? targetList[idx % targetList.length]!
        : input.to === input.from
          ? seg.text
          : `[${input.to}] ${seg.text}`,
    }));
    return { segments };
  },
  async healthCheck() {
    return { ok: true, message: "Mock Translate ready (AI_MOCK=true)" };
  },
};

const MOCK_PRO_STORY_BEATS: Record<string, { hook: string; beats: string[] }> = {
  my: {
    hook: "မထင်မှတ်ထားတဲ့ အလှည့်အပြောင်းတစ်ခုက ဇာတ်လမ်းတစ်ခုလုံးကို ပြောင်းလဲပစ်လိုက်ပါတယ်။",
    beats: [
      "ဇာတ်လမ်းရဲ့ အစမှာပဲ အဓိကဇာတ်ကောင်ဟာ ဘဝကို ပြောင်းလဲစေမယ့် ဆုံးဖြတ်ချက်တစ်ခုကို ချလိုက်ပါတယ်။",
      "အခြေအနေတွေ တင်းမာလာချိန်မှာ ဖုံးကွယ်ထားတဲ့ လျှို့ဝှက်ချက်တစ်ခု ပေါ်ထွက်လာပါတော့တယ်။",
      "နောက်ဆုံးအခန်းမှာတော့ မထင်မှတ်ထားတဲ့ အဖြစ်အပျက်နဲ့ ဇာတ်သိမ်းသွားပါတယ်။",
    ],
  },
  th: {
    hook: "จุดหักมุมที่คาดไม่ถึงกำลังจะเปลี่ยนเรื่องราวทั้งหมดไปตลอดกาล",
    beats: [
      "ในช่วงเปิดเรื่อง ตัวละครหลักต้องเผชิญกับการตัดสินใจครั้งสำคัญที่เปลี่ยนชีวิต",
      "เมื่อสถานการณ์ตึงเครียดขึ้น ความลับที่ซ่อนไว้ก็เริ่มถูกเปิดเผยออกมา",
      "และในฉากสุดท้าย ทุกอย่างคลี่คลายด้วยบทสรุปที่ไม่มีใครคาดคิด",
    ],
  },
  en: {
    hook: "One unexpected decision turns the entire story upside down.",
    beats: [
      "At the opening scene, the protagonist faces a choice that changes everything.",
      "As tension rises halfway through, a hidden secret finally comes to light.",
      "In the climax, an unforgettable twist brings the whole journey full circle.",
    ],
  },
};

export const mockRecapScriptAdapter: RecapScriptAdapter = {
  id: "mock",
  async plan(input, opts): Promise<RecapPlan> {
    if (opts?.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const cleanHint =
      sanitizeMovieTitle(input.movieContext?.title || input.titleHint) ||
      (input.mode === "PRO"
        ? input.lang === "my"
          ? "ဇာတ်လမ်းအကျဉ်း (Visual Recap)"
          : "Visual Story Recap"
        : "Mock Recap Highlights");
    const base = buildFallbackRecapPlan(input.durationSeconds, cleanHint, input.targetLength);
    if (input.mode !== "PRO") return base;

    const story = MOCK_PRO_STORY_BEATS[input.lang] ?? MOCK_PRO_STORY_BEATS.en!;
    const leadChar = input.movieContext?.characters?.[0]?.trim();
    const localizedTitle =
      input.lang === "my"
        ? cleanHint === "ဇာတ်လမ်းအကျဉ်း (Visual Recap)"
          ? cleanHint
          : `${cleanHint} — ဇာတ်လမ်းအကျဉ်း`
        : cleanHint;
    const localizedHook =
      input.lang === "my" && cleanHint && !cleanHint.includes("ဇာတ်လမ်း")
        ? `${cleanHint} — ${story.hook}`
        : story.hook;
    return {
      ...base,
      title: localizedTitle,
      hook: localizedHook,
      visualAnalyzed: true,
      keep: base.keep.map((range, idx) => {
        const beat = story.beats[idx % story.beats.length]!;
        if (idx === 0 && leadChar && input.lang === "my") {
          return {
            ...range,
            narration: `${leadChar} ပါဝင်တဲ့ ${beat}`,
          };
        }
        return {
          ...range,
          narration: beat,
        };
      }),
    };
  },
};

export const mockTtsAdapter: TtsAdapter = {
  id: "mock",
  async synthesize(input, opts) {
    if (opts?.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const rate = Math.max(0.5, Math.min(2, input.rate ?? 1));
    const estSec = Math.max(1, Math.min(60, Math.ceil(input.text.length / (15 * rate))));
    const sampleRate = 16_000;
    const numSamples = Math.min(sampleRate * 4, Math.max(1600, estSec * 1600));
    const dataBytes = numSamples * 2;
    const buf = Buffer.alloc(44 + dataBytes);
    buf.write("RIFF", 0, "ascii");
    buf.writeUInt32LE(36 + dataBytes, 4);
    buf.write("WAVE", 8, "ascii");
    buf.write("fmt ", 12, "ascii");
    buf.writeUInt32LE(16, 16);
    buf.writeUInt16LE(1, 20);
    buf.writeUInt16LE(1, 22);
    buf.writeUInt32LE(sampleRate, 24);
    buf.writeUInt32LE(sampleRate * 2, 28);
    buf.writeUInt16LE(2, 32);
    buf.writeUInt16LE(16, 34);
    buf.write("data", 36, "ascii");
    buf.writeUInt32LE(dataBytes, 40);
    // Gentle soft audible tone shifted by pitch so browser voice preview has real sound
    const pitchOffset = Number.isFinite(input.pitch) ? Number(input.pitch) : 0;
    const freq = Math.max(180, Math.min(680, 330 + pitchOffset * 12));
    for (let i = 0; i < numSamples; i += 1) {
      const env = Math.min(1, i / 400) * Math.min(1, (numSamples - i) / 400);
      const sample = Math.round(Math.sin((2 * Math.PI * freq * i) / sampleRate) * 2400 * env);
      buf.writeInt16LE(sample, 44 + i * 2);
    }
    return { audio: buf, seconds: estSec };
  },
};
