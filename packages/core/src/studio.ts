import type { JobMode } from "./credit";

export const STUDIO_WORKFLOW_MODES = ["SUBTITLE", "AI", "PRO", "DUBBING"] as const;
export type StudioWorkflowMode = (typeof STUDIO_WORKFLOW_MODES)[number];
export type StudioAccountMode = "byok" | "credits";
export type NarrativePov = "third_person" | "first_person" | "multi_character";
export const NARRATIVE_POVS = ["third_person", "first_person", "multi_character"] as const satisfies readonly NarrativePov[];

export const ENDING_STYLES = ["human-nature", "transformation", "question", "true-fact", "lighthearted"] as const;
export type EndingStyle = (typeof ENDING_STYLES)[number];
export const ENDING_STYLE_LABELS: Record<EndingStyle, { my: string; en: string }> = {
  "human-nature": { my: "လူ့သဘာဝ နှိုင်းယှဉ်", en: "Human Nature Comparison" },
  transformation: { my: "ပြောင်းလဲမှု ပြန်ချုပ်", en: "Character Arc / Transformation Summary" },
  question: { my: "မေးခွန်း ပိတ်", en: "Provocative Closing Question" },
  "true-fact": { my: "တကယ့်အဖြစ်မှန် အပို", en: "Behind-the-Scenes / Real-World Fact Bonus" },
  lighthearted: { my: "ပေါ့ပေါ့ပါးပါး ပိတ်", en: "Lighthearted / Witty Wrap-up" },
};

export const STUDIO_MODE_METADATA: ReadonlyArray<{
  mode: StudioWorkflowMode;
  titleKey: string;
  descKey: string;
}> = [
  { mode: "SUBTITLE", titleKey: "studio.modeTitle.SUBTITLE", descKey: "studio.modeDesc.SUBTITLE" },
  { mode: "AI", titleKey: "studio.modeTitle.AI", descKey: "studio.modeDesc.AI" },
  { mode: "PRO", titleKey: "studio.modeTitle.PRO", descKey: "studio.modeDesc.PRO" },
  { mode: "DUBBING", titleKey: "studio.modeTitle.DUBBING", descKey: "studio.modeDesc.DUBBING" },
];

export function narrativePovPromptInstruction(pov: NarrativePov = "third_person", lang = "en"): string {
  const burmese = lang === "my";
  switch (pov) {
    case "first_person":
      return burmese
        ? "ရေးသားမှုအားလုံးကို အဓိကဇာတ်ကောင်၏ ပထမပုဂ္ဂိုလ်အသံဖြင့် ရေးပါ။ ဇာတ်ကောင်က 'ကျွန်တော်/ကျွန်မ/ငါ' ဟု ကိုယ်တိုင်ပြောသကဲ့သို့ ခံစားချက်နှင့် သိရှိမှုကို ကန့်သတ်ရေးသားပါ။ အပြင်မှ narrator အသံ မသုံးပါနှင့်။"
        : "Write entirely in the main character's first-person voice. Use I/me and limit narration to that character's feelings and knowledge; do not use an outside narrator voice.";
    case "multi_character":
      return burmese
        ? "ဇာတ်ကောင်တစ်ဦးချင်းစီအတွက် MALE/FEMALE သီးခြားအသံ သတ်မှတ်ပြီး အပြန်အလှန်ပြောဆိုသည့် dialogue ပုံစံဖြင့် ရေးပါ။ ဇာတ်ကောင်အမည် သို့မဟုတ် speaker label ကို ရှင်းလင်းစွာဖော်ပြပါ၊ လိုအပ်သည့်နေရာတွင်သာ narrator ကို သုံးပါ။"
        : "Write as interactive multi-speaker dialogue. Assign distinct MALE/FEMALE voices to characters, clearly identify each character or speaker, and use a narrator only where useful.";
    default:
      return burmese
        ? "ဇာတ်လမ်းကို အပြင်မှကြည့်သည့် တတိယပုဂ္ဂိုလ် storyteller/review အသံတစ်သံတည်းဖြင့် အချက်အလက်တိကျစွာ အကျဉ်းချုပ်ပါ။ ဇာတ်ကောင်၏ ပထမပုဂ္ဂိုလ်အသံ မသုံးပါနှင့်။"
        : "Use one objective third-person storyteller/review voice, summarizing the story from outside. Do not narrate as a character in first person.";
  }
}

export type StudioAccessStatus = {
  mode: StudioAccountMode;
  allowed: boolean;
  reason: "ready" | "keys_required" | "credits_required";
};

/** Pure access policy shared by Studio UI and tests. API routes remain authoritative for billing. */
export function getStudioAccessStatus(input: {
  mode: StudioAccountMode;
  hasPrimaryByokKey: boolean;
  credits: number | null | undefined;
  minimumVideoCost?: number;
  unlimited?: boolean;
}): StudioAccessStatus {
  if (input.mode === "byok") {
    return input.hasPrimaryByokKey
      ? { mode: input.mode, allowed: true, reason: "ready" }
      : { mode: input.mode, allowed: false, reason: "keys_required" };
  }
  const minimum = Math.max(1, input.minimumVideoCost ?? 1);
  const funded = Boolean(input.unlimited) || (typeof input.credits === "number" && input.credits >= minimum);
  return funded
    ? { mode: input.mode, allowed: true, reason: "ready" }
    : { mode: input.mode, allowed: false, reason: "credits_required" };
}

/** Preserve legacy MANUAL payloads while keeping it outside the four visible workflow modes. */
export function isStudioPayloadMode(mode: string): mode is JobMode {
  return mode === "MANUAL" || (STUDIO_WORKFLOW_MODES as readonly string[]).includes(mode);
}
