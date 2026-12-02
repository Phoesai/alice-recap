export const MAX_VOICEOVER_CHARACTERS = 50_000;
export const MAX_VOICEOVER_CHUNK_CHARACTERS = 1_400;

export const VOICEOVER_VOICES = [
  { id: "my-yay-yint", name: "ရဲရင့်", gender: "male", myVoiceId: "my-thiha", enVoiceId: "en-guy" },
  { id: "my-aung-kyaw", name: "အောင်ကျော်", gender: "male", myVoiceId: "my-thiha", enVoiceId: "en-davis" },
  { id: "my-min-thu", name: "မင်းသူ", gender: "male", myVoiceId: "my-thiha", enVoiceId: "en-ryan" },
  { id: "my-zaw-lin", name: "ဇော်လင်း", gender: "male", myVoiceId: "my-thiha", enVoiceId: "en-liam" },
  { id: "my-kaung-htet", name: "ကောင်းထက်", gender: "male", myVoiceId: "my-thiha", enVoiceId: "en-prabhat" },
  { id: "my-phyu-phyu", name: "ဖြူဖြူ", gender: "female", myVoiceId: "my-nilar", enVoiceId: "en-jenny" },
  { id: "my-su-su", name: "စုစု", gender: "female", myVoiceId: "my-nilar", enVoiceId: "en-aria" },
  { id: "my-may-thu", name: "မေသူ", gender: "female", myVoiceId: "my-nilar", enVoiceId: "en-sonia" },
  { id: "my-hnin-ei", name: "နှင်းအိ", gender: "female", myVoiceId: "my-nilar", enVoiceId: "en-natasha" },
  { id: "my-thiri", name: "သီရိ", gender: "female", myVoiceId: "my-nilar", enVoiceId: "en-clara" },
] as const;

export type VoiceoverVoiceId = (typeof VOICEOVER_VOICES)[number]["id"];
export type VoiceoverGender = "male" | "female";
export type VoiceoverLanguage = "my" | "en";
export type VoiceoverStyle = "warm" | "dramatic" | "comedic" | "news";

export function getVoiceoverVoice(id: string) {
  return VOICEOVER_VOICES.find((voice) => voice.id === id) ?? VOICEOVER_VOICES[0]!;
}

export function resolveVoiceoverEngineVoice(id: string, language: VoiceoverLanguage): string {
  const voice = getVoiceoverVoice(id);
  return language === "en" ? voice.enVoiceId : voice.myVoiceId;
}

export function countVoiceoverCharacters(text: string): number {
  return Array.from(text).length;
}

/** Normalizes whitespace and Burmese sentence punctuation without flattening paragraphs. */
export function cleanBurmeseScript(raw: string): string {
  return raw
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) =>
      line
        .replace(/[\t\u00a0\u2000-\u200a\u202f\u205f\u3000 ]+/g, " ")
        .replace(/\s+([၊။!?;:,])/g, "$1")
        .replace(/[။]{2,}/g, "။")
        .replace(/[၊]{2,}/g, "၊")
        .replace(/([။၊])(?=\S)/gu, "$1 ")
        .trim(),
    )
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function splitOversizedSentence(sentence: string, maxChars: number): string[] {
  const chars = Array.from(sentence.trim());
  if (chars.length <= maxChars) return chars.length > 0 ? [chars.join("")] : [];

  const parts: string[] = [];
  let offset = 0;
  while (offset < chars.length) {
    const limit = Math.min(chars.length, offset + maxChars);
    let end = limit;
    if (limit < chars.length) {
      const window = chars.slice(offset, limit).join("");
      const lastSpace = window.lastIndexOf(" ");
      if (lastSpace >= Math.floor(maxChars * 0.6)) end = offset + lastSpace;
    }
    if (end <= offset) end = limit;
    const part = chars.slice(offset, end).join("").trim();
    if (part) parts.push(part);
    offset = end;
    while (chars[offset] === " ") offset += 1;
  }
  return parts;
}

/** Splits up to 50,000 characters into sentence-aware chunks that are safe for TTS. */
export function splitVoiceoverScript(
  raw: string,
  maxChunkCharacters = MAX_VOICEOVER_CHUNK_CHARACTERS,
): string[] {
  const normalized = cleanBurmeseScript(raw);
  if (!normalized) return [];
  const maxChars = Math.max(160, Math.min(5_000, Math.floor(maxChunkCharacters)));
  const sentences = normalized
    .split(/(?<=[။!?…])\s*|\n+/u)
    .map((part) => part.trim())
    .filter(Boolean);
  const pieces = sentences.flatMap((sentence) => splitOversizedSentence(sentence, maxChars));
  const chunks: string[] = [];
  let pending = "";

  for (const piece of pieces) {
    const candidate = pending ? `${pending} ${piece}` : piece;
    if (countVoiceoverCharacters(candidate) <= maxChars) {
      pending = candidate;
      continue;
    }
    if (pending) chunks.push(pending);
    pending = piece;
  }
  if (pending) chunks.push(pending);
  return chunks;
}
