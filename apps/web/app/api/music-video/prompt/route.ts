import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { ApiError } from "@alice/core/errors";
import { fetchWithPublicDnsPinning } from "@alice/core/ai-gateway-server";
import {
  AI_ENGINE_PREFERENCES,
  generateTextWithFailover,
  resolveAiGatewayKeys,
  sanitizeEnvValue,
} from "@alice/core/ai-gateway";
import { requireActiveLicense, requireAuth } from "@/lib/auth";
import { localByokKeysSchema, toAiGatewayKeys } from "@/lib/byok-local";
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
  localByokKeys: localByokKeysSchema.optional(),
  aiProvider: z.enum(AI_ENGINE_PREFERENCES).optional(),
});

export async function POST(request: NextRequest) {
  try {
    verifyCsrf(request);
    await requireAuth(request);
    const ctx = await requireActiveLicense(request);
    const rawBody = await parseJson(request, promptRequestSchema);
    const body = promptRequestSchema.parse(rawBody);

    const headerByok = sanitizeEnvValue(request.headers.get("x-gemini-api-key"));
    const localGatewayKeys = toAiGatewayKeys(body.localByokKeys);
    if (localGatewayKeys.openaiCompatBaseUrl && !localGatewayKeys.openaiCompatKey) {
      throw new ApiError(
        "BYOK_INVALID",
        "A personal OpenAI-compatible API key is required when using a custom base URL.",
      );
    }
    const byokGemini =
      sanitizeEnvValue(body.byokGeminiKey) || headerByok || localGatewayKeys.geminiKey || "";
    const hasByok = Boolean(
      byokGemini ||
        localGatewayKeys.groqKey ||
        localGatewayKeys.openrouterKey ||
        localGatewayKeys.openaiCompatKey ||
        localGatewayKeys.openaiCompatBaseUrl,
    );
    const serverKeys = ctx ? resolveAiGatewayKeys() : {};
    const hasServer = Boolean(
      serverKeys.geminiKey ||
        (serverKeys.geminiKeys?.length ?? 0) > 0 ||
        serverKeys.groqKey ||
        (serverKeys.groqKeys?.length ?? 0) > 0 ||
        serverKeys.openrouterKey ||
        (serverKeys.openrouterKeys?.length ?? 0) > 0 ||
        serverKeys.openaiCompatKey ||
        serverKeys.openaiCompatBaseUrl,
    );

    const offline = translateIdeaToPromptOffline({
      idea: body.idea,
      moodId: body.moodId,
      title: body.title,
      artist: body.artist,
      target: body.target,
    });

    if (env().AI_MOCK || (!hasByok && !hasServer)) {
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
      const userPrompt = [
        systemGoal,
        `Mood palette: ${mood.nameEn} (${mood.palette.bgPrimary}, ${mood.palette.accent}).`,
        body.title ? `Track title context (do NOT render text): ${body.title}.` : "",
        `User idea: ${body.idea}`,
        "Output ONLY the final English prompt string with zero markdown or quotes.",
      ]
        .filter(Boolean)
        .join("\n");

      const res = await generateTextWithFailover({
        systemPrompt: systemGoal,
        userPrompt,
        temperature: 0.55,
        maxTokens: 220,
        providerPreference: body.aiProvider,
        fetchImpl: fetchWithPublicDnsPinning,
        keys: {
          ...localGatewayKeys,
          ...(byokGemini ? { geminiKey: byokGemini } : {}),
        },
      });

      const text = res.text.trim();
      if (text.length >= 12) {
        return NextResponse.json(
          {
            prompt: text.replace(/^["'`]+|["'`]+$/g, ""),
            target: body.target,
            provider: hasByok ? `byok:${res.modelUsed}` : res.modelUsed,
            providerUsed: res.providerUsed,
            failoverUsed: res.failoverUsed,
            ...(body.target === "pixel"
              ? { pixelSuggestion: derivePixelSceneFromPrompt(`${body.idea} ${text}`) }
              : {}),
          },
          { status: 200, headers: { "Cache-Control": "no-store" } },
        );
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
