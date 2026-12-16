"use client";

import { useEffect, useState } from "react";
import { formatLicenseCountdown } from "@/lib/license/policy";

type LicensePlan = "NONE" | "PASS_30D" | "LIFETIME";
type RegisteredDevice = { deviceId: string; label: string; lastSeenAt: string };

export function LicenseDashboard({
  status,
  plan,
  expiresAt,
  devices,
  locale,
}: {
  status: "PENDING" | "ACTIVE" | "EXPIRED" | "SUSPENDED";
  plan: LicensePlan;
  expiresAt: string | Date | null;
  devices: RegisteredDevice[];
  locale: "en" | "my";
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const active = status === "ACTIVE" && (!expiresAt || new Date(expiresAt).getTime() > now);
  const planLabel = plan === "PASS_30D" ? "30-Day Pass" : plan === "LIFETIME" ? "Lifetime" : "Not activated";
  const countdown = active
    ? formatLicenseCountdown(expiresAt, plan, locale, new Date(now))
    : status === "EXPIRED" || (status === "ACTIVE" && expiresAt && new Date(expiresAt).getTime() <= now)
      ? (locale === "my" ? "သက်တမ်းကုန်ဆုံး" : "Expired")
      : (locale === "my" ? "Admin အတည်ပြုရန် စောင့်ဆိုင်းနေသည်" : "Awaiting Admin activation");

  return (
    <section className="studio-card space-y-4 p-5 sm:p-6" aria-labelledby="license-dashboard-title">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="license-dashboard-title" className="text-lg font-semibold text-brand-foreground">My License</h2>
          <p className="mt-1 text-xs text-brand-muted">Account license and registered devices</p>
        </div>
        <span className={`rounded-full border px-3 py-1 text-xs font-semibold ${active ? "border-emerald-400/30 bg-emerald-400/10 text-emerald-200" : "border-amber-400/30 bg-amber-400/10 text-amber-100"}`}>
          {status === "ACTIVE" && active ? "Active" : status === "SUSPENDED" ? "Suspended" : status === "EXPIRED" || (status === "ACTIVE" && !active) ? "Expired" : "Pending"}
        </span>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="studio-subcard min-w-0 p-3.5">
          <p className="text-[11px] text-brand-muted">License Status</p>
          <p className="mt-1 truncate text-sm font-semibold text-brand-foreground">{status === "ACTIVE" && active ? "Active" : status}</p>
        </div>
        <div className="studio-subcard min-w-0 p-3.5">
          <p className="text-[11px] text-brand-muted">Plan</p>
          <p className="mt-1 truncate text-sm font-semibold text-brand-foreground">{planLabel}</p>
        </div>
        <div className="studio-subcard min-w-0 p-3.5">
          <p className="text-[11px] text-brand-muted">Remaining Time</p>
          <p className="mt-1 text-sm font-semibold text-brand-foreground">{countdown}</p>
        </div>
      </div>
      <div className="studio-subcard space-y-2 p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-brand-foreground">Registered Devices</h3>
          <span className="rounded-full border border-white/10 px-2.5 py-1 text-xs tabular-nums text-brand-muted">{devices.length} / 2</span>
        </div>
        {devices.length ? <ul className="space-y-1.5 text-xs text-brand-muted">{devices.map((device) => <li key={device.deviceId} className="flex flex-wrap justify-between gap-2"><span className="min-w-0 truncate text-brand-foreground">{device.label || "Browser"}</span><span>Last seen {new Date(device.lastSeenAt).toLocaleDateString()}</span></li>)}</ul> : <p className="text-xs text-brand-muted">No registered devices yet. Sign in on a device to register it.</p>}
      </div>
    </section>
  );
}
