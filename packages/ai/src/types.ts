import type { Readable } from "node:stream";
import type { TargetLength, VoiceGenre } from "@alice/core/look";
import type { MovieContext, RecapPlan } from "@alice/core/pipeline";
import type { EndingStyle, NarrativePov } from "@alice/core/studio";

export type Segment = {
  start: number;
  end: number;
  text: string;
  translated?: string;
};

export interface SttAdapter {
  id:
    | "groq"
    | "assemblyai"
    | "openai"
    | "gemini"
    | "user-groq"
    | "user-assemblyai"
    | "user-gemini"
    | `user-groq-backup-${number}`
    | `user-assemblyai-backup-${number}`
    | "mock";
  transcribe(
    input: { audio: Buffer | Readable; languageCode?: string; durationHintSec?: number },
    opts?: { signal?: AbortSignal },
  ): Promise<{ segments: Segment[]; language: string }>;
  healthCheck(key?: string): Promise<{ ok: boolean; message?: string }>;
}

export interface TranslateAdapter {
  id:
    | "gemini"
    | "groq"
    | "openai"
    | "deepseek"
    | "openrouter"
    | "user-gemini"
    | "user-openrouter"
    | "user-groq"
    | "user-openai"
    | `user-gemini-backup-${number}`
    | "mock";
  translate(
    input: {
      segments: Segment[];
      from: string;
      to: string;
      style?: "recap" | "literal";
      movieContext?: MovieContext;
      keepNames?: readonly string[];
      narrativePov?: NarrativePov;
    },
    opts?: { signal?: AbortSignal },
  ): Promise<{ segments: Segment[] }>;
  healthCheck(key?: string): Promise<{ ok: boolean; message?: string }>;
}

export interface TtsAdapter {
  id: "edge" | "http" | "gemini" | "openai" | "mock";
  synthesize(
    input: {
      text: string;
      voiceId: string;
      rate?: number;
      pitch?: number;
      genre?: Exclude<VoiceGenre, "auto">;
    },
    opts?: { signal?: AbortSignal },
  ): Promise<{ audio: Buffer; seconds: number }>;
}

export type RecapKeyframe = {
  timestampSec: number;
  mimeType: "image/jpeg";
  dataBase64: string;
};

export interface RecapScriptAdapter {
  id: "gemini" | "groq" | "openrouter" | "openai" | "deepseek" | "mock";
  plan(
    input: {
      segments: Segment[];
      durationSeconds: number;
      mode: "AI" | "PRO";
      lang: string;
      keyframes?: RecapKeyframe[];
      titleHint?: string;
      movieContext?: MovieContext;
      targetLength?: TargetLength;
      narrativePov?: NarrativePov;
      endingStyle?: EndingStyle;
      noEnding?: boolean;
      keepNames?: readonly string[];
    },
    opts?: { signal?: AbortSignal },
  ): Promise<RecapPlan>;
}

export type AiProviderOperation =
  | "stt"
  | "translate"
  | "recap-script"
  | "condense"
  | "movie-context"
  | "hooks"
  | "dubbing"
  | "tts";

export type AiProviderDiagnosticEvent = {
  operation: AiProviderOperation;
  provider: string;
  nextProvider?: string;
  status: "attempt" | "failover" | "success" | "failed";
  httpStatus?: number;
  reason?: string;
  message: string;
};

export type ProviderErrorDetails = {
  retryAfterSec?: number;
  provider?: string;
  status?: number;
};
