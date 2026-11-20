import { buildFallbackRecapPlan, type RecapPlan } from "@alice/core/pipeline";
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

export const mockRecapScriptAdapter: RecapScriptAdapter = {
  id: "mock",
  async plan(input, opts): Promise<RecapPlan> {
    if (opts?.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    return buildFallbackRecapPlan(input.durationSeconds, "Mock Recap Highlights");
  },
};

export const mockTtsAdapter: TtsAdapter = {
  id: "mock",
  async synthesize(input, opts) {
    if (opts?.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const estSec = Math.max(2, Math.min(60, Math.ceil(input.text.length / 15)));
    const sampleRate = 16_000;
    const numSamples = Math.min(sampleRate * 4, estSec * 1600);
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
    return { audio: buf, seconds: estSec };
  },
};
