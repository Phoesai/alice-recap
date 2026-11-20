import { z } from "zod";
import { buildFallbackRecapPlan, validateRecapPlan, type RecapPlan } from "@alice/core/pipeline";
import type { RecapScriptAdapter } from "../types";
import { extractJsonObject } from "../translate/common";

const recapPlanSchema = z.object({
  keep: z.array(z.object({ start: z.number(), end: z.number() })),
  order: z.array(z.number().int()),
  title: z.string().default("Video Recap"),
  hook: z.string().default(""),
});

export function createGeminiRecapAdapter(opts: {
  apiKey: string;
  fetchImpl?: typeof fetch;
}): RecapScriptAdapter {
  const fetchFn = opts.fetchImpl ?? fetch;

  return {
    id: "gemini",
    async plan(input, callOpts): Promise<RecapPlan> {
      if (!opts.apiKey) {
        return buildFallbackRecapPlan(input.durationSeconds);
      }

      const system = [
        "Select the most engaging intervals for a short video recap.",
        "Return strict JSON: { \"keep\": [{\"start\":0,\"end\":10}], \"order\":[0], \"title\":\"...\", \"hook\":\"...\" }.",
        "Rules: total kept duration <= 60% of source, each segment >= 2s, no duplicates.",
      ].join(" ");

      try {
        const res = await fetchFn(
          `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-lite:generateContent?key=${encodeURIComponent(
            opts.apiKey,
          )}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              systemInstruction: { parts: [{ text: system }] },
              contents: [
                {
                  role: "user",
                  parts: [
                    {
                      text: JSON.stringify({
                        duration: input.durationSeconds,
                        mode: input.mode,
                        lang: input.lang,
                        transcript: input.segments.map((s) => ({
                          start: s.start,
                          end: s.end,
                          text: s.translated ?? s.text,
                        })),
                      }),
                    },
                  ],
                },
              ],
              generationConfig: { temperature: 0.3, responseMimeType: "application/json" },
            }),
            signal: callOpts?.signal,
          },
        );

        if (!res.ok) return buildFallbackRecapPlan(input.durationSeconds);
        const data = (await res.json()) as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        };
        const raw = data.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
        const parsed = recapPlanSchema.parse(extractJsonObject(raw));
        if (validateRecapPlan(parsed, input.durationSeconds)) {
          return parsed;
        }
      } catch {
        // Fallback per §11.5
      }

      return buildFallbackRecapPlan(input.durationSeconds);
    },
  };
}
