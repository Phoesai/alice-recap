import {
  normalizeOpenAiCompatBaseUrl,
  resolveAiProviderOrder,
  sanitizeEnvValue,
} from "@alice/core/ai-gateway";
import { fetchWithPublicDnsPinning } from "@alice/core/ai-gateway-server";
import { z } from "zod";
import {
  estimateSpeechDurationSeconds,
  type MovieContext,
} from "@alice/core/pipeline";
import { callGeminiGenerateContent } from "../gemini-models";
import { redactSecrets, type KeyPool } from "../key-pool";
import { buildBurmeseHumanizerInstruction, extractJsonObject } from "../translate/common";
import type { AiProviderDiagnosticEvent } from "../types";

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
  extraHeaders?: Record<string, string>;
  system: string;
  user: string;
  fetchFn: typeof fetch;
  signal?: AbortSignal;
}): Promise<{ ok: boolean; status: number; text: string | null }> {
  const res = await params.fetchFn(params.url, {
    method: "POST",
    redirect: "error",
    headers: {
      Authorization: `Bearer ${params.apiKey}`,
      "Content-Type": "application/json",
      ...(params.extraHeaders ?? {}),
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
  if (!res.ok) return { ok: false, status: res.status, text: null };
  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  return {
    ok: true,
    status: res.status,
    text: data.choices?.[0]?.message?.content?.trim() || null,
  };
}

export async function condenseRecapScript(
  input: CondenseScriptInput,
  opts?: {
    aiMock?: boolean;
    geminiPool?: KeyPool;
    groqPool?: KeyPool;
    openaiKey?: string;
    openaiBaseUrl?: string;
    deepseekKey?: string;
    openrouterKey?: string;
    providerPreference?: string | null;
    providerOrder?: readonly string[] | string | null;
    onProviderEvent?: (ev: AiProviderDiagnosticEvent) => void;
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

  const fetchFn = opts?.fetchImpl ?? fetchWithPublicDnsPinning;
  const charsRule =
    input.movieContext?.characters && input.movieContext.characters.length > 0
      ? `Preserve exact character names: ${input.movieContext.characters.join(", ")}.`
      : "Preserve all character names accurately.";
  const system = [
    `You are a tight movie recap script editor writing in ${input.lang === "my" ? "natural Burmese (Myanmar Unicode)" : "concise English"}.`,
    `Condense the provided narration lines so the TOTAL character length across all items is <= ${targetCharsTotal} characters (to fit cleanly inside ${Math.round(safeTargetSec)} seconds of speech).`,
    "Keep the same item count and exact `index` values. Keep key twists and clarity.",
    "Refine for natural spoken storytelling cadence; avoid robotic AI clichés, repetitive transitions, and stiff phrasing.",
    ...(input.lang === "my" ? [buildBurmeseHumanizerInstruction("recap")] : []),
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

  const openaiKey = sanitizeEnvValue(opts?.openaiKey);
  const openrouterKey = sanitizeEnvValue(opts?.openrouterKey);
  const deepseekKey = sanitizeEnvValue(opts?.deepseekKey);
  const compatBaseUrl = normalizeOpenAiCompatBaseUrl(
    sanitizeEnvValue(opts?.openaiBaseUrl) ?? sanitizeEnvValue(process.env.OPENAI_BASE_URL),
  );

  const ordered = resolveAiProviderOrder({
    providerPreference: opts?.providerPreference,
    providerOrder: opts?.providerOrder,
  }).map((p) => (p === "openai-compat" ? "openai" : p));

  const providers: string[] = [];
  for (const p of ordered) {
    if (p === "gemini" && opts?.geminiPool && opts.geminiPool.size > 0) providers.push("gemini");
    else if (p === "groq" && opts?.groqPool && opts.groqPool.size > 0) providers.push("groq");
    else if (p === "openrouter" && openrouterKey) providers.push("openrouter");
    else if (p === "openai" && openaiKey) providers.push("openai");
  }
  if (deepseekKey && !providers.includes("deepseek")) providers.push("deepseek");

  for (let i = 0; i < providers.length; i += 1) {
    const provider = providers[i]!;
    const nextProvider = providers[i + 1];
    let httpStatus: number | undefined;
    let failureReason: string | undefined;

    try {
      let rawJson: string | null = null;

      if (provider === "gemini" && opts?.geminiPool) {
        const picked = opts.geminiPool.pickKeyForModel("gemini-2.5-flash-lite");
        if (!picked) continue;
        opts.geminiPool.recordKeyModelRequest(picked.id, "gemini-2.5-flash-lite");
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
        httpStatus = res.status;
        if (res.ok) {
          const data = (await res.json()) as {
            candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
          };
          rawJson = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || null;
        } else {
          if (res.status === 429) {
            opts.geminiPool.markKeyCooldown(picked.id, "gemini-2.5-flash-lite", 30_000);
          }
          failureReason = `HTTP ${res.status}`;
        }
      } else if (provider === "groq" && opts?.groqPool) {
        const picked = opts.groqPool.pickKeyForModel("llama-3.3-70b-versatile");
        if (!picked) continue;
        opts.groqPool.recordKeyModelRequest(picked.id, "llama-3.3-70b-versatile");
        const out = await callOpenAiCompatibleCondense({
          url: "https://api.groq.com/openai/v1/chat/completions",
          apiKey: picked.rawKey,
          model: sanitizeEnvValue(process.env.GROQ_MODEL) ?? "llama-3.3-70b-versatile",
          system,
          user,
          fetchFn,
          signal: opts?.signal,
        });
        httpStatus = out.status;
        if (out.ok) rawJson = out.text;
        else failureReason = `HTTP ${out.status}`;
      } else if (provider === "openrouter" && openrouterKey) {
        const out = await callOpenAiCompatibleCondense({
          url: "https://openrouter.ai/api/v1/chat/completions",
          apiKey: openrouterKey,
          model: sanitizeEnvValue(process.env.OPENROUTER_MODEL) ?? "google/gemini-2.0-flash-001",
          extraHeaders: { "X-Title": "ALICE Recap Studio" },
          system,
          user,
          fetchFn,
          signal: opts?.signal,
        });
        httpStatus = out.status;
        if (out.ok) rawJson = out.text;
        else failureReason = `HTTP ${out.status}`;
      } else if (provider === "openai") {
        const out = await callOpenAiCompatibleCondense({
          url: `${compatBaseUrl}/chat/completions`,
          apiKey: openaiKey!,
          model: sanitizeEnvValue(process.env.OPENAI_MODEL) ?? "gpt-4o-mini",
          system,
          user,
          fetchFn,
          signal: opts?.signal,
        });
        httpStatus = out.status;
        if (out.ok) rawJson = out.text;
        else failureReason = `HTTP ${out.status}`;
      } else if (provider === "deepseek" && deepseekKey) {
        const out = await callOpenAiCompatibleCondense({
          url: "https://api.deepseek.com/chat/completions",
          apiKey: deepseekKey,
          model: "deepseek-chat",
          system,
          user,
          fetchFn,
          signal: opts?.signal,
        });
        httpStatus = out.status;
        if (out.ok) rawJson = out.text;
        else failureReason = `HTTP ${out.status}`;
      }

      if (rawJson) {
        const parsed = condenseResponseSchema.parse(extractJsonObject(rawJson));
        const byIndex = new Map<number, string>();
        for (const item of parsed.items) {
          if (item.text.trim()) byIndex.set(item.index, item.text.trim());
        }
        const merged = input.items.map((orig) => ({
          index: orig.index,
          text: byIndex.get(orig.index) ?? orig.text,
        }));
        opts?.onProviderEvent?.({
          operation: "condense",
          provider,
          status: "success",
          message: `Script condensed via ${provider}`,
        });
        return finalize(parsed.title ?? input.title, parsed.hook ?? input.hook, merged, provider);
      }

      if (!failureReason) failureReason = "invalid_or_empty_json";
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") throw err;
      failureReason = err instanceof Error ? redactSecrets(err.message) : "error";
    }

    if (nextProvider) {
      opts?.onProviderEvent?.({
        operation: "condense",
        provider,
        nextProvider,
        status: "failover",
        httpStatus,
        reason: failureReason,
        message: `Script condense provider ${provider} failed (${failureReason ?? "error"}) — switching to ${nextProvider}`,
      });
    }
  }

  const condensed = deterministicCondenseItems(input.items, targetCharsTotal, input.lang);
  return finalize(input.title, input.hook, condensed, "deterministic");
}
