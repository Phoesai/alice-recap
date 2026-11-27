import { ApiError } from "@alice/core/errors";
import type { VoiceGenre } from "@alice/core/look";
import { createEdgeTtsAdapter } from "./edge";

export type TtsProviderId = "edge" | "elevenlabs" | "fish-audio" | "custom-clone";

export type UserVoiceProfileProvider = "edge" | "elevenlabs" | "fish-audio" | "custom";

export type UserVoiceProfileRef = {
  id: string;
  name?: string;
  gender?: string;
  provider: string;
  externalVoiceId: string;
  sampleAudioUrl?: string | null;
};

export type TtsSynthesisInput = {
  text: string;
  voiceId: string;
  externalVoiceId?: string;
  provider?: TtsProviderId;
  rate?: number;
  pitch?: number;
  genre?: Exclude<VoiceGenre, "auto">;
  lang?: string;
  sampleAudioUrl?: string | null;
};

export type TtsSynthesisResult = {
  audio: Buffer;
  seconds: number;
  provider: TtsProviderId | string;
};

export interface TtsSynthesisProvider {
  readonly id: TtsProviderId;
  supportsVoice?(voiceId: string): boolean;
  synthesize(
    input: TtsSynthesisInput,
    opts?: { signal?: AbortSignal },
  ): Promise<TtsSynthesisResult>;
}

export function normalizeUserProfileProvider(raw?: string | null): TtsProviderId {
  switch ((raw ?? "").trim().toLowerCase()) {
    case "elevenlabs":
      return "elevenlabs";
    case "fish-audio":
    case "fish_audio":
      return "fish-audio";
    case "custom":
    case "custom-clone":
      return "custom-clone";
    case "edge":
    default:
      return "edge";
  }
}

export function resolveVoiceProfileTarget(params: {
  voiceId: string;
  userVoiceProfiles?: readonly UserVoiceProfileRef[];
}): {
  provider: TtsProviderId;
  voiceId: string;
  externalVoiceId?: string;
  sampleAudioUrl?: string | null;
  matchedProfile?: UserVoiceProfileRef;
} {
  const cleanId = params.voiceId.trim();
  const matched = params.userVoiceProfiles?.find(
    (p) => p.id === cleanId || p.externalVoiceId === cleanId,
  );
  if (matched) {
    return {
      provider: normalizeUserProfileProvider(matched.provider),
      voiceId: matched.externalVoiceId || cleanId,
      externalVoiceId: matched.externalVoiceId,
      sampleAudioUrl: matched.sampleAudioUrl ?? null,
      matchedProfile: matched,
    };
  }
  return {
    provider: "edge",
    voiceId: cleanId,
  };
}

export function createEdgeTtsSynthesisProvider(opts?: {
  execImpl?: Parameters<typeof createEdgeTtsAdapter>[0] extends infer A
    ? A extends { execImpl?: infer E }
      ? E
      : never
    : never;
}): TtsSynthesisProvider {
  const edge = createEdgeTtsAdapter(opts?.execImpl ? { execImpl: opts.execImpl } : undefined);
  return {
    id: "edge",
    supportsVoice() {
      return true;
    },
    async synthesize(input, callOpts) {
      const targetVoice = input.externalVoiceId?.trim() || input.voiceId;
      const res = await edge.synthesize(
        {
          text: input.text,
          voiceId: targetVoice,
          rate: input.rate,
          pitch: input.pitch,
          genre: input.genre,
        },
        callOpts,
      );
      return {
        audio: res.audio,
        seconds: res.seconds,
        provider: "edge",
      };
    },
  };
}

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
      const voiceRef = encodeURIComponent((input.externalVoiceId || input.voiceId).trim());
      if (!voiceRef) {
        throw new ApiError("TTS_FAILED", "ElevenLabs voice ID is required.");
      }
      const fetchFn = opts?.fetchImpl ?? fetch;
      const res = await fetchFn(`https://api.elevenlabs.io/v1/text-to-speech/${voiceRef}`, {
        method: "POST",
        headers: {
          "xi-api-key": apiKey,
          "Content-Type": "application/json",
          Accept: "audio/mpeg",
        },
        body: JSON.stringify({
          text: input.text.trim(),
          model_id: "eleven_multilingual_v2",
          voice_settings: {
            stability: 0.5,
            similarity_boost: 0.78,
            speed: Math.max(0.7, Math.min(1.2, input.rate ?? 1)),
          },
        }),
        signal: callOpts?.signal,
      });
      if (!res.ok) {
        throw new ApiError("TTS_FAILED", `ElevenLabs TTS failed (${res.status})`);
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

export function createFishAudioTtsProvider(opts?: {
  apiKey?: string;
  fetchImpl?: typeof fetch;
}): TtsSynthesisProvider {
  return {
    id: "fish-audio",
    async synthesize(input, callOpts) {
      const apiKey = (opts?.apiKey ?? process.env.FISH_AUDIO_API_KEY ?? "").trim();
      if (!apiKey) {
        throw new ApiError(
          "TTS_FAILED",
          "Fish Audio TTS provider is not configured (set FISH_AUDIO_API_KEY).",
        );
      }
      const referenceId = (input.externalVoiceId || input.voiceId).trim();
      if (!referenceId) {
        throw new ApiError("TTS_FAILED", "Fish Audio reference_id is required.");
      }
      const fetchFn = opts?.fetchImpl ?? fetch;
      const res = await fetchFn("https://api.fish.audio/v1/tts", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          text: input.text.trim(),
          reference_id: referenceId,
          format: "mp3",
          prosody: {
            speed: Math.max(0.5, Math.min(2, input.rate ?? 1)),
          },
        }),
        signal: callOpts?.signal,
      });
      if (!res.ok) {
        throw new ApiError("TTS_FAILED", `Fish Audio TTS failed (${res.status})`);
      }
      const audio = Buffer.from(await res.arrayBuffer());
      if (audio.byteLength === 0) {
        throw new ApiError("TTS_FAILED", "Fish Audio TTS returned empty audio");
      }
      const safeRate = Math.max(0.5, Math.min(2, input.rate ?? 1));
      const seconds = Math.max(1, Number((input.text.trim().length / (13 * safeRate)).toFixed(2)));
      return { audio, seconds, provider: "fish-audio" };
    },
  };
}

