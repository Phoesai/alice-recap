import { z } from "zod";

export const BYOK_LOCAL_STORAGE_KEY = "alice_byok_keys_v1";

export const LOCAL_STT_PROVIDERS = ["groq", "assemblyai", "none"] as const;
export type LocalSttProvider = (typeof LOCAL_STT_PROVIDERS)[number];

export interface LocalByokKeys {
  geminiApiKey: string;
  sttProvider: LocalSttProvider;
  sttApiKey: string;
}

export const DEFAULT_LOCAL_BYOK_KEYS: LocalByokKeys = {
  geminiApiKey: "",
  sttProvider: "groq",
  sttApiKey: "",
};

export const localByokKeysSchema = z.object({
  geminiApiKey: z.string().trim().max(512).optional(),
  sttProvider: z.enum(LOCAL_STT_PROVIDERS).optional(),
  sttApiKey: z.string().trim().max(512).optional(),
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

export function sanitizeLocalByokKeys(raw: Partial<LocalByokKeys> | null | undefined): LocalByokKeys {
  const provider: LocalSttProvider =
    raw?.sttProvider === "assemblyai" || raw?.sttProvider === "none"
      ? raw.sttProvider
      : "groq";
  return {
    geminiApiKey: typeof raw?.geminiApiKey === "string" ? raw.geminiApiKey.trim() : "",
    sttProvider: provider,
    sttApiKey: typeof raw?.sttApiKey === "string" ? raw.sttApiKey.trim() : "",
  };
}

export function readLocalByokKeys(storage?: LocalByokStorageLike | null): LocalByokKeys {
  const target = resolveBrowserStorage(storage);
  if (!target) return { ...DEFAULT_LOCAL_BYOK_KEYS };
  try {
    const raw = target.getItem(BYOK_LOCAL_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_LOCAL_BYOK_KEYS };
    const parsed = JSON.parse(raw) as Partial<LocalByokKeys>;
    return sanitizeLocalByokKeys(parsed);
  } catch {
    return { ...DEFAULT_LOCAL_BYOK_KEYS };
  }
}

export function writeLocalByokKeys(
  next: Partial<LocalByokKeys>,
  storage?: LocalByokStorageLike | null,
): LocalByokKeys {
  const current = readLocalByokKeys(storage);
  const merged = sanitizeLocalByokKeys({ ...current, ...next });
  const target = resolveBrowserStorage(storage);
  if (target) {
    try {
      if (!merged.geminiApiKey && !merged.sttApiKey && merged.sttProvider === "groq") {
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

export function hasLocalGeminiKey(keys: LocalByokKeys): boolean {
  return keys.geminiApiKey.trim().length > 0;
}

export function hasLocalSttKey(keys: LocalByokKeys): boolean {
  return keys.sttProvider !== "none" && keys.sttApiKey.trim().length > 0;
}

export function hasAnyLocalByokKey(keys: LocalByokKeys): boolean {
  return hasLocalGeminiKey(keys) || hasLocalSttKey(keys);
}

export function maskApiKeyPreview(raw: string): string {
  const clean = raw.trim();
  if (!clean) return "";
  if (clean.length <= 8) return "••••" + clean.slice(-2);
  return `${clean.slice(0, 4)}••••${clean.slice(-4)}`;
}

/**
 * Converts per-request browser BYOK keys into transient in-memory pipeline keys.
 */
export function toEphemeralUserKeys(
  input?: z.infer<typeof localByokKeysSchema> | null,
): { groq?: string; assemblyai?: string; gemini?: string } | undefined {
  if (!input) return undefined;
  const gemini = input.geminiApiKey?.trim();
  const stt = input.sttApiKey?.trim();
  const sttProvider = input.sttProvider ?? "groq";
  const out: { groq?: string; assemblyai?: string; gemini?: string } = {};
  if (gemini) out.gemini = gemini;
  if (stt && sttProvider === "groq") out.groq = stt;
  if (stt && sttProvider === "assemblyai") out.assemblyai = stt;
  return Object.keys(out).length > 0 ? out : undefined;
}
