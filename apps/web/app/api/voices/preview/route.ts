import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { ApiError } from "@alice/core/errors";
import {
  resolveVoiceConfig,
  resolveVoiceProsody,
  VOICE_GENRE_PROFILES,
} from "@alice/core/render";
import { createAiRegistry } from "@alice/ai";
import { requireAuth } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { env } from "@/lib/env";
import { jsonError, parseJson } from "@/lib/http";

export const dynamic = "force-dynamic";

const previewSchema = z.object({
  voiceId: z.string().trim().min(1).max(80),
  lang: z.enum(["my", "en"]).optional(),
  text: z.string().trim().min(1).max(300).optional(),
  rate: z.number().min(0.5).max(2).optional(),
  speechRate: z.number().min(0.75).max(1.75).optional(),
  voiceGenre: z.enum(["auto", "horror", "romance", "action", "mystery"]).optional(),
  movieTone: z.enum(["horror", "romance", "action", "mystery"]).optional(),
});

export async function POST(request: NextRequest) {
  try {
    verifyCsrf(request);
    await requireAuth(request);
    const body = await parseJson(request, previewSchema);

    const voice = resolveVoiceConfig(body.voiceId, body.lang ?? "my");
    const prosody = resolveVoiceProsody({
      voiceGenre: body.voiceGenre,
      speechRate: body.speechRate ?? body.rate,
      movieTone: body.movieTone,
      lang: voice.lang,
      voiceId: voice.id,
    });
    const genreScript =
      body.voiceGenre && body.voiceGenre !== "auto"
        ? VOICE_GENRE_PROFILES[prosody.resolvedGenre].previewText[voice.lang]
        : undefined;
    const sampleText = body.text || genreScript || voice.previewText;
    const ai = createAiRegistry({ aiMock: env().AI_MOCK });

    const tts = await ai.synthesizeTts({
      text: sampleText,
      voiceId: voice.id,
      rate: prosody.effectiveRate,
      pitch: prosody.pitchHz,
      genre: prosody.resolvedGenre,
    });

    if (!tts.audio || tts.audio.byteLength === 0) {
      throw new ApiError("TTS_FAILED", "Voice preview failed.");
    }

    const isWav = tts.audio.subarray(0, 4).toString("ascii") === "RIFF";
    return new NextResponse(new Uint8Array(tts.audio), {
      status: 200,
      headers: {
        "Content-Type": isWav ? "audio/wav" : "audio/mpeg",
        "Cache-Control": "private, max-age=300",
        "X-Voice-Genre": prosody.resolvedGenre,
        "X-Voice-Pitch": String(prosody.pitchHz),
        "X-Voice-Rate": String(prosody.effectiveRate),
      },
    });
  } catch (err) {
    return jsonError(err);
  }
}
