import { z } from "zod";
import {
  estimateSpeechDurationSeconds,
  type MovieContext,
} from "@alice/core/pipeline";
import { callGeminiGenerateContent } from "../gemini-models";
import type { KeyPool } from "../key-pool";
import { extractJsonObject } from "../translate/common";

export type CondenseScriptItem = {
  index: number;
  text: string;
};

export type CondenseScriptInput = {
  title: string;
  hook: string;
  items: CondenseScriptItem[];
  targetSeconds: number;
  lang: string;
  speechRate?: number;
  movieContext?: MovieContext;
};

export type CondenseScriptResult = {
  title: string;
  hook: string;
  items: CondenseScriptItem[];
  estimatedSeconds: number;
  provider: string;
};

const condenseResponseSchema = z.object({
  title: z.string().optional(),
  hook: z.string().optional(),
  items: z.array(
    z.object({
      index: z.coerce.number().int().nonnegative(),
      text: z.string(),
    }),
  ),
});

function trimTextToCharBudget(text: string, maxChars: number, lang: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  const chars = [...clean];
  if (chars.length <= maxChars) return clean;
  if (maxChars <= 6) return chars.slice(0, Math.max(1, maxChars)).join("");

  // Prefer breaking cleanly at sentence / clause punctuation
  const sliceEnd = Math.min(chars.length, maxChars);
  let cut = -1;
  for (let i = sliceEnd; i >= Math.floor(maxChars * 0.55); i -= 1) {
    const ch = chars[i - 1];
    if (ch === "။" || ch === "." || ch === "!" || ch === "?" || ch === "၊" || ch === ",") {
      cut = i;
      break;
    }
  }
  if (cut === -1 && lang !== "my") {
    for (let i = sliceEnd; i >= Math.floor(maxChars * 0.55); i -= 1) {
      if (chars[i] === " ") {
        cut = i;
        break;
      }
    }
  }
  if (cut === -1) cut = sliceEnd;
  const out = chars.slice(0, cut).join("").trim();
  if (!out) return chars.slice(0, sliceEnd).join("").trim();
  if (lang === "my" && !/[။!?]$/.test(out)) return `${out}။`;
  return out;
}

export function deterministicCondenseItems(
  items: readonly CondenseScriptItem[],
  targetCharsTotal: number,
  lang: string,
): CondenseScriptItem[] {
  if (items.length === 0) return [];
  const lengths = items.map((it) => Math.max(1, [...it.text.trim()].length));
  const totalLen = lengths.reduce((a, b) => a + b, 0);
  if (totalLen <= targetCharsTotal) {
    return items.map((it) => ({ index: it.index, text: it.text.trim() }));
  }

  const ratio = Math.max(0.25, targetCharsTotal / totalLen);
  const minPerItem = Math.max(10, Math.floor(targetCharsTotal / Math.max(1, items.length * 1.4)));
  return items.map((it, idx) => {
    const budget = Math.max(minPerItem, Math.floor(lengths[idx]! * ratio));
    return {
      index: it.index,
      text: trimTextToCharBudget(it.text, budget, lang),
    };
  });
}

