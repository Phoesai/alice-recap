import type { VoiceGenre } from "@alice/core/look";

export const VOICE_CUE_MAX_CHARS = 200;

export type VoicePreviewRequestParams = {
  voiceId: string;
  lang: "my" | "en";
  text: string;
  speechRate?: number;
  voiceGenre?: VoiceGenre;
  movieTone?: "horror" | "romance" | "action" | "mystery";
  pitchOffset?: number;
  rateOffset?: number;
};

export function clampCuePreviewText(raw: string, maxChars = VOICE_CUE_MAX_CHARS): string {
  const normalized = raw.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxChars) return normalized;
  return normalized.slice(0, maxChars).trim();
}

export function buildVoicePreviewPayload(params: VoicePreviewRequestParams): {
  voiceId: string;
  lang: "my" | "en";
  text: string;
  speechRate: number;
  pitchOffset?: number;
  voiceGenre: VoiceGenre;
  movieTone?: "horror" | "romance" | "action" | "mystery";
} {
  const text = clampCuePreviewText(params.text, VOICE_CUE_MAX_CHARS);
  const rawRate = typeof params.speechRate === "number" ? params.speechRate : 1;
  const rateOffset = typeof params.rateOffset === "number" ? params.rateOffset : 0;
  const speechRate = Number(Math.max(0.75, Math.min(1.75, rawRate + rateOffset)).toFixed(2));
  const pitchOffset = Number(Math.max(-8, Math.min(8, params.pitchOffset ?? 0)).toFixed(1));
  return {
    voiceId: params.voiceId.trim() || "my-nilar",
    lang: params.lang,
    text,
    speechRate,
    voiceGenre: params.voiceGenre ?? "auto",
    ...(pitchOffset ? { pitchOffset } : {}),
    ...(params.movieTone ? { movieTone: params.movieTone } : {}),
  };
}

export async function requestVoicePreviewBlob(opts: {
  payload: VoicePreviewRequestParams;
  csrfToken: string;
  fetchImpl?: typeof fetch;
}): Promise<{ ok: true; blob: Blob } | { ok: false; code: string; error: string }> {
  const fetchFn = opts.fetchImpl ?? fetch;
  const body = buildVoicePreviewPayload(opts.payload);
  if (!body.text) {
    return { ok: false, code: "VALIDATION_FAILED", error: "Please enter a sample sentence first." };
  }

  const res = await fetchFn("/api/voices/preview", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-CSRF-Token": opts.csrfToken,
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const err = (await res.json().catch(() => null)) as { code?: string; error?: string } | null;
    return {
      ok: false,
      code: err?.code ?? "TTS_FAILED",
      error: err?.error ?? `Voice preview failed (${res.status})`,
    };
  }

  const blob = await res.blob();
  return { ok: true, blob };
}
