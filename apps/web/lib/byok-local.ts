import { z } from "zod";
import {
  normalizeOpenAiCompatBaseUrl,
  sanitizeEnvValue,
  type AiGatewayKeys,
} from "@alice/core/ai-gateway";

export const BYOK_LOCAL_STORAGE_KEY = "alice_byok_keys_v1";

export const LOCAL_STT_PROVIDERS = ["groq", "assemblyai", "none"] as const;
export type LocalSttProvider = (typeof LOCAL_STT_PROVIDERS)[number];

export interface LocalByokKeys {
  geminiApiKey: string;
  sttProvider: LocalSttProvider;
  sttApiKey: string;
  openrouterKey?: string;
  groqKey?: string;
  openaiCompatKey?: string;
  openaiCompatBaseUrl?: string;
}

export const DEFAULT_LOCAL_BYOK_KEYS: LocalByokKeys = {
  geminiApiKey: "",
  sttProvider: "groq",
  sttApiKey: "",
};

export const localByokKeysSchema = z.object({
  geminiApiKey: z.string().trim().max(512).optional(),
  geminiKey: z.string().trim().max(512).optional(),
  sttProvider: z.enum(LOCAL_STT_PROVIDERS).optional(),
  sttApiKey: z.string().trim().max(512).optional(),
  openrouterKey: z.string().trim().max(512).optional(),
  groqKey: z.string().trim().max(512).optional(),
  openaiCompatKey: z.string().trim().max(512).optional(),
  openaiCompatBaseUrl: z.string().trim().max(512).optional(),
});

export type LocalByokStorageLike = Pick<
  Storage,
  "getItem" | "setItem" | "removeItem"
>;

