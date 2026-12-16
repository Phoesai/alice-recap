export type LicenseStatus = "PENDING" | "ACTIVE" | "EXPIRED" | "SUSPENDED";
export type LicensePlan = "NONE" | "PASS_30D" | "LIFETIME";
export type RegisteredDevice = { deviceId: string; label: string; lastSeenAt: string };

export function approveLicense(plan: Exclude<LicensePlan, "NONE">, now = new Date()) {
  return {
    licenseStatus: "ACTIVE" as const,
    licensePlan: plan,
    licenseExpiresAt: plan === "PASS_30D" ? new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000) : null,
  };
}

export function effectiveLicenseStatus(input: { licenseStatus: LicenseStatus; licenseExpiresAt: Date | string | null }, now = new Date()): LicenseStatus {
  if (input.licenseStatus === "ACTIVE" && input.licenseExpiresAt && new Date(input.licenseExpiresAt).getTime() <= now.getTime()) return "EXPIRED";
  return input.licenseStatus;
}

export function formatLicenseCountdown(expiresAt: Date | string | null, plan: LicensePlan, locale: "en" | "my" = "en", now = new Date()): string {
  if (plan === "LIFETIME") return locale === "my" ? "တစ်သက်စာ" : "Lifetime";
  if (!expiresAt) return locale === "my" ? "လိုင်စင်မရှိပါ" : "No active license";
  const ms = Math.max(0, new Date(expiresAt).getTime() - now.getTime());
  const days = Math.floor(ms / 86_400_000);
  const hours = Math.floor((ms % 86_400_000) / 3_600_000);
  return locale === "my" ? `သက်တမ်းကျန်: ${days} ရက် ${hours} နာရီ` : `Remaining: ${days}d ${hours}h`;
}

export function registerDevice(devices: RegisteredDevice[], deviceId: string, label = "Browser", now = new Date()): { ok: true; devices: RegisteredDevice[] } | { ok: false; devices: RegisteredDevice[] } {
  const next = devices.filter((d) => d.deviceId !== deviceId);
  if (!devices.some((d) => d.deviceId === deviceId) && devices.length >= 2) return { ok: false, devices };
  next.push({ deviceId, label: label.slice(0, 100), lastSeenAt: now.toISOString() });
  return { ok: true, devices: next };
}
