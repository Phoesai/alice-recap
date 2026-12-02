import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { createAiRegistry } from "@alice/ai";
import { AI_ENGINE_PREFERENCES } from "@alice/core/ai-gateway";
import { sanitizeMovieTitle } from "@alice/core/pipeline";
import { requireLocalSoloOrAuth } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { env } from "@/lib/env";
import { jsonError, parseJson } from "@/lib/http";

export const dynamic = "force-dynamic";

const movieContextRequestSchema = z.object({
  title: z.string().trim().min(1).max(255),
  aiProvider: z.enum(AI_ENGINE_PREFERENCES).optional(),
});

export async function POST(request: NextRequest) {
  try {
    verifyCsrf(request);
    await requireLocalSoloOrAuth(request);
    const body = await parseJson(request, movieContextRequestSchema);

    const cleanedTitle = sanitizeMovieTitle(body.title) || body.title.trim();
    const ai = createAiRegistry({ aiMock: env().AI_MOCK });
    const movieContext = await ai.lookupMovieContext(
      { title: cleanedTitle },
      { providerPreference: body.aiProvider },
    );

    return NextResponse.json(
      { movieContext },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}
