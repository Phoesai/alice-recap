"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { type Locale } from "@alice/core/i18n";
import { apiFetch } from "@/lib/client-api";
import { dictionary, translate } from "@/lib/i18n";
import { IconCheck, IconShield, IconWallet } from "./Icons";

type MeData = {
  user: {
    id: string;
    email: string;
    name: string | null;
    role: "USER" | "ADMIN";
    planId: string;
    credits: number;
  } | null;
  wallet: {
    credits: number;
    planId: string;
    maxLenMin: number;
    manualOnly: boolean;
    perDay: number | null;
    unlimited?: boolean;
  } | null;
};

export function AccountPanel({ locale }: { locale: Locale }) {
  const router = useRouter();
  const t = dictionary(locale);
  const [me, setMe] = useState<MeData | null>(null);
  const [loading, setLoading] = useState(true);
  const [currentPw, setCurrentPw] = useState("");
  const [nextPw, setNextPw] = useState("");
  const [pwStatus, setPwStatus] = useState<string | null>(null);
  const [pwError, setPwError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void apiFetch<MeData>("/api/auth/me").then((res) => {
      if (!active) return;
      if (res.ok) setMe(res.data);
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, []);

  async function onChangePassword(e: FormEvent) {
    e.preventDefault();
    setPwError(null);
    setPwStatus(null);
    const res = await apiFetch<{ ok: boolean }>("/api/auth/password/change", {
      method: "POST",
      body: JSON.stringify({ current: currentPw, next: nextPw }),
    });
    if (!res.ok) {
      const msg = translate(locale, `errors.${res.error.code}`);
      setPwError(msg.startsWith("errors.") ? res.error.error : msg);
      return;
    }
    setCurrentPw("");
    setNextPw("");
    setPwStatus(t["auth.passwordChanged"]);
  }

  if (loading) {
    return <p className="text-sm text-[var(--alice-muted)]">{t["common.loading"]}</p>;
  }

  if (!me?.user) {
    return (
      <div className="studio-card mx-auto max-w-md space-y-4 p-6">
        <p className="text-sm text-[var(--alice-fg)]">{t.errors.AUTH_REQUIRED}</p>
        <button type="button" onClick={() => router.push("/login")} className="studio-btn-primary">
          {t["auth.signin"]}
        </button>
      </div>
    );
  }

  const initial = (me.user.name || me.user.email || "A").charAt(0).toUpperCase();

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <section className="studio-card p-6">
        <div className="flex flex-wrap items-center gap-4">
          <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--alice-primary)] text-xl font-bold text-[var(--alice-primary-contrast)] shadow-lg">
            {initial}
          </div>
          <div className="min-w-0 flex-1 space-y-1">
            <p className="text-xs text-[var(--alice-muted)]">{t["auth.signedInAs"]}</p>
            <h1 className="truncate text-xl font-bold text-[var(--alice-fg)]">{me.user.email}</h1>
          </div>
          {me.user.role === "ADMIN" ? (
            <a
              href="/admin"
              className="studio-btn-secondary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs"
            >
              <IconShield className="h-3.5 w-3.5 text-[var(--alice-primary)]" />
              {t["admin.title"]} →
            </a>
          ) : null}
        </div>

        <div className="mt-5 grid gap-3 sm:grid-cols-3">
          <div className="studio-subcard p-3.5">
            <p className="text-[11px] text-[var(--alice-muted)]">{t["auth.planLabel"]}</p>
            <p className="mt-1 text-base font-semibold uppercase text-[var(--alice-fg)]">{me.user.planId}</p>
          </div>
          <div className="studio-subcard p-3.5">
            <p className="flex items-center gap-1 text-[11px] text-[var(--alice-muted)]">
              <IconWallet className="h-3.5 w-3.5 text-[var(--alice-primary)]" />
              {t["credit.balance"]}
            </p>
            <p className="mt-1 text-base font-semibold tabular-nums text-[var(--alice-fg)]">
              {me.wallet?.unlimited || me.user.role === "ADMIN" ? (
                <span>∞ {t["admin.adminUnlimitedBadge"]}</span>
              ) : (
                `${me.user.credits} ${t["common.credits"]}`
              )}
            </p>
          </div>
          <div className="studio-subcard p-3.5">
            <p className="text-[11px] text-[var(--alice-muted)]">{t["auth.roleLabel"]}</p>
            <p className="mt-1 text-base font-semibold text-[var(--alice-fg)]">{me.user.role}</p>
          </div>
        </div>

        {me.wallet?.manualOnly ? (
          <p className="alice-accent-chip mt-3 inline-flex rounded-lg px-3 py-2 text-xs">{t["free.manualOnly"]}</p>
        ) : null}
      </section>

      <section className="studio-card space-y-4 p-6">
        <h2 className="text-base font-semibold">{t["auth.changePassword"]}</h2>

        {pwError ? (
          <div className="studio-subcard rounded-xl px-3.5 py-2.5 text-sm">
            {pwError}
          </div>
        ) : null}
        {pwStatus ? (
          <div className="studio-subcard flex items-center gap-2 rounded-xl px-3.5 py-2.5 text-sm">
            <IconCheck className="h-4 w-4 text-[var(--alice-primary)]" />
            <span>{pwStatus}</span>
          </div>
        ) : null}

        <form onSubmit={onChangePassword} className="space-y-4">
          <label className="block space-y-1.5 text-xs">
            <span className="font-medium text-[var(--alice-fg)]">{t["auth.currentPassword"]}</span>
            <input
              type="password"
              value={currentPw}
              onChange={(e) => setCurrentPw(e.target.value)}
              className="studio-input"
            />
          </label>
          <label className="block space-y-1.5 text-xs">
            <span className="font-medium text-[var(--alice-fg)]">{t["auth.newPassword"]}</span>
            <input
              type="password"
              required
              minLength={8}
              value={nextPw}
              onChange={(e) => setNextPw(e.target.value)}
              placeholder={t["auth.passwordMin"]}
              className="studio-input"
            />
          </label>
          <button type="submit" className="studio-btn-primary">
            {t["common.save"]}
          </button>
        </form>
      </section>
    </div>
  );
}
