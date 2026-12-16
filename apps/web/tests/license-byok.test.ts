import { describe, expect, it } from "vitest";
import { approveLicense, effectiveLicenseStatus, formatLicenseCountdown, registerDevice, type RegisteredDevice } from "@/lib/license/policy";
import { getBrowserDeviceId } from "@/lib/license/device-client";
import { BYOK_VAULT_STORAGE_KEY, CANONICAL_BYOK_STORAGE_KEY, EMPTY_BYOK_VAULT, readByokVault, writeByokVault } from "@/lib/byok/vault";
import { readLocalByokKeys } from "@/lib/byok-local";
import { tryWithKeyFailover } from "@/lib/byok/vault";

function memoryStorage() {
  const values = new Map<string, string>();
  return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); }, values };
}

describe("commercial license policy", () => {
  it("calculates 30-day and lifetime plans and countdowns", () => {
    const now = new Date("2026-01-01T00:00:00Z");
    const pass = approveLicense("PASS_30D", now);
    expect(pass.licenseExpiresAt?.toISOString()).toBe("2026-01-31T00:00:00.000Z");
    expect(formatLicenseCountdown(pass.licenseExpiresAt, pass.licensePlan, "en", now)).toBe("Remaining: 30d 0h");
    expect(formatLicenseCountdown(pass.licenseExpiresAt, pass.licensePlan, "my", now)).toBe("သက်တမ်းကျန်: 30 ရက် 0 နာရီ");
    expect(approveLicense("LIFETIME", now).licenseExpiresAt).toBeNull();
    expect(effectiveLicenseStatus({ licenseStatus: "ACTIVE", licenseExpiresAt: pass.licenseExpiresAt }, new Date("2026-02-01"))).toBe("EXPIRED");
  });
  it("limits an account to two device ids until reset", () => {
    let devices: RegisteredDevice[] = [];
    const one = registerDevice(devices, "device-1"); expect(one.ok).toBe(true); if (one.ok) devices = one.devices;
    const two = registerDevice(devices, "device-2"); expect(two.ok).toBe(true); if (two.ok) devices = two.devices;
    expect(registerDevice(devices, "device-3").ok).toBe(false);
    devices = [];
    expect(registerDevice(devices, "device-3").ok).toBe(true);
  });
  it("creates a stable persistent browser device id", () => {
    const storage = memoryStorage();
    expect(getBrowserDeviceId(storage)).toBe(getBrowserDeviceId(storage));
  });
});

describe("local BYOK vault", () => {
  it("serializes two-tier keys in the vault-only localStorage slot", () => {
    const storage = memoryStorage();
    const next = { ...EMPTY_BYOK_VAULT, geminiPrimary: { provider: "gemini" as const, value: "primary-secret" }, geminiBackup: { provider: "gemini" as const, value: "backup-secret" } };
    writeByokVault(next, storage);
    expect(storage.values.has(BYOK_VAULT_STORAGE_KEY)).toBe(true);
    expect(readByokVault(storage)).toEqual(next);
    expect(JSON.parse(storage.values.get(CANONICAL_BYOK_STORAGE_KEY)!)).toMatchObject({ geminiApiKey: "primary-secret", geminiBackupApiKey: "backup-secret" });
    expect(readLocalByokKeys(storage)).toMatchObject({ geminiApiKey: "primary-secret", geminiBackupApiKey: "backup-secret" });
  });
  it("fails over from Tier 1 to Tier 2 on 429 quota exhaustion", async () => {
    const attempts: string[] = [];
    const res = await tryWithKeyFailover([
      { tier: 1 as const, id: "primary", run: async () => { attempts.push("primary"); throw new Error("429 quota depleted"); } },
      { tier: 2 as const, id: "backup", run: async () => { attempts.push("backup"); return "ok"; } },
    ]);
    expect(res).toEqual({ value: "ok", keyId: "backup", tier: 2 });
    expect(attempts).toEqual(["primary", "backup"]);
  });
});
