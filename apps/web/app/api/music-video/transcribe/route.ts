import { NextResponse, type NextRequest } from "next/server";
import { callGeminiGenerateContent } from "@alice/ai";
import { ApiError } from "@alice/core/errors";
import { requireAuth } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { env } from "@/lib/env";
import { jsonError, parseJson } from "@/lib/http";
import { base64ByteLength } from "@/lib/mv-audio-compress";
import {
  buildMockMvTranscribeResult,
  buildMvTranscribePrompt,
  GEMINI_MV_TRANSCRIBE_RESPONSE_SCHEMA,
  MAX_TRANSCRIBE_PAYLOAD_BYTES,
  mvTranscribeRequestSchema,
  normalizeAudioMimeForGemini,
  parseGeminiMvTranscribeJson,
} from "@/lib/mv-transcribe";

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

    const declaredLength = Number(request.headers.get("content-length") || "0");
    if (Number.isFinite(declaredLength) && declaredLength > MAX_TRANSCRIBE_PAYLOAD_BYTES + 262_144) {
      throw new ApiError(
        "UPLOAD_SIZE_EXCEEDED",
        "Audio transcription payload exceeds 3.5 MB limit.",
      );
    }

    const rawBody = await parseJson(request, mvTranscribeRequestSchema);
    const body = mvTranscribeRequestSchema.parse(rawBody);

    if (base64ByteLength(body.audioBase64) > MAX_TRANSCRIBE_PAYLOAD_BYTES) {
      throw new ApiError(
        "UPLOAD_SIZE_EXCEEDED",
        "Decoded audio payload exceeds 3.5 MB limit.",
      );
    }

    // Transient per-request BYOK resolution — NEVER persisted to DB or logged
    const headerByok = request.headers.get("x-gemini-api-key")?.trim() || "";
    const byokKey = body.byokGeminiKey?.trim() || headerByok;
    const serverKey = resolveServerGeminiKey();
    const activeKey = byokKey || serverKey;
    const keySource: "byok" | "server" | "mock" = byokKey
      ? "byok"
      : serverKey
        ? "server"
        : "mock";

    const mockResult = buildMockMvTranscribeResult(body);

    if (env().AI_MOCK) {
      return NextResponse.json(
        {
          keySource,
          provider: "mock",
          result: mockResult,
        },
        { status: 200, headers: { "Cache-Control": "no-store" } },
      );
    }

    if (!activeKey) {
      throw new ApiError(
        "GEMINI_KEY_NEEDED",
        "No Gemini API key configured. Add your own free Gemini API key in Local BYOK settings.",
      );
    }

    const mimeType = normalizeAudioMimeForGemini(body.audioMimeType);
    const prompt = buildMvTranscribePrompt(body);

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
                inlineData: {
                  mimeType,
                  data: body.audioBase64,
                },
              },
              { text: prompt },
            ],
          },
        ],
        generationConfig: {
          temperature: 0.25,
          responseMimeType: "application/json",
          responseSchema: GEMINI_MV_TRANSCRIBE_RESPONSE_SCHEMA,
        },
      },
    });

    if (res.status === 429) {
      return NextResponse.json(
        {
          error:
            "Gemini rate limit reached (429). Wait briefly or use your own Gemini API key in Local BYOK settings.",
          code: "RATE_LIMITED_PROVIDER",
        },
        { status: 429, headers: { "Cache-Control": "no-store" } },
      );
    }

    if (!res.ok) {
      throw new ApiError(
        "TRANSLATE_UNREACHABLE",
        `Gemini transcription failed (${res.status}). Check your key or retry briefly.`,
      );
    }

    const data = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
    const parsed = parseGeminiMvTranscribeJson(rawText, body, mockResult);

    return NextResponse.json(
      {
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
