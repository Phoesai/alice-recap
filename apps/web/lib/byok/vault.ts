export const BYOK_VAULT_STORAGE_KEY = "alice.byok.vault.v1";
export const CANONICAL_BYOK_STORAGE_KEY = "alice_byok_keys_v1";
export type VaultProvider = "gemini" | "groq" | "assemblyai" | "openrouter";
export type VaultKeyId = "geminiPrimary" | "geminiBackup" | "sttPrimary" | "sttBackup" | "openrouter";
export type VaultKey = { provider: VaultProvider; value: string };
export type ByokVault = Record<VaultKeyId, VaultKey>;
export const EMPTY_BYOK_VAULT: ByokVault = {
  geminiPrimary: { provider: "gemini", value: "" },
  geminiBackup: { provider: "gemini", value: "" },
  sttPrimary: { provider: "groq", value: "" },
  sttBackup: { provider: "assemblyai", value: "" },
  openrouter: { provider: "openrouter", value: "" },
};
export type VaultStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
export function readByokVault(storage?: VaultStorage | null): ByokVault {
  const target = storage === undefined ? (typeof window !== "undefined" ? window.localStorage : null) : storage;
  if (!target) return structuredClone(EMPTY_BYOK_VAULT);
  try {
    const parsed = JSON.parse(target.getItem(BYOK_VAULT_STORAGE_KEY) ?? "null") as Partial<ByokVault> | null;
    if (!parsed) return structuredClone(EMPTY_BYOK_VAULT);
    return Object.fromEntries(Object.entries(EMPTY_BYOK_VAULT).map(([id, fallback]) => {
      const entry = parsed[id as VaultKeyId];
      return [id, { provider: entry?.provider ?? fallback.provider, value: typeof entry?.value === "string" ? entry.value : "" }];
    })) as ByokVault;
  } catch { return structuredClone(EMPTY_BYOK_VAULT); }
}
export function writeByokVault(vault: ByokVault, storage?: VaultStorage | null, mirrorCanonical = true): ByokVault {
  const target = storage === undefined ? (typeof window !== "undefined" ? window.localStorage : null) : storage;
  const cleaned = Object.fromEntries(Object.entries(vault).map(([id, entry]) => [id, { provider: entry.provider, value: entry.value.trim() }])) as ByokVault;
  if (target) {
    target.setItem(BYOK_VAULT_STORAGE_KEY, JSON.stringify(cleaned));
    if (mirrorCanonical) {
      const flat = {
        geminiApiKey: cleaned.geminiPrimary.value,
        sttProvider: cleaned.sttPrimary.provider,
        sttApiKey: cleaned.sttPrimary.value,
        ...(cleaned.openrouter.value ? { openrouterKey: cleaned.openrouter.value } : {}),
        ...(cleaned.geminiBackup.value ? { geminiBackupApiKey: cleaned.geminiBackup.value } : {}),
        ...(cleaned.sttBackup.value ? { sttBackupProvider: cleaned.sttBackup.provider, sttBackupApiKey: cleaned.sttBackup.value } : {}),
      };
      target.setItem(CANONICAL_BYOK_STORAGE_KEY, JSON.stringify(flat));
    }
  }
  return cleaned;
}
export async function tryWithKeyFailover<T>(keys: Array<{ tier: 1 | 2; id: string; run: () => Promise<T> }>, isRetryable: (error: unknown) => boolean = (e) => /429|quota|temporar|503/i.test(String(e))): Promise<{ value: T; keyId: string; tier: 1 | 2 }> {
  let lastError: unknown;
  for (const key of keys) {
    try { return { value: await key.run(), keyId: key.id, tier: key.tier }; }
    catch (error) { lastError = error; if (!isRetryable(error)) throw error; }
  }
  throw lastError ?? new Error("No BYOK keys configured");
}
