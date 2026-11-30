import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import {
  createKeyPool,
  generateAiPosterCover,
  renderCinematicFallbackPosterPng,
} from "@alice/ai";
import { getAuthContext } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { env } from "@/lib/env";
import { jsonError, parseJson } from "@/lib/http";

export const dynamic = "force-dynamic";

const generateImageSchema = z.object({
  prompt: z.string().trim().min(2).max(1200),
  title: z.string().trim().max(180).optional(),
  moodId: z.string().trim().max(80).optional(),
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
    const rawBody = await parseJson(request, generateImageSchema);
    const body = generateImageSchema.parse(rawBody);

    const ctx = await getAuthContext(request, { allowOfflineDevFallback: true }).catch(() => null);
    const headerByok = request.headers.get("x-gemini-api-key")?.trim() || "";
    const byokKey = body.byokGeminiKey?.trim() || headerByok;
    const serverKey = ctx ? resolveServerGeminiKey() : "";
    const activeKey = byokKey || serverKey;

    if (!env().AI_MOCK && activeKey) {
      const transientPool = createKeyPool({ keys: [activeKey] });
      const generated = await generateAiPosterCover({
        title: body.title,
        customPrompt: body.prompt,
        lang: "en",
        aiMock: false,
        geminiPool: transientPool,
      });

      const mimeType = generated.format === "jpg" ? "image/jpeg" : "image/png";
      return NextResponse.json(
        {
          imageDataUrl: `data:${mimeType};base64,${generated.bytes.toString("base64")}`,
          mimeType,
          provider:
            generated.provider === "cinematic-fallback"
              ? "cinematic-fallback"
              : byokKey
                ? `byok:${generated.provider}`
                : generated.provider,
          promptUsed: generated.promptUsed,
        },
        { status: 200, headers: { "Cache-Control": "no-store" } },
      );
    }

    // Square 1:1 pure-Node procedural artwork PNG ($0 server compute / AI_MOCK offline fallback)
    const pngBytes = renderCinematicFallbackPosterPng({
      width: 640,
      height: 640,
      genre: body.moodId,
      customPrompt: body.prompt,
      seedText: `${body.title ?? ""}|${body.prompt}`,
    });

    return NextResponse.json(
      {
        imageDataUrl: `data:image/png;base64,${pngBytes.toString("base64")}`,
        mimeType: "image/png",
        provider: env().AI_MOCK ? "mock" : "procedural-fallback",
        promptUsed: body.prompt,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}
