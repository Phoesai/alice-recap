import { z } from "zod";
import { readByokVault, writeByokVault } from "@/lib/byok/vault";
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
  geminiBackupApiKey?: string;
  sttBackupProvider?: "groq" | "assemblyai";
  sttBackupApiKey?: string;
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
  geminiBackupApiKey: z.string().trim().max(512).optional(),
  sttBackupProvider: z.enum(["groq", "assemblyai"]).optional(),
  sttBackupApiKey: z.string().trim().max(512).optional(),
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
  const geminiBackupApiKey = typeof raw?.geminiBackupApiKey === "string" ? (sanitizeEnvValue(raw.geminiBackupApiKey) ?? "") : "";
  const sttBackupProvider = raw?.sttBackupProvider === "assemblyai" ? "assemblyai" : raw?.sttBackupProvider === "groq" ? "groq" : undefined;
  const sttBackupApiKey = typeof raw?.sttBackupApiKey === "string" ? (sanitizeEnvValue(raw.sttBackupApiKey) ?? "") : "";

  return {
    geminiApiKey: geminiRaw,
    sttProvider: provider,
    sttApiKey: typeof raw?.sttApiKey === "string" ? (sanitizeEnvValue(raw.sttApiKey) ?? "") : "",
    ...(openrouterKey ? { openrouterKey } : {}),
    ...(groqKey ? { groqKey } : {}),
    ...(openaiCompatKey ? { openaiCompatKey } : {}),
    ...(openaiCompatBaseUrl ? { openaiCompatBaseUrl } : {}),
    ...(geminiBackupApiKey ? { geminiBackupApiKey } : {}),
    ...(sttBackupProvider ? { sttBackupProvider } : {}),
    ...(sttBackupApiKey ? { sttBackupApiKey } : {}),
  };
}

