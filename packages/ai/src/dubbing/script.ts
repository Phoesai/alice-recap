import {
  dubbingCueSchema,
  type DubbingCue,
  type DubbingSpeaker,
  type MovieContext,
} from "@alice/core/pipeline";
import { callGeminiGenerateContent } from "../gemini-models";
import type { KeyPool } from "../key-pool";
import { mockTranslateAdapter } from "../mock";
import { extractJsonObject } from "../translate/common";
import type { Segment } from "../types";

const MOCK_DUBBING_DIALOGUE_MY: Array<{ speaker: DubbingSpeaker; label: string; text: string }> = [
  { speaker: "MALE", label: "Alex", text: "ဒီအခန်းထဲက တံခါးကို ဘာလို့ သော့ခတ်ထားတာလဲ?" },
  { speaker: "FEMALE", label: "Elena", text: "မဖွင့်ပါနဲ့ Alex — အထဲမှာ တစ်ခုခု ရှိနေတယ်။" },
  { speaker: "MALE", label: "Alex", text: "ငါတို့ အမှန်တရားကို အခုပဲ ရှာတွေ့ရမယ်။" },
  { speaker: "FEMALE", label: "Elena", text: "အသံကြားလား? နောက်က တစ်ယောက်ယောက် လိုက်လာနေပြီ!" },
  { speaker: "MALE", label: "Alex", text: "မြန်မြန်ပြေး! ဒီနေရာက ထွက်သွားကြရအောင်။" },
  { speaker: "FEMALE", label: "Elena", text: "နောက်ဆုံးတော့ လျှို့ဝှက်ချက်အားလုံး ပေါ်လာပြီ။" },
];

const MOCK_DUBBING_DIALOGUE_EN: Array<{ speaker: DubbingSpeaker; label: string; text: string }> = [
  { speaker: "MALE", label: "Alex", text: "Why is this door still locked from the inside?" },
  { speaker: "FEMALE", label: "Elena", text: "Don't open it yet — something is down here." },
  { speaker: "MALE", label: "Alex", text: "We need to know what really happened tonight." },
  { speaker: "FEMALE", label: "Elena", text: "Wait, listen! Someone is right behind us." },
  { speaker: "MALE", label: "Alex", text: "Run now — we can't stay in this house!" },
  { speaker: "FEMALE", label: "Elena", text: "Finally, the truth is out." },
];

function inferSpeakerHeuristic(
  seg: Segment,
  idx: number,
  prevSpeaker: DubbingSpeaker | null,
  movieContext?: MovieContext,
): { speaker: DubbingSpeaker; speakerLabel?: string } {
  const txt = seg.text.trim();
  if (/^(?:\[?(?:narrator|voiceover)\]?:|meanwhile|years later|earlier that|in the beginning)/i.test(txt)) {
    return { speaker: "NARRATOR", speakerLabel: "Narrator" };
  }
  if (/^(?:she|her|madam|lady|girl|mom|mother|sister|wife|elena|sarah|clara|emma|anna)\b/i.test(txt)) {
    return { speaker: "FEMALE", speakerLabel: movieContext?.characters?.[1] || "Speaker B" };
  }
  if (/^(?:he|him|sir|man|boy|dad|father|brother|husband|alex|john|marcus|david|liam)\b/i.test(txt)) {
    return { speaker: "MALE", speakerLabel: movieContext?.characters?.[0] || "Speaker A" };
  }
  const speaker: DubbingSpeaker = prevSpeaker === "MALE" ? "FEMALE" : "MALE";
  const label =
    speaker === "MALE"
      ? movieContext?.characters?.[0] || "Speaker 1"
      : movieContext?.characters?.[1] || "Speaker 2";
  return { speaker, speakerLabel: label };
}