function resolveBrowserStorage(storage?: LocalByokStorageLike | null): LocalByokStorageLike | null {
  if (storage !== undefined) return storage;
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function sanitizeLocalByokKeys(
  raw: (Partial<LocalByokKeys> & { geminiKey?: string }) | null | undefined,
): LocalByokKeys {
  const provider: LocalSttProvider =
    raw?.sttProvider === "assemblyai" || raw?.sttProvider === "none"
      ? raw.sttProvider
      : "groq";
  const geminiSan =
    typeof raw?.geminiApiKey === "string" ? sanitizeEnvValue(raw.geminiApiKey) : "";
  const geminiLegacySan =
    typeof raw?.geminiKey === "string" ? sanitizeEnvValue(raw.geminiKey) : "";
  const geminiRaw = geminiSan || geminiLegacySan || "";
  const openrouterKey =
    typeof raw?.openrouterKey === "string" ? (sanitizeEnvValue(raw.openrouterKey) ?? "") : "";
  const groqKey =
    typeof raw?.groqKey === "string" ? (sanitizeEnvValue(raw.groqKey) ?? "") : "";
  const openaiCompatKey =
    typeof raw?.openaiCompatKey === "string" ? (sanitizeEnvValue(raw.openaiCompatKey) ?? "") : "";
  const rawCompatUrl =
    typeof raw?.openaiCompatBaseUrl === "string"
      ? (sanitizeEnvValue(raw.openaiCompatBaseUrl) ?? "")
      : "";
  const openaiCompatBaseUrl = rawCompatUrl ? normalizeOpenAiCompatBaseUrl(rawCompatUrl) : "";

  return {
    geminiApiKey: geminiRaw,
    sttProvider: provider,
    sttApiKey: typeof raw?.sttApiKey === "string" ? (sanitizeEnvValue(raw.sttApiKey) ?? "") : "",
    ...(openrouterKey ? { openrouterKey } : {}),
    ...(groqKey ? { groqKey } : {}),
    ...(openaiCompatKey ? { openaiCompatKey } : {}),
    ...(openaiCompatBaseUrl ? { openaiCompatBaseUrl } : {}),
  };
}

export function readLocalByokKeys(storage?: LocalByokStorageLike | null): LocalByokKeys {
  const target = resolveBrowserStorage(storage);
  if (!target) return { ...DEFAULT_LOCAL_BYOK_KEYS };
  try {
    const raw = target.getItem(BYOK_LOCAL_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_LOCAL_BYOK_KEYS };
    const parsed = JSON.parse(raw) as Partial<LocalByokKeys> & { geminiKey?: string };
    return sanitizeLocalByokKeys(parsed);
  } catch {
    return { ...DEFAULT_LOCAL_BYOK_KEYS };
  }
}

export function writeLocalByokKeys(
  next: Partial<LocalByokKeys> & { geminiKey?: string },
  storage?: LocalByokStorageLike | null,
): LocalByokKeys {
  const current = readLocalByokKeys(storage);
  const merged = sanitizeLocalByokKeys({ ...current, ...next });
  const target = resolveBrowserStorage(storage);
  if (target) {
    try {
      const isEmpty =
        !merged.geminiApiKey &&
        !merged.sttApiKey &&
        !merged.openrouterKey &&
        !merged.groqKey &&
        !merged.openaiCompatKey &&
        !merged.openaiCompatBaseUrl &&
        merged.sttProvider === "groq";
      if (isEmpty) {
        target.removeItem(BYOK_LOCAL_STORAGE_KEY);
      } else {
        target.setItem(BYOK_LOCAL_STORAGE_KEY, JSON.stringify(merged));
      }
    } catch {
      // ignore storage quota errors
    }
  }
  return merged;
}

export function clearLocalByokKeys(storage?: LocalByokStorageLike | null): void {
  const target = resolveBrowserStorage(storage);
  if (!target) return;
  try {
    target.removeItem(BYOK_LOCAL_STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
}

export function localByokHeaders(keys: LocalByokKeys): Record<string, string> {
  const headers: Record<string, string> = {};
  const values: Array<[string, string | undefined]> = [
    ["x-byok-gemini", keys.geminiApiKey],
    ["x-byok-openrouter", keys.openrouterKey],
    ["x-byok-groq", keys.groqKey || (keys.sttProvider === "groq" ? keys.sttApiKey : undefined)],
    ["x-byok-openai", keys.openaiCompatKey],
    ["x-byok-openai-base-url", keys.openaiCompatBaseUrl],
    ["x-byok-assemblyai", keys.sttProvider === "assemblyai" ? keys.sttApiKey : undefined],
  ];
  for (const [name, value] of values) {
    if (value?.trim()) headers[name] = value.trim();
  }
  return headers;
}

export function localByokKeysFromHeaders(headers: Headers): z.infer<typeof localByokKeysSchema> | undefined {
  const raw = {
    geminiApiKey: headers.get("x-byok-gemini") ?? undefined,
    openrouterKey: headers.get("x-byok-openrouter") ?? undefined,
    groqKey: headers.get("x-byok-groq") ?? undefined,
    openaiCompatKey: headers.get("x-byok-openai") ?? undefined,
    openaiCompatBaseUrl: headers.get("x-byok-openai-base-url") ?? undefined,
    sttProvider: headers.has("x-byok-assemblyai") ? "assemblyai" : undefined,
    sttApiKey: headers.get("x-byok-assemblyai") ?? undefined,
  };
  const parsed = localByokKeysSchema.safeParse(raw);
  if (!parsed.success || !Object.values(raw).some(Boolean)) return undefined;
  return parsed.data;
}

export function hasLocalGeminiKey(
  keys: Pick<LocalByokKeys, "geminiApiKey"> & Partial<LocalByokKeys>,
): boolean {
  return keys.geminiApiKey.trim().length > 0;
}

export function hasLocalSttKey(keys: LocalByokKeys): boolean {
  return keys.sttProvider !== "none" && keys.sttApiKey.trim().length > 0;
}

export function hasLocalFailoverKey(keys: LocalByokKeys): boolean {
  return Boolean(
    keys.openrouterKey?.trim() ||
      keys.groqKey?.trim() ||
      keys.openaiCompatKey?.trim() ||
      keys.openaiCompatBaseUrl?.trim(),
  );
}

/** The free Studio gate accepts only primary text-generation providers, not STT-only credentials. */
export function hasPrimaryAiByokKey(keys: LocalByokKeys): boolean {
  return Boolean(keys.geminiApiKey.trim() || keys.openrouterKey?.trim() || keys.groqKey?.trim());
}

export function hasAnyLocalByokKey(keys: LocalByokKeys): boolean {
  return hasLocalGeminiKey(keys) || hasLocalSttKey(keys) || hasLocalFailoverKey(keys);
}

export function maskApiKeyPreview(raw: string): string {
  const clean = raw.trim();
  if (!clean) return "";
  if (clean.length <= 8) return "••••" + clean.slice(-2);
  return `${clean.slice(0, 4)}••••${clean.slice(-4)}`;
}

/**
 * Converts per-request browser BYOK keys into transient in-memory AI Gateway keys
 * (used for Gemini -> OpenRouter -> Groq -> OpenAI-compatible failover).
 */
export function toAiGatewayKeys(
  input?: z.infer<typeof localByokKeysSchema> | null,
): AiGatewayKeys {
  if (!input) return {};
  const gemini = sanitizeEnvValue(input.geminiApiKey ?? input.geminiKey ?? "");
  const openrouter = sanitizeEnvValue(input.openrouterKey);
  const groq =
    sanitizeEnvValue(input.groqKey) ||
    (input.sttProvider === "groq" ? sanitizeEnvValue(input.sttApiKey) : "");
  const openaiKey = sanitizeEnvValue(input.openaiCompatKey);
  const openaiBaseUrl = sanitizeEnvValue(input.openaiCompatBaseUrl);

  return {
    ...(gemini ? { geminiKey: gemini } : {}),
    ...(openrouter ? { openrouterKey: openrouter } : {}),
    ...(groq ? { groqKey: groq } : {}),
    ...(openaiKey ? { openaiCompatKey: openaiKey } : {}),
    ...(openaiBaseUrl ? { openaiCompatBaseUrl: normalizeOpenAiCompatBaseUrl(openaiBaseUrl) } : {}),
  };
}

/**
 * Converts per-request browser BYOK keys into transient in-memory pipeline keys.
 */
export function toEphemeralUserKeys(
  input?: z.infer<typeof localByokKeysSchema> | null,
):
  | {
      groq?: string;
      assemblyai?: string;
      gemini?: string;
      openrouter?: string;
      openai?: string;
      openaiBaseUrl?: string;
    }
  | undefined {
  if (!input) return undefined;
  const gemini = sanitizeEnvValue(input.geminiApiKey ?? input.geminiKey ?? "");
  const stt = sanitizeEnvValue(input.sttApiKey);
  const sttProvider = input.sttProvider ?? "groq";
  const openrouter = sanitizeEnvValue(input.openrouterKey);
  const groqText = sanitizeEnvValue(input.groqKey);
  const openai = sanitizeEnvValue(input.openaiCompatKey);
  const openaiBaseUrl = sanitizeEnvValue(input.openaiCompatBaseUrl);

  const out: {
    groq?: string;
    assemblyai?: string;
    gemini?: string;
    openrouter?: string;
    openai?: string;
    openaiBaseUrl?: string;
  } = {};

  if (gemini) out.gemini = gemini;
  if (stt && sttProvider === "groq") out.groq = stt;
  else if (groqText) out.groq = groqText;
  if (stt && sttProvider === "assemblyai") out.assemblyai = stt;
  if (openrouter) out.openrouter = openrouter;
  if (openai) out.openai = openai;
  if (openaiBaseUrl) out.openaiBaseUrl = normalizeOpenAiCompatBaseUrl(openaiBaseUrl);

  return Object.keys(out).length > 0 ? out : undefined;
}
