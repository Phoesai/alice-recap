"use client";

import { useEffect, useState } from "react";
import { type Locale } from "@alice/core/i18n";
import { apiFetch } from "@/lib/client-api";
import { dictionary } from "@/lib/i18n";
import { LicenseDashboard } from "./LicenseDashboard";

type LicenseData = {
  user: {
    role: "USER" | "ADMIN";
    licenseStatus: "PENDING" | "ACTIVE" | "EXPIRED" | "SUSPENDED";
    licensePlan: "NONE" | "PASS_30D" | "LIFETIME";
    licenseExpiresAt: string | null;
    registeredDevices: unknown;
  } | null;
};
type RegisteredDevice = { deviceId: string; label: string; lastSeenAt: string };

function parseDevices(value: unknown): RegisteredDevice[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is RegisteredDevice => Boolean(item && typeof item === "object" && "deviceId" in item && "label" in item && "lastSeenAt" in item));
}

export function WalletPanel({ locale }: { locale: Locale }) {
  const t = dictionary(locale);
  const [data, setData] = useState<LicenseData | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    void apiFetch<LicenseData>("/api/auth/me").then((result) => {
      if (!active) return;
      if (result.ok) setData(result.data);
      else setError(result.error.error);
    });
    return () => { active = false; };
  }, []);
  if (error) return <div className="studio-card mx-auto max-w-md space-y-3 p-6 text-sm"><p>{error}</p><a href="/login" className="underline">{t["auth.signin"]}</a></div>;
  if (!data) return <p className="text-sm text-brand-muted">{t["common.loading"]}</p>;
  if (!data.user) return <div className="studio-card mx-auto max-w-md space-y-3 p-6 text-sm"><p>{t.errors.AUTH_REQUIRED}</p><a href="/login" className="underline">{t["auth.signin"]}</a></div>;
  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <header><h1 className="text-2xl font-bold text-brand-foreground">My License &amp; Registered Devices</h1><p className="mt-1 text-sm text-brand-muted">Manage your 30-Day Pass or Lifetime account license.</p></header>
      <LicenseDashboard status={data.user.licenseStatus} plan={data.user.licensePlan} expiresAt={data.user.licenseExpiresAt} devices={parseDevices(data.user.registeredDevices)} locale={locale === "my" ? "my" : "en"} />
      <div className="studio-subcard flex flex-wrap items-center justify-between gap-3 p-4">
        <p className="max-w-2xl text-sm leading-relaxed text-brand-muted">Need a 30-Day Pass or Lifetime License? Contact Admin for current payment details and send your payment proof to activate your account.</p>
        <a href="/plans" className="studio-btn-primary min-h-11">View License Plans</a>
      </div>
    </div>
  );
}
