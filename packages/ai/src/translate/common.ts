import { z } from "zod";
import { buildKeepNamesPromptInstruction } from "@alice/core/glossary";
import { maxCharsPerLine, type MovieContext } from "@alice/core/pipeline";
import { narrativePovPromptInstruction, type NarrativePov } from "@alice/core/studio";
import { ApiError } from "@alice/core/errors";
import type { Segment } from "../types";

export const TRANSLATE_BATCH_SIZE = 45;

/** Shared Burmese natural-storytelling guidance for recap and subtitle prompts. */
export function buildBurmeseHumanizerInstruction(style: "recap" | "literal" = "recap"): string {
  const rules = [
    "BURMESE HUMANIZER STORYTELLING RULES (Myanmar Unicode):",
    ...(style === "recap"
      ? [
          "Ban robotic AI openers and closers. Never greet the audience or announce the recap, and never use clichés such as \"ဒီနေ့မှာတော့ ကျွန်တော်တို့ ကြည့်ရှုသွားမှာကတော့...\", \"မင်္ဂလာပါ ပရိသတ်ကြီးခင်ဗျာ...\", or \"နိဂုံးချုပ်အနေနဲ့ ပြောရမယ်ဆိုရင်...\".",
          "Open immediately on the central conflict, intrigue, or concrete scene action; end on the story beat itself, not a formulaic summary.",
        ]
      : []),
    "Write natural spoken Burmese (စကားပြေ cadence): concise, punchy clauses with clear meaning, natural ။ stops and ၊ breath pauses, suitable for Edge TTS Nilar / Thiha pacing.",
    ...(style === "recap"
      ? ["Do not follow rigid English word order or translate English passive constructions word for word; prefer vivid, direct Burmese phrasing while preserving concrete facts and events."]
      : []),
    "Vary sentence and cue openings. Do not repeat formal connectors such as ထို့အပြင်, ၎င်းနောက်, တစ်ဖန်, or အဆုံးသတ်တွင် in consecutive lines or cues when the source meaning allows it.",
  ];
  if (style === "literal") {
    rules.push("For literal subtitle translation, preserve the source meaning and information without adding, omitting, or inventing story details; make only the Burmese wording natural and speakable.");
  }
  return rules.join(" ");
}

const translatedBatchSchema = z.object({
  segments: z.array(
    z.object({
      i: z.number().int().nonnegative(),
      text: z.string(),
    }),
  ),
});

export function buildTranslationSystemPrompt(
  to: string,
  style: "recap" | "literal",
  movieContext?: MovieContext,
  keepNames?: readonly string[],
  narrativePov?: NarrativePov,
): string {
  const limit = maxCharsPerLine(to);
  const styleHint =
    style === "recap"
      ? "Write natural, engaging narration-ready phrasing suitable for video recaps."
      : "Keep faithful literal meaning for accurate video subtitles.";
  const burmeseRules =
    to === "my"
      ? "CRITICAL MYANMAR RULES: Keep ALL English/foreign character names, person names, and proper nouns in their original English spelling (e.g. Alex, Sarah, John, Emma) — NEVER transliterate or translate names into Burmese script. Use accurate standard Myanmar Unicode spelling, proper syllable joining, and expressive spoken Burmese phrasing with natural ။ / ၊ pauses (no Zawgyi)."
      : "Preserve all character names and proper nouns accurately.";
  const contextParts: string[] = [];
  if (movieContext) {
    contextParts.push(
      `Movie/Series Context: Title="${movieContext.title}", Genre="${movieContext.genre}", Vibe="${movieContext.vibeSummary}".`,
    );
    if (movieContext.characters.length > 0) {
      contextParts.push(
        `Known characters (preserve these exact names): ${movieContext.characters.join(", ")}.`,
      );
    }
    if (movieContext.plotContext) {
      contextParts.push(`Plot context: ${movieContext.plotContext}.`);
    }
  }
  const glossaryInstruction = buildKeepNamesPromptInstruction(keepNames);
  if (glossaryInstruction) {
    contextParts.push(glossaryInstruction);
  }
  const povInstruction = narrativePov
    ? narrativePovPromptInstruction(narrativePov, to)
    : null;
  return [
    `You are a professional subtitle translator. Translate into ${to}.`,
    styleHint,
    burmeseRules,
    ...(to === "my" ? [buildBurmeseHumanizerInstruction(style)] : []),
    ...(povInstruction ? [povInstruction] : []),
    ...contextParts,
    "Keep segment count and timings identical. Do not merge or split segments.",
    `Keep lines <= ${limit} characters. Output JSON only: { "segments": [ { "i": 0, "text": "..." } ] }. No explanations.`,
  ].join(" ");
}

export function extractJsonObject(rawText: string): unknown {
  const trimmed = rawText.trim();
  const stripped = trimmed
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  return JSON.parse(stripped);
}

/**
 * Validates Zod schema + identical count + contiguous `i` (0..expectedCount-1) per plan §11.4.
 */
export function parseValidatedBatchResponse(rawText: string, expectedCount: number): string[] {
  const parsedJson = extractJsonObject(rawText);
  const validated = translatedBatchSchema.parse(parsedJson);
  if (validated.segments.length !== expectedCount) {
    throw new Error(`Segment count mismatch: expected ${expectedCount}, got ${validated.segments.length}`);
  }
  const ordered = new Array<string>(expectedCount);
  for (let idx = 0; idx < expectedCount; idx += 1) {
    const item = validated.segments[idx]!;
    if (item.i !== idx) {
      throw new Error(`Non-contiguous segment index at ${idx}: got ${item.i}`);
    }
    ordered[idx] = item.text.trim();
  }
  return ordered;
}

export async function runBatchedTranslateWithRetry(
  segments: Segment[],
  translateChunk: (chunk: Array<{ i: number; text: string }>) => Promise<string>,
): Promise<Segment[]> {
  const out: Segment[] = [];

  for (let start = 0; start < segments.length; start += TRANSLATE_BATCH_SIZE) {
    const slice = segments.slice(start, start + TRANSLATE_BATCH_SIZE);
    const payload = slice.map((s, idx) => ({ i: idx, text: s.text }));

    let translatedTexts: string[] | null = null;
    let lastError: unknown = null;

    // Initial attempt + 2 retries on malformed/mismatched JSON (plan §11.4)
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const raw = await translateChunk(payload);
        translatedTexts = parseValidatedBatchResponse(raw, slice.length);
        break;
      } catch (err) {
        if (err instanceof ApiError) throw err;
        lastError = err;
      }
    }

    if (!translatedTexts) {
      throw new ApiError(
        "TRANSLATE_UNREACHABLE",
        lastError instanceof Error ? lastError.message : "Invalid translation response",
      );
    }

    for (let idx = 0; idx < slice.length; idx += 1) {
      out.push({
        ...slice[idx]!,
        translated: translatedTexts[idx] ?? slice[idx]!.text,
      });
    }
  }

  return out;
}
