import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { ApiError } from "@alice/core/errors";
import {
  resolveVoiceConfig,
  resolveVoiceProsody,
  shapeTtsTextForProsody,
  VOICE_GENRE_PROFILES,
} from "@alice/core/render";
import { createAiRegistry, redactSecrets, type UserVoiceProfileRef } from "@alice/ai";
import { prisma } from "@alice/db";
import { requireActiveLicense } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { env } from "@/lib/env";
import { jsonError, parseJson } from "@/lib/http";

export const dynamic = "force-dynamic";

const previewSchema = z.object({
  voiceId: z.string().trim().min(1).max(120),
  provider: z.enum(["edge", "elevenlabs", "fish-audio", "custom-clone"]).optional(),
  voiceIdOverride: z.string().trim().regex(/^[a-zA-Z0-9_-]{10,64}$/).optional(),
  modelId: z.enum(["eleven_multilingual_v2", "eleven_v3"]).optional(),
  lang: z.enum(["my", "en"]).optional(),
  text: z.string().trim().min(1).max(120).optional(),
  rate: z.number().min(0.5).max(2).optional(),
  speechRate: z.number().min(0.75).max(1.75).optional(),
  pitchOffset: z.number().min(-8).max(8).optional(),
  voiceGenre: z.enum(["auto", "horror", "romance", "action", "mystery"]).optional(),
  movieTone: z.enum(["horror", "romance", "action", "mystery"]).optional(),
});

export async function POST(request: NextRequest) {
  try {
    verifyCsrf(request);
    const ctx = await requireActiveLicense(request);
    const body = await parseJson(request, previewSchema);

    let userVoiceProfiles: UserVoiceProfileRef[] = [];
    if (typeof (prisma as { userVoiceProfile?: { findMany?: unknown } }).userVoiceProfile?.findMany === "function") {
      userVoiceProfiles = await prisma.userVoiceProfile
        .findMany({ where: { userId: ctx.user.id } })
        .catch(() => []);
    }

    const matchedProfile = userVoiceProfiles.find(
      (p) => p.id === body.voiceId || p.externalVoiceId === body.voiceId,
    );
    const targetVoiceForCatalog =
      matchedProfile && matchedProfile.provider === "edge"
        ? matchedProfile.externalVoiceId
        : body.voiceId;
    const voice = resolveVoiceConfig(targetVoiceForCatalog, body.lang ?? "my");
    const prosody = resolveVoiceProsody({
      voiceGenre: body.voiceGenre,
      speechRate: body.speechRate ?? body.rate,
      movieTone: body.movieTone,
      lang: body.lang ?? voice.lang,
      voiceId: matchedProfile ? matchedProfile.externalVoiceId : voice.id,
    });
    const genreScript =
      body.voiceGenre && body.voiceGenre !== "auto"
        ? VOICE_GENRE_PROFILES[prosody.resolvedGenre].previewText[body.lang ?? voice.lang]
        : undefined;
    const sampleText = (body.text || genreScript || voice.previewText).slice(0, 120);
    const ai = createAiRegistry({ aiMock: env().AI_MOCK });

    const effectivePitch = (body.lang ?? voice.lang) === "my" ? 0 : Math.max(-12, Math.min(12, prosody.pitchHz + (body.pitchOffset ?? 0)));
    const shapedSample = shapeTtsTextForProsody(sampleText, body.lang ?? voice.lang) || sampleText;
    const tts = await ai.synthesizeTts({
      text: shapedSample.slice(0, 120),
      voiceId: matchedProfile ? matchedProfile.id : voice.id,
      ...(body.provider ? { provider: body.provider } : {}),
      ...(body.voiceIdOverride ? { voiceIdOverride: body.voiceIdOverride } : {}),
      ...(body.modelId ? { modelId: body.modelId } : {}),
      userVoiceProfiles,
      lang: body.lang ?? voice.lang,
      rate: prosody.effectiveRate,
      pitch: effectivePitch,
      genre: prosody.resolvedGenre,
    });

    if (!tts.audio || tts.audio.byteLength === 0) {
      throw new ApiError("TTS_FAILED", "Voice preview failed.");
    }

    const isWav = tts.audio.subarray(0, 4).toString("ascii") === "RIFF";
    return new NextResponse(new Uint8Array(tts.audio), {
      status: 200,
      headers: {
        "Content-Type": body.provider === "elevenlabs" ? "audio/mpeg" : isWav ? "audio/wav" : "audio/mpeg",
        "Cache-Control": "private, max-age=300",
        "X-Voice-Genre": prosody.resolvedGenre,
        "X-Voice-Pitch": String(effectivePitch),
        "X-Voice-Rate": String(prosody.effectiveRate),
      },
    });
  } catch (err) {
    if (err instanceof ApiError) {
      return jsonError(new ApiError(err.code, redactSecrets(err.message)));
    }
    return jsonError(err instanceof Error ? new Error(redactSecrets(err.message)) : err);
  }
}