function buildDubbingSystemPrompt(targetLang: string, movieContext?: MovieContext): string {
  const ctxLines: string[] = [];
  if (movieContext?.title) ctxLines.push(`Title: ${movieContext.title}`);
  if (movieContext?.genre) ctxLines.push(`Genre: ${movieContext.genre}`);
  if (movieContext?.characters && movieContext.characters.length > 0) {
    ctxLines.push(`Known characters: ${movieContext.characters.join(", ")}`);
  }
  if (movieContext?.plotContext) {
    ctxLines.push(`Plot context: ${movieContext.plotContext}`);
  }

  const paceRule =
    targetLang === "my"
      ? "Write concise, natural conversational Myanmar spoken dialogue (first-person voice acting, NOT third-person recap narration) with expressive punctuation (။ and ၊ pauses for natural breath cadence). Target ~10 Burmese characters per second of each cue's [start, end] duration so voice actors finish on time without overlapping. Keep all English/foreign character names in English spelling (never transliterate names into Burmese script)."
      : `Write concise, natural conversational dialogue in "${targetLang}" matching first-person acting tone (NOT third-person recap). Target ~2.3 words per second of each cue's [start, end] window so speech fits cleanly without overlapping.`;

  return [
    "You are an expert ADR / movie dubbing script adapter and speaker diarizer.",
    "For every input cue index `i`, classify who is speaking (`MALE`, `FEMALE`, or `NARRATOR` for off-screen title cards/narration) based on conversational turns, pronouns, names, and dramatic context.",
    "Optionally provide a short `speakerLabel` (character name or Speaker 1/2).",
    paceRule,
    ...(ctxLines.length > 0 ? ["MOVIE CONTEXT:", ...ctxLines] : []),
    "Return strict JSON ONLY matching:",
    '{"cues":[{"index":0,"speaker":"MALE","speakerLabel":"Alex","translatedText":"..."}]}',
  ].join("\n");
}

function normalizeDubbingCues(params: {
  rawCues: unknown;
  segments: readonly Segment[];
  movieContext?: MovieContext;
}): DubbingCue[] {
  const byIdx = new Map<
    number,
    { speaker: DubbingSpeaker; speakerLabel?: string; translatedText: string }
  >();

  if (Array.isArray(params.rawCues)) {
    for (const item of params.rawCues) {
      if (!item || typeof item !== "object") continue;
      const obj = item as Record<string, unknown>;
      const index =
        typeof obj.index === "number"
          ? obj.index
          : typeof obj.i === "number"
            ? obj.i
            : -1;
      if (index < 0 || index >= params.segments.length) continue;

      const rawSpeaker = String(obj.speaker ?? "")
        .trim()
        .toUpperCase();
      const speaker: DubbingSpeaker =
        rawSpeaker === "FEMALE"
          ? "FEMALE"
          : rawSpeaker === "NARRATOR"
            ? "NARRATOR"
            : rawSpeaker === "MALE"
              ? "MALE"
              : "MALE";

      const translatedText =
        typeof obj.translatedText === "string"
          ? obj.translatedText.trim()
          : typeof obj.text === "string"
            ? obj.text.trim()
            : "";

      const speakerLabel =
        typeof obj.speakerLabel === "string" && obj.speakerLabel.trim()
          ? obj.speakerLabel.trim().slice(0, 60)
          : undefined;

      byIdx.set(index, { speaker, speakerLabel, translatedText });
    }
  }

  let prevSpeaker: DubbingSpeaker | null = null;
  return params.segments.map((seg, index) => {
    const start = Number(Math.max(0, seg.start).toFixed(3));
    const end = Number(Math.max(start + 0.35, seg.end).toFixed(3));
    const matched = byIdx.get(index);
    const heuristic = inferSpeakerHeuristic(seg, index, prevSpeaker, params.movieContext);
    const speaker = matched?.speaker ?? heuristic.speaker;
    prevSpeaker = speaker;

    const fallbackText = (seg.translated ?? seg.text).trim();
    const translatedText = matched?.translatedText || fallbackText || seg.text;

    return dubbingCueSchema.parse({
      index,
      start,
      end,
      speaker,
      speakerLabel: matched?.speakerLabel ?? heuristic.speakerLabel,
      originalText: seg.text,
      translatedText,
    });
  });
}

async function callOpenAiCompatibleDubbing(params: {
  url: string;
  apiKey: string;
  model: string;
  system: string;
  user: string;
  fetchFn: typeof fetch;
  signal?: AbortSignal;
}): Promise<string | null> {
  const res = await params.fetchFn(params.url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${params.apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: params.model,
      temperature: 0.25,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: params.system },
        { role: "user", content: params.user },
      ],
    }),
    signal: params.signal,
  });
  if (!res.ok) return null;
  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  return data.choices?.[0]?.message?.content?.trim() || null;
}