export function readLocalByokKeys(storage?: LocalByokStorageLike | null): LocalByokKeys {
  const target = resolveBrowserStorage(storage);
  if (!target) return { ...DEFAULT_LOCAL_BYOK_KEYS };
  try {
    const raw = target.getItem(BYOK_LOCAL_STORAGE_KEY);
    if (!raw) {
      const vault = readByokVault(target);
      return sanitizeLocalByokKeys({
        geminiApiKey: vault.geminiPrimary.value,
        geminiBackupApiKey: vault.geminiBackup.value,
        sttProvider: vault.sttPrimary.provider === "assemblyai" ? "assemblyai" : "groq",
        sttApiKey: vault.sttPrimary.value,
        sttBackupProvider: vault.sttBackup.provider === "groq" ? "groq" : "assemblyai",
        sttBackupApiKey: vault.sttBackup.value,
        openrouterKey: vault.openrouter.value,
      });
    }
    const parsed = JSON.parse(raw) as Partial<LocalByokKeys> & { geminiKey?: string };
    const vault = readByokVault(target);
    if (Object.values(parsed).some((value) => typeof value === "string" && value.trim())) {
      writeByokVault({
        ...vault,
        geminiPrimary: { provider: "gemini", value: parsed.geminiApiKey || parsed.geminiKey || vault.geminiPrimary.value || "" },
        sttPrimary: { provider: parsed.sttProvider === "assemblyai" ? "assemblyai" : "groq", value: parsed.sttApiKey || vault.sttPrimary.value || "" },
        openrouter: { provider: "openrouter", value: parsed.openrouterKey || vault.openrouter.value || "" },
      }, target);
      target.removeItem(BYOK_LOCAL_STORAGE_KEY);
    }
    return sanitizeLocalByokKeys({
      ...parsed,
      geminiApiKey: vault.geminiPrimary.value || parsed.geminiApiKey || parsed.geminiKey,
      geminiBackupApiKey: vault.geminiBackup.value || parsed.geminiBackupApiKey,
      sttProvider: vault.sttPrimary.provider === "assemblyai" ? "assemblyai" : (parsed.sttProvider ?? "groq"),
      sttApiKey: vault.sttPrimary.value || parsed.sttApiKey,
      sttBackupProvider: vault.sttBackup.provider === "groq" ? "groq" : parsed.sttBackupProvider,
      sttBackupApiKey: vault.sttBackup.value || parsed.sttBackupApiKey,
      openrouterKey: vault.openrouter.value || parsed.openrouterKey,
    });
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
      const vault = readByokVault(target);
      writeByokVault({
        ...vault,
        geminiPrimary: { provider: "gemini", value: merged.geminiApiKey },
        geminiBackup: { provider: "gemini", value: merged.geminiBackupApiKey ?? "" },
        sttPrimary: { provider: merged.sttProvider === "assemblyai" ? "assemblyai" : "groq", value: merged.sttApiKey },
        sttBackup: { provider: merged.sttBackupProvider ?? "assemblyai", value: merged.sttBackupApiKey ?? "" },
        openrouter: { provider: "openrouter", value: merged.openrouterKey ?? "" },
      }, target);
      target.removeItem(BYOK_LOCAL_STORAGE_KEY);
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
    target.removeItem("alice.byok.vault.v1");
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
    ["x-byok-gemini-backup", keys.geminiBackupApiKey],
    ["x-byok-stt-backup", keys.sttBackupApiKey],
    ["x-byok-stt-backup-provider", keys.sttBackupProvider],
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
    sttApiKey: headers.get("x-byok-assemblyai") ?? headers.get("x-byok-groq") ?? undefined,
    geminiBackupApiKey: headers.get("x-byok-gemini-backup") ?? undefined,
    sttBackupApiKey: headers.get("x-byok-stt-backup") ?? undefined,
    sttBackupProvider: headers.get("x-byok-stt-backup-provider") ?? undefined,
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
    ...(gemini ? { geminiKey: gemini, ...(input.geminiBackupApiKey ? { geminiKeys: [gemini, sanitizeEnvValue(input.geminiBackupApiKey)!].filter(Boolean) } : {}) } : {}),
    ...(openrouter ? { openrouterKey: openrouter } : {}),
    ...(groq ? { groqKey: groq, ...(input.sttBackupProvider === "groq" && input.sttBackupApiKey ? { groqKeys: [groq, input.sttBackupApiKey] } : {}) } : {}),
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
      geminiKeys?: string[];
      groqKeys?: string[];
      assemblyaiKeys?: string[];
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
    geminiKeys?: string[];
    groqKeys?: string[];
    assemblyaiKeys?: string[];
  } = {};

  if (gemini) {
    out.gemini = gemini;
    if (input.geminiBackupApiKey) out.geminiKeys = [gemini, sanitizeEnvValue(input.geminiBackupApiKey)!].filter(Boolean);
  }
  if (stt && sttProvider === "groq") out.groq = stt;
  else if (groqText) out.groq = groqText;
  if (stt && sttProvider === "assemblyai") out.assemblyai = stt;
  if (input.sttBackupApiKey) {
    const backup = sanitizeEnvValue(input.sttBackupApiKey);
    if (backup && input.sttBackupProvider === "groq") {
      if (!out.groq) out.groq = backup;
      out.groqKeys = [...new Set([...(out.groq ? [out.groq] : []), ...(out.groqKeys ?? []), backup])];
    } else if (backup && input.sttBackupProvider === "assemblyai") {
      if (!out.assemblyai) out.assemblyai = backup;
      out.assemblyaiKeys = [...new Set([...(out.assemblyai ? [out.assemblyai] : []), ...(out.assemblyaiKeys ?? []), backup])];
    }
  }
  if (openrouter) out.openrouter = openrouter;
  if (openai) out.openai = openai;
  if (openaiBaseUrl) out.openaiBaseUrl = normalizeOpenAiCompatBaseUrl(openaiBaseUrl);

  return Object.keys(out).length > 0 ? out : undefined;
}
