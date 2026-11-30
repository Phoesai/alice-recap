import { NextResponse, type NextRequest } from "next/server";
import { callGeminiGenerateContent } from "@alice/ai";
import {
  AiGatewayFailoverError,
  generateTextWithFailover,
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
    await requireAuth(request);
    const rawBody = await parseJson(request, creatorGenerateRequestSchema);
    const body = creatorGenerateRequestSchema.parse(rawBody);

    // Transient per-request BYOK resolution — NEVER written to database or logged
    const headerByok = request.headers.get("x-gemini-api-key")?.trim() || "";
    const localGatewayKeys = toAiGatewayKeys(body.localByokKeys);
    const byokKey =
      body.byokGeminiKey?.trim() ||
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
    const serverKey = resolveServerGeminiKey();
    const activeKey = byokKey || serverKey;
    const keySource: "byok" | "server" | "mock" = hasByokAny
      ? "byok"
      : serverKey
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

    const hasFailoverBackups = Boolean(
      localGatewayKeys.openrouterKey ||
        localGatewayKeys.groqKey ||
        localGatewayKeys.openaiCompatKey ||
        localGatewayKeys.openaiCompatBaseUrl ||
        process.env.OPENROUTER_API_KEY?.trim() ||
        process.env.GROQ_API_KEY?.trim() ||
        process.env.OPENAI_API_KEY?.trim(),
    );

    if (!activeKey && !hasFailoverBackups) {
      throw new ApiError(
        "GEMINI_KEY_NEEDED",
        "No Gemini API key configured. Add your own free Gemini API key in Local BYOK settings.",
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

    if (hasFailoverBackups) {
      try {
        const res = await generateTextWithFailover({
          systemPrompt,
          userPrompt: userPayload,
          temperature: 0.75,
          responseMimeType: "application/json",
          keys: {
            ...localGatewayKeys,
            ...(activeKey ? { geminiKey: activeKey } : {}),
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
    }

    const { res, modelUsed } = await callGeminiGenerateContent({
      fetchFn: fetch,
      apiKey: activeKey,
      tier: "flash",
      body: {
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: "user", parts: [{ text: userPayload }] }],
        generationConfig: {
          temperature: 0.75,
          responseMimeType: "application/json",
        },
      },
    });

    if (res.status === 429) {
      return NextResponse.json(
        {
          error:
            "Gemini rate limit reached (429). Please wait briefly and try again, or add your own free Gemini API key in Local BYOK settings.",
          code: "RATE_LIMITED_PROVIDER",
        },
        { status: 429, headers: { "Cache-Control": "no-store" } },
      );
    }

    if (!res.ok) {
      throw new ApiError(
        "TRANSLATE_UNREACHABLE",
        `Gemini request failed (${res.status}). Wait a moment or verify your Gemini API key.`,
      );
    }

    const data = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
    const parsed = parseCreatorGeminiJson(body.mode, rawText, mockResult);

    return NextResponse.json(
      {
        mode: body.mode,
        keySource,
        provider: "gemini",
        modelUsed,
        result: parsed,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}
