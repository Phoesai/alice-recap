import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { createAiRegistry } from "@alice/ai";
import { AI_ENGINE_PREFERENCES } from "@alice/core/ai-gateway";
import { movieContextSchema } from "@alice/core/pipeline";
import { requireAuth } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { env } from "@/lib/env";
import { jsonError, parseJson } from "@/lib/http";

export const dynamic = "force-dynamic";

const hooksRequestSchema = z.object({
  title: z.string().trim().max(255).optional(),
  movieContext: movieContextSchema.nullable().optional(),
  lang: z.enum(["my", "en"]).default("my"),
  variation: z.number().int().min(0).max(10_000).default(0),
  aiProvider: z.enum(AI_ENGINE_PREFERENCES).optional(),
});

export async function POST(request: NextRequest) {
  try {
    verifyCsrf(request);
    await requireAuth(request);
    const body = await parseJson(request, hooksRequestSchema);

    const parsed = hooksRequestSchema.parse(body);
    const ai = createAiRegistry({ aiMock: env().AI_MOCK });
    const result = await ai.generateHooks(
      {
        title: parsed.title,
        movieContext: parsed.movieContext ?? null,
        lang: parsed.lang,
        variationSeed: parsed.variation,
      },
      { providerPreference: parsed.aiProvider },
    );

    return NextResponse.json(result, {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    return jsonError(err);
  }
}
