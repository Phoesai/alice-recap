import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { ApiError } from "@alice/core/errors";
import { resolveVoiceConfig } from "@alice/core/render";
import { createAiRegistry } from "@alice/ai";
import { requireAuth } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { env } from "@/lib/env";
import { jsonError, parseJson } from "@/lib/http";

export const dynamic = "force-dynamic";

const previewSchema = z.object({
  voiceId: z.string().trim().min(1).max(80),
  lang: z.enum(["my", "th", "en"]).optional(),
  text: z.string().trim().min(1).max(300).optional(),
  rate: z.number().min(0.5).max(2).optional(),
});

export async function POST(request: NextRequest) {
  try {
    verifyCsrf(request);
    await requireAuth(request);
    const body = await parseJson(request, previewSchema);

    const voice = resolveVoiceConfig(body.voiceId, body.lang ?? "my");
    const sampleText = body.text || voice.previewText;
    const ai = createAiRegistry({ aiMock: env().AI_MOCK });

    const tts = await ai.synthesizeTts({
      text: sampleText,
      voiceId: voice.id,
      rate: body.rate ?? 1,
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
      },
    });
  } catch (err) {
    return jsonError(err);
  }
}
