import { fetchWithPublicDnsPinning } from "@alice/core/ai-gateway-server";
import { ApiError } from "@alice/core/errors";
import { redactSecrets } from "../key-pool";
import { classifyTerminalProviderFailure } from "../provider-failure";
import type { TtsSynthesisInput, TtsSynthesisProvider } from "./provider";

export function createElevenLabsTtsProvider(opts?: {
  apiKey?: string;
  fetchImpl?: typeof fetch;
}): TtsSynthesisProvider {
  return {
    id: "elevenlabs",
    async synthesize(input, callOpts) {
      const apiKey = (opts?.apiKey ?? process.env.ELEVENLABS_API_KEY ?? "").trim();
      if (!apiKey) {
        throw new ApiError(
          "TTS_FAILED",
          "ElevenLabs TTS provider is not configured (set ELEVENLABS_API_KEY).",
        );
      }
      const requestedVoiceId = input.voiceIdOverride?.trim() || input.externalVoiceId?.trim() || input.voiceId.trim();
      if (!/^[a-zA-Z0-9_-]{10,64}$/.test(requestedVoiceId)) {
        throw new ApiError("TTS_FAILED", "ElevenLabs voice ID must contain 10 to 64 letters, numbers, underscores, or hyphens.");
      }
      const voiceRef = encodeURIComponent(requestedVoiceId);
      const modelId = input.modelId ?? (input.lang === "my" ? "eleven_v3" : "eleven_multilingual_v2");
      const fetchFn = opts?.fetchImpl ?? fetchWithPublicDnsPinning;
      const res = await fetchFn(`https://api.elevenlabs.io/v1/text-to-speech/${voiceRef}`, {
        method: "POST",
        headers: {
          "xi-api-key": apiKey,
          "Content-Type": "application/json",
          Accept: "audio/mpeg",
        },
        body: JSON.stringify({
          text: input.text.trim(),
          model_id: modelId,
          voice_settings: {
            stability: 0.5,
            similarity_boost: 0.78,
            speed: Math.max(0.7, Math.min(1.2, input.rate ?? 1)),
          },
        }),
        signal: callOpts?.signal,
      });
      if (!res.ok) {
        const detail = redactSecrets((await res.text().catch(() => "")).slice(0, 400));
        const failureKind = classifyTerminalProviderFailure({
          httpStatus: res.status,
          detail,
        });
        throw new ApiError(
          "TTS_FAILED",
          `ElevenLabs TTS failed (${res.status})${detail ? `: ${detail}` : ""}`,
          {
            provider: "elevenlabs",
            httpStatus: res.status,
            ...(failureKind ? { nonRetryable: true, failureKind } : {}),
          },
        );
      }
      const audio = Buffer.from(await res.arrayBuffer());
      if (audio.byteLength === 0) {
        throw new ApiError("TTS_FAILED", "ElevenLabs TTS returned empty audio");
      }
      const safeRate = Math.max(0.5, Math.min(2, input.rate ?? 1));
      const seconds = Math.max(1, Number((input.text.trim().length / (13 * safeRate)).toFixed(2)));
      return { audio, seconds, provider: "elevenlabs" };
    },
  };
}
