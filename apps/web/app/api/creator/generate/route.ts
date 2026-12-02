import { NextResponse, type NextRequest } from "next/server";
import {
  AiGatewayFailoverError,
  generateTextWithFailover,
  resolveAiGatewayKeys,
  sanitizeEnvValue,
} from "@alice/core/ai-gateway";
import { ApiError } from "@alice/core/errors";
import { requireAuth } from "@/lib/auth";
import { toAiGatewayKeys } from "@/lib/byok-local";
import {
  buildCreatorSystemPrompt,
  buildMockCreatorOutput,
  creatorGenerateRequestSchema,
  parseCreatorGeminiJson,
} from "@/lib/creator-prompts";
import { verifyCsrf } from "@/lib/csrf";
import { env } from "@/lib/env";
import { jsonError, parseJson } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    verifyCsrf(request);
    await requireAuth(request);
    const rawBody = await parseJson(request, creatorGenerateRequestSchema);
    const body = creatorGenerateRequestSchema.parse(rawBody);

    // Transient per-request BYOK resolution — NEVER written to database or logged
    const headerByok = sanitizeEnvValue(request.headers.get("x-gemini-api-key"));
    const localGatewayKeys = toAiGatewayKeys(body.localByokKeys);
    const byokKey =
      sanitizeEnvValue(body.byokGeminiKey) ||
      headerByok ||
      localGatewayKeys.geminiKey ||
      "";
    const hasByokAny = Boolean(
      byokKey ||
        localGatewayKeys.openrouterKey ||
        localGatewayKeys.groqKey ||
        localGatewayKeys.openaiCompatKey ||
        localGatewayKeys.openaiCompatBaseUrl,
    );
    const serverKeys = resolveAiGatewayKeys();
    const hasServerAny = Boolean(
      serverKeys.geminiKey ||
        (serverKeys.geminiKeys?.length ?? 0) > 0 ||
        serverKeys.groqKey ||
        (serverKeys.groqKeys?.length ?? 0) > 0 ||
        serverKeys.openrouterKey ||
        (serverKeys.openrouterKeys?.length ?? 0) > 0 ||
        serverKeys.openaiCompatKey ||
        serverKeys.openaiCompatBaseUrl,
    );
    const keySource: "byok" | "server" | "mock" = hasByokAny
      ? "byok"
      : hasServerAny
        ? "server"
        : "mock";

    const mockResult = buildMockCreatorOutput(body);

    if (env().AI_MOCK) {
      return NextResponse.json(
        {
          mode: body.mode,
          keySource,
          provider: "mock",
          result: mockResult,
        },
        { status: 200, headers: { "Cache-Control": "no-store" } },
      );
    }

    if (!hasByokAny && !hasServerAny) {
      throw new ApiError(
        "GEMINI_KEY_NEEDED",
        "No AI API key configured. Add a Gemini, Groq, OpenRouter, or OpenAI key in Local BYOK settings.",
      );
    }

    const systemPrompt = buildCreatorSystemPrompt(body);
    const userPayload = JSON.stringify({
      mode: body.mode,
      topic: body.topic,
      language: body.language,
      stylePreset: body.stylePreset,
      durationPreset: body.durationPreset,
      aspectRatio: body.aspectRatio,
    });

    try {
      const res = await generateTextWithFailover({
        systemPrompt,
        userPrompt: userPayload,
        temperature: 0.75,
        responseMimeType: "application/json",
        providerPreference: body.aiProvider,
        keys: {
          ...localGatewayKeys,
          ...(byokKey ? { geminiKey: byokKey } : {}),
        },
      });
      const parsed = parseCreatorGeminiJson(body.mode, res.text, mockResult);
      return NextResponse.json(
        {
          mode: body.mode,
          keySource,
          provider: res.providerUsed,
          failoverUsed: res.failoverUsed,
          modelUsed: res.modelUsed,
          result: parsed,
        },
        { status: 200, headers: { "Cache-Control": "no-store" } },
      );
    } catch (err) {
      if (err instanceof AiGatewayFailoverError && err.code === "RATE_LIMITED_PROVIDER") {
        return NextResponse.json(
          {
            error:
              "All configured AI providers reached rate limits (429). Please wait briefly and try again, or add another backup key in Local BYOK settings.",
            code: "RATE_LIMITED_PROVIDER",
          },
          { status: 429, headers: { "Cache-Control": "no-store" } },
        );
      }
      throw new ApiError(
        "TRANSLATE_UNREACHABLE",
        err instanceof Error ? err.message : "AI gateway request failed.",
      );
    }
  } catch (err) {
    return jsonError(err);
  }
}
