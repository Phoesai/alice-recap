import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { callGeminiGenerateContent } from "@alice/ai";
import { getAuthContext } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { env } from "@/lib/env";
import { jsonError, parseJson } from "@/lib/http";
import { getMvMoodById } from "@/lib/mv-moods";
import { derivePixelSceneFromPrompt } from "@/lib/mv-pixel-art";
import { translateIdeaToPromptOffline } from "@/lib/mv-prompt";

export const dynamic = "force-dynamic";

const promptRequestSchema = z.object({
  idea: z.string().trim().min(1).max(600),
  moodId: z.string().trim().max(80).optional(),
  title: z.string().trim().max(180).optional(),
  artist: z.string().trim().max(180).optional(),
  target: z.enum(["cover", "pixel"]).default("cover"),
  byokGeminiKey: z.string().trim().max(256).optional(),
});

function resolveServerGeminiKey(): string {
  const candidates = [
    process.env.GEMINI_API_KEY,
    process.env.GOOGLE_API_KEY,
    process.env.GEMINI_API_KEYS?.split(",")[0],
    process.env.GEMINI_API_KEY_1,
  ];
  for (const raw of candidates) {
    const trimmed = raw?.trim();
    if (trimmed) return trimmed;
  }
  return "";
}

export async function POST(request: NextRequest) {
  try {
    verifyCsrf(request);
    const rawBody = await parseJson(request, promptRequestSchema);
    const body = promptRequestSchema.parse(rawBody);

    const ctx = await getAuthContext(request, { allowOfflineDevFallback: true }).catch(() => null);
    const headerByok = request.headers.get("x-gemini-api-key")?.trim() || "";
    const byokKey = body.byokGeminiKey?.trim() || headerByok;
    const serverKey = ctx ? resolveServerGeminiKey() : "";
    const activeKey = byokKey || serverKey;

    const offline = translateIdeaToPromptOffline({
      idea: body.idea,
      moodId: body.moodId,
      title: body.title,
      artist: body.artist,
      target: body.target,
    });

    if (env().AI_MOCK || !activeKey) {
      return NextResponse.json(
        {
          prompt: offline.prompt,
          target: body.target,
          provider: env().AI_MOCK ? "mock" : "offline-dictionary",
          ...(offline.pixelSuggestion ? { pixelSuggestion: offline.pixelSuggestion } : {}),
        },
        { status: 200, headers: { "Cache-Control": "no-store" } },
      );
    }

    const mood = getMvMoodById(body.moodId ?? "yangon-boombap");
    const systemGoal =
      body.target === "pixel"
        ? "Rewrite the user's Burmese or English scene idea into one concise, vivid English 16-bit retro pixel art prompt (under 65 words, no text/letters/watermarks)."
        : "Rewrite the user's Burmese or English music idea into one concise, vivid English square 1:1 album cover art image generation prompt (under 75 words, cinematic lighting, no text/letters/watermarks).";

    try {
      const { res, modelUsed } = await callGeminiGenerateContent({
        fetchFn: fetch,
        apiKey: activeKey,
        tier: "flash",
        preferredModel: "gemini-2.5-flash",
        body: {
          contents: [
            {
              role: "user",
              parts: [
                {
                  text: [
                    systemGoal,
                    `Mood palette: ${mood.nameEn} (${mood.palette.bgPrimary}, ${mood.palette.accent}).`,
                    body.title ? `Track title context (do NOT render text): ${body.title}.` : "",
                    `User idea: ${body.idea}`,
                    "Output ONLY the final English prompt string with zero markdown or quotes.",
                  ]
                    .filter(Boolean)
                    .join("\n"),
                },
              ],
            },
          ],
          generationConfig: {
            temperature: 0.55,
            maxOutputTokens: 220,
          },
        },
      });

      if (res.ok) {
        const data = (await res.json()) as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        };
        const text = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
        if (text && text.length >= 12) {
          return NextResponse.json(
            {
              prompt: text.replace(/^["'`]+|["'`]+$/g, ""),
              target: body.target,
              provider: byokKey ? `byok:${modelUsed}` : modelUsed,
              ...(body.target === "pixel"
                ? { pixelSuggestion: derivePixelSceneFromPrompt(`${body.idea} ${text}`) }
                : {}),
            },
            { status: 200, headers: { "Cache-Control": "no-store" } },
          );
        }
      }
    } catch {
      // Fall back cleanly to deterministic dictionary prompt
    }

    return NextResponse.json(
      {
        prompt: offline.prompt,
        target: body.target,
        provider: "offline-dictionary",
        ...(offline.pixelSuggestion ? { pixelSuggestion: offline.pixelSuggestion } : {}),
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}