export function createCustomCloneTtsProvider(opts?: {
  endpointUrl?: string;
  apiKey?: string;
  fetchImpl?: typeof fetch;
}): TtsSynthesisProvider {
  return {
    id: "custom-clone",
    async synthesize(input, callOpts) {
      const endpointUrl = (
        opts?.endpointUrl ??
        process.env.CUSTOM_VOICE_CLONE_URL ??
        ""
      ).trim();
      if (!endpointUrl) {
        throw new ApiError(
          "TTS_FAILED",
          "Custom voice clone provider is not configured (set CUSTOM_VOICE_CLONE_URL).",
        );
      }
      const apiKey = (opts?.apiKey ?? process.env.CUSTOM_VOICE_CLONE_API_KEY ?? "").trim();
      const fetchFn = opts?.fetchImpl ?? fetch;
      const res = await fetchFn(endpointUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
        },
        body: JSON.stringify({
          text: input.text.trim(),
          voiceId: (input.externalVoiceId || input.voiceId).trim(),
          sampleAudioUrl: input.sampleAudioUrl ?? undefined,
          rate: Math.max(0.5, Math.min(2, input.rate ?? 1)),
          lang: input.lang,
        }),
        signal: callOpts?.signal,
      });
      if (!res.ok) {
        throw new ApiError("TTS_FAILED", `Custom clone TTS failed (${res.status})`);
      }
      const audio = Buffer.from(await res.arrayBuffer());
      if (audio.byteLength === 0) {
        throw new ApiError("TTS_FAILED", "Custom clone TTS returned empty audio");
      }
      const safeRate = Math.max(0.5, Math.min(2, input.rate ?? 1));
      const seconds = Math.max(1, Number((input.text.trim().length / (13 * safeRate)).toFixed(2)));
      return { audio, seconds, provider: "custom-clone" };
    },
  };
}

export function createTtsProviderRegistry(opts?: {
  providers?: TtsSynthesisProvider[];
  fetchImpl?: typeof fetch;
}) {
  const map = new Map<TtsProviderId, TtsSynthesisProvider>();
  const defaults: TtsSynthesisProvider[] =
    opts?.providers && opts.providers.length > 0
      ? opts.providers
      : [
          createEdgeTtsSynthesisProvider(),
          createElevenLabsTtsProvider({ fetchImpl: opts?.fetchImpl }),
          createFishAudioTtsProvider({ fetchImpl: opts?.fetchImpl }),
          createCustomCloneTtsProvider({ fetchImpl: opts?.fetchImpl }),
        ];
  for (const p of defaults) {
    map.set(p.id, p);
  }

  return {
    get(id: TtsProviderId): TtsSynthesisProvider | undefined {
      return map.get(id);
    },
    listIds(): TtsProviderId[] {
      return [...map.keys()];
    },
    async synthesize(
      input: TtsSynthesisInput & { userVoiceProfiles?: readonly UserVoiceProfileRef[] },
      callOpts?: { signal?: AbortSignal },
    ): Promise<TtsSynthesisResult> {
      const resolved = input.provider
        ? {
            provider: input.provider,
            voiceId: input.voiceId,
            externalVoiceId: input.externalVoiceId,
            sampleAudioUrl: input.sampleAudioUrl,
          }
        : resolveVoiceProfileTarget({
            voiceId: input.voiceId,
            userVoiceProfiles: input.userVoiceProfiles,
          });

      const provider = map.get(resolved.provider);
      if (!provider) {
        throw new ApiError("TTS_FAILED", `Unsupported TTS provider: ${resolved.provider}`);
      }
      return provider.synthesize(
        {
          ...input,
          provider: resolved.provider,
          voiceId: resolved.voiceId,
          externalVoiceId: input.externalVoiceId ?? resolved.externalVoiceId,
          sampleAudioUrl: input.sampleAudioUrl ?? resolved.sampleAudioUrl,
        },
        callOpts,
      );
    },
  };
}
