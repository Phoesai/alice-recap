import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { createAiRegistry } from "@alice/ai";
import { movieContextSchema } from "@alice/core/pipeline";
import { storage } from "@alice/pipeline";
import { requireAuth, requireNotMaintenance } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { env } from "@/lib/env";
import { jsonError, parseJson } from "@/lib/http";
import { randomToken } from "@/lib/session";

export const dynamic = "force-dynamic";

const coverRequestSchema = z.object({
  title: z.string().trim().max(255).optional(),
  movieContext: movieContextSchema.nullable().optional(),
  hookLine1: z.string().trim().max(120).optional(),
  hookLine2: z.string().trim().max(120).optional(),
  customPrompt: z.string().trim().max(300).optional(),
  lang: z.enum(["my", "en"]).default("my"),
});

export async function POST(request: NextRequest) {
  try {
    verifyCsrf(request);
    const ctx = await requireAuth(request);
    await requireNotMaintenance();
    const body = await parseJson(request, coverRequestSchema);

    const parsed = coverRequestSchema.parse(body);
    const ai = createAiRegistry({ aiMock: env().AI_MOCK });
    const generated = await ai.generateCover({
      title: parsed.title,
      movieContext: parsed.movieContext ?? null,
      hookLine1: parsed.hookLine1,
      hookLine2: parsed.hookLine2,
      customPrompt: parsed.customPrompt,
      lang: parsed.lang,
    });

    const relPath = `posters/${ctx.user.id}/cover_${randomToken(10)}.${generated.format}`;
    await storage.writeFile(relPath, generated.bytes);

    return NextResponse.json(
      {
        bgImagePath: relPath,
        previewUrl: `/api/look/poster?path=${encodeURIComponent(relPath)}`,
        provider: generated.provider,
        format: generated.format,
      },
      { status: 201, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}