export async function generateDubbingScript(
  segments: readonly Segment[],
  targetLang: string,
  movieContext?: MovieContext,
  opts?: {
    aiMock?: boolean;
    geminiPool?: KeyPool;
    groqPool?: KeyPool;
    openrouterKey?: string;
    fetchImpl?: typeof fetch;
    signal?: AbortSignal;
  },
): Promise<DubbingCue[]> {
  if (opts?.signal?.aborted) {
    throw new DOMException("Aborted", "AbortError");
  }
  if (segments.length === 0) {
    return [];
  }

  const aiMock = opts?.aiMock ?? process.env.AI_MOCK !== "false";
  if (aiMock && !opts?.fetchImpl) {
    const palette =
      targetLang === "my"
        ? MOCK_DUBBING_DIALOGUE_MY
        : targetLang === "en"
          ? MOCK_DUBBING_DIALOGUE_EN
          : null;

    if (palette) {
      return segments.map((seg, index) => {
        const start = Number(Math.max(0, seg.start).toFixed(3));
        const end = Number(Math.max(start + 0.35, seg.end).toFixed(3));
        const sample = palette[index % palette.length]!;
        const label =
          sample.speaker === "MALE"
            ? movieContext?.characters?.[0] || sample.label
            : movieContext?.characters?.[1] || sample.label;
        return dubbingCueSchema.parse({
          index,
          start,
          end,
          speaker: sample.speaker,
          speakerLabel: label,
          originalText: seg.text,
          translatedText: sample.text,
        });
      });
    }

    const translated = await mockTranslateAdapter.translate(
      { segments: [...segments], from: "auto", to: targetLang, style: "literal", movieContext },
      { signal: opts?.signal },
    );
    return normalizeDubbingCues({
      rawCues: [],
      segments: translated.segments,
      movieContext,
    });
  }

  const fetchFn = opts?.fetchImpl ?? fetch;
  const system = buildDubbingSystemPrompt(targetLang, movieContext);
  const userPayload = JSON.stringify({
    targetLang,
    cues: segments.map((s, index) => ({
      index,
      start: Number(s.start.toFixed(2)),
      end: Number(s.end.toFixed(2)),
      durationSec: Number(Math.max(0.3, s.end - s.start).toFixed(2)),
      text: s.text,
    })),
  });

  let rawText: string | null = null;

  if (opts?.geminiPool && opts.geminiPool.size > 0) {
    const picked = opts.geminiPool.pickKeyForModel("gemini-2.5-flash-lite");
    if (picked) {
      opts.geminiPool.recordKeyModelRequest(picked.id, "gemini-2.5-flash-lite");
      try {
        const { res } = await callGeminiGenerateContent({
          fetchFn,
          apiKey: picked.rawKey,
          tier: "lite",
          body: {
            systemInstruction: { parts: [{ text: system }] },
            contents: [{ role: "user", parts: [{ text: userPayload }] }],
            generationConfig: {
              temperature: 0.25,
              responseMimeType: "application/json",
            },
          },
          signal: opts?.signal,
        });
        if (res.ok) {
          const data = (await res.json()) as {
            candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
          };
          rawText = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || null;
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") throw err;
      }
    }
  }

  if (!rawText && opts?.groqPool && opts.groqPool.size > 0) {
    const picked = opts.groqPool.pickKeyForModel("llama-3.3-70b-versatile");
    if (picked) {
      opts.groqPool.recordKeyModelRequest(picked.id, "llama-3.3-70b-versatile");
      rawText = await callOpenAiCompatibleDubbing({
        url: "https://api.groq.com/openai/v1/chat/completions",
        apiKey: picked.rawKey,
        model: "llama-3.3-70b-versatile",
        system,
        user: userPayload,
        fetchFn,
        signal: opts?.signal,
      }).catch(() => null);
    }
  }

  if (!rawText && opts?.openrouterKey) {
    rawText = await callOpenAiCompatibleDubbing({
      url: "https://openrouter.ai/api/v1/chat/completions",
      apiKey: opts.openrouterKey,
      model: "google/gemini-2.5-flash-lite",
      system,
      user: userPayload,
      fetchFn,
      signal: opts?.signal,
    }).catch(() => null);
  }

  if (rawText) {
    try {
      const parsed = extractJsonObject(rawText) as { cues?: unknown };
      if (parsed && Array.isArray(parsed.cues)) {
        return normalizeDubbingCues({
          rawCues: parsed.cues,
          segments,
          movieContext,
        });
      }
    } catch {
      // fall through to deterministic speaker classification
    }
  }

  return normalizeDubbingCues({
    rawCues: [],
    segments,
    movieContext,
  });
}
