import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { replaceVideoAnalyzerCharacter } from "@alice/ai";
import { requireLocalSoloOrAuth } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { env } from "@/lib/env";
import { jsonError } from "@/lib/http";
import {
  readVideoAnalyzerProject,
  toPublicVideoAnalyzerProject,
  writeVideoAnalyzerProject,
} from "@/lib/video-analyzer-store";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const replaceSchema = z.object({
  projectId: z.string().trim().min(11).max(67),
  characterId: z.string().trim().min(1).max(64),
  replacementName: z.string().trim().max(120).default(""),
  replacementDescription: z.string().trim().min(1).max(1_200),
}).strict();

export async function POST(request: NextRequest) {
  try {
    verifyCsrf(request);
    const ctx = await requireLocalSoloOrAuth(request);
    const body = replaceSchema.parse(await request.json().catch(() => null));
    const project = await readVideoAnalyzerProject(ctx.user.id, body.projectId);
    const result = await replaceVideoAnalyzerCharacter({
      analysis: project,
      characterId: body.characterId,
      replacementName: body.replacementName,
      replacementDescription: body.replacementDescription,
      aiMock: env().AI_MOCK,
      signal: request.signal,
    });
    const updated = {
      ...project,
      ...result,
      id: project.id,
      userId: project.userId,
      sourceName: project.sourceName,
      ...(project.sourceUrl ? { sourceUrl: project.sourceUrl } : {}),
      createdAt: project.createdAt,
      updatedAt: new Date().toISOString(),
      transcriptionProvider: project.transcriptionProvider,
    };
    await writeVideoAnalyzerProject(updated);
    return NextResponse.json({ project: toPublicVideoAnalyzerProject(updated) }, {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    return jsonError(err);
  }
}
