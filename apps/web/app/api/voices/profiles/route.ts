import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@alice/db";
import { requireAuth } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { jsonError, parseJson } from "@/lib/http";

export const dynamic = "force-dynamic";

const createVoiceProfileSchema = z.object({
  name: z.string().trim().min(1).max(80),
  gender: z.enum(["MALE", "FEMALE", "NEUTRAL"]).default("NEUTRAL"),
  provider: z.enum(["edge", "elevenlabs", "fish-audio", "custom"]).default("edge"),
  externalVoiceId: z.string().trim().min(1).max(160),
  sampleAudioUrl: z.string().trim().url().max(512).optional().nullable(),
});

export async function GET(request: NextRequest) {
  try {
    const ctx = await requireAuth(request);
    const profiles = await prisma.userVoiceProfile.findMany({
      where: { userId: ctx.user.id },
      orderBy: { createdAt: "desc" },
    });
    return NextResponse.json(
      { voiceProfiles: profiles },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    verifyCsrf(request);
    const ctx = await requireAuth(request);
    const body = await parseJson(request, createVoiceProfileSchema);

    const profile = await prisma.userVoiceProfile.create({
      data: {
        userId: ctx.user.id,
        name: body.name,
        gender: body.gender ?? "NEUTRAL",
        provider: body.provider ?? "edge",
        externalVoiceId: body.externalVoiceId,
        sampleAudioUrl: body.sampleAudioUrl ?? null,
      },
    });
    return NextResponse.json(
      { voiceProfile: profile },
      { status: 201, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}