async function callOpenAiCompatibleCondense(params: {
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
      temperature: 0.3,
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

export async function condenseRecapScript(
  input: CondenseScriptInput,
  opts?: {
    aiMock?: boolean;
    geminiPool?: KeyPool;
    groqPool?: KeyPool;
    openaiKey?: string;
    deepseekKey?: string;
    openrouterKey?: string;
    fetchImpl?: typeof fetch;
    signal?: AbortSignal;
  },
): Promise<CondenseScriptResult> {
  const safeTargetSec = Math.max(5, input.targetSeconds);
  const rate = Math.max(0.75, Math.min(1.75, input.speechRate ?? 1));
  const charsPerSec = input.lang === "my" ? 11.5 : 14.5;
  const targetCharsTotal = Math.max(45, Math.floor(safeTargetSec * 0.92 * charsPerSec * rate));

  const finalize = (
    title: string,
    hook: string,
    rawItems: CondenseScriptItem[],
    provider: string,
  ): CondenseScriptResult => {
    const combinedLen = rawItems.reduce((sum, it) => sum + [...it.text.trim()].length, 0);
    const boundedItems =
      combinedLen > targetCharsTotal
        ? deterministicCondenseItems(rawItems, targetCharsTotal, input.lang)
        : rawItems.map((it) => ({ index: it.index, text: it.text.trim() }));
    const combinedText = boundedItems.map((it) => it.text).join(" ");
    return {
      title: title.trim() || input.title,
      hook: hook.trim(),
      items: boundedItems,
      estimatedSeconds: estimateSpeechDurationSeconds(combinedText, input.lang, rate),
      provider,
    };
  };

  if (opts?.aiMock && !opts?.fetchImpl) {
    const condensed = deterministicCondenseItems(input.items, targetCharsTotal, input.lang);
    return finalize(input.title, input.hook, condensed, "mock");
  }

  const fetchFn = opts?.fetchImpl ?? fetch;
  const charsRule =
    input.movieContext?.characters && input.movieContext.characters.length > 0
      ? `Preserve exact character names: ${input.movieContext.characters.join(", ")}.`
      : "Preserve all character names accurately.";
  const system = [
    `You are a tight movie recap script editor writing in ${input.lang === "my" ? "natural Burmese (Myanmar Unicode)" : "concise English"}.`,
    `Condense the provided narration lines so the TOTAL character length across all items is <= ${targetCharsTotal} characters (to fit cleanly inside ${Math.round(safeTargetSec)} seconds of speech).`,
    "Keep the same item count and exact `index` values. Keep key twists and clarity.",
    charsRule,
    'Return strict JSON only: {"title":"...","hook":"...","items":[{"index":0,"text":"..."}]}.',
  ].join(" ");
  const user = JSON.stringify({
    title: input.title,
    hook: input.hook,
    lang: input.lang,
    targetCharsTotal,
    items: input.items,
  });

  let rawJson: string | null = null;
  let provider = "deterministic";

  if (!rawJson && opts?.geminiPool && opts.geminiPool.size > 0) {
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
            contents: [{ role: "user", parts: [{ text: user }] }],
            generationConfig: {
              temperature: 0.3,
              responseMimeType: "application/json",
            },
          },
          signal: opts?.signal,
        });
        if (res.ok) {
          const data = (await res.json()) as {
            candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
          };
          rawJson = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || null;
          if (rawJson) {
            provider = "gemini";
          }
        } else if (res.status === 429) {
          opts.geminiPool.markKeyCooldown(picked.id, "gemini-2.5-flash-lite", 30_000);
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") throw err;
      }
    }
  }

  if (!rawJson && opts?.groqPool && opts.groqPool.size > 0) {
    const picked = opts.groqPool.pickKeyForModel("llama-3.3-70b-versatile");
    if (picked) {
      opts.groqPool.recordKeyModelRequest(picked.id, "llama-3.3-70b-versatile");
      rawJson = await callOpenAiCompatibleCondense({
        url: "https://api.groq.com/openai/v1/chat/completions",
        apiKey: picked.rawKey,
        model: "llama-3.3-70b-versatile",
        system,
        user,
        fetchFn,
        signal: opts?.signal,
      }).catch(() => null);
      if (rawJson) provider = "groq";
    }
  }

  if (!rawJson && opts?.openaiKey) {
    rawJson = await callOpenAiCompatibleCondense({
      url: "https://api.openai.com/v1/chat/completions",
      apiKey: opts.openaiKey,
      model: "gpt-4o-mini",
      system,
      user,
      fetchFn,
      signal: opts?.signal,
    }).catch(() => null);
    if (rawJson) provider = "openai";
  }

  if (!rawJson && opts?.deepseekKey) {
    rawJson = await callOpenAiCompatibleCondense({
      url: "https://api.deepseek.com/chat/completions",
      apiKey: opts.deepseekKey,
      model: "deepseek-chat",
      system,
      user,
      fetchFn,
      signal: opts?.signal,
    }).catch(() => null);
    if (rawJson) provider = "deepseek";
  }

  if (!rawJson && opts?.openrouterKey) {
    rawJson = await callOpenAiCompatibleCondense({
      url: "https://openrouter.ai/api/v1/chat/completions",
      apiKey: opts.openrouterKey,
      model: "google/gemini-2.0-flash-exp:free",
      system,
      user,
      fetchFn,
      signal: opts?.signal,
    }).catch(() => null);
    if (rawJson) provider = "openrouter";
  }

  if (rawJson) {
    try {
      const parsed = condenseResponseSchema.parse(extractJsonObject(rawJson));
      const byIndex = new Map<number, string>();
      for (const item of parsed.items) {
        if (item.text.trim()) byIndex.set(item.index, item.text.trim());
      }
      const merged = input.items.map((orig) => ({
        index: orig.index,
        text: byIndex.get(orig.index) ?? orig.text,
      }));
      return finalize(parsed.title ?? input.title, parsed.hook ?? input.hook, merged, provider);
    } catch {
      // fall through to deterministic condenser
    }
  }

  const condensed = deterministicCondenseItems(input.items, targetCharsTotal, input.lang);
  return finalize(input.title, input.hook, condensed, "deterministic");
}
