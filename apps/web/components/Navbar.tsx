"use client";

import { useCallback, useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { LOCALES, LOCALE_COOKIE, type Locale } from "@alice/core/i18n";
import { apiFetch } from "@/lib/client-api";
import { dictionary } from "@/lib/i18n";
import { IconAlert, IconClose, IconMenu, IconShield, IconSparkles, IconWallet } from "./Icons";

type MeResponse = {
  user: {
    id: string;
    email: string;
    name: string | null;
    role: "USER" | "ADMIN";
    planId: string;
    credits: number;
  } | null;
  flags: { maintenance: boolean; banner: string };
  adminTesting?: boolean;
};

export function Navbar({ initialLocale }: { initialLocale: Locale }) {
  const router = useRouter();
  const pathname = usePathname() || "/";
  const [locale, setLocale] = useState<Locale>(initialLocale);
  const [me, setMe] = useState<MeResponse | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const t = dictionary(locale);

  const loadMe = useCallback(async () => {
    const res = await apiFetch<MeResponse>("/api/auth/me");
    if (res.ok) setMe(res.data);
  }, []);

  useEffect(() => {
    void loadMe();
    const onAuthChange = () => void loadMe();
    window.addEventListener("alice-auth-change", onAuthChange);
    return () => window.removeEventListener("alice-auth-change", onAuthChange);
  }, [loadMe]);

  function switchLocale(next: Locale) {
    document.cookie = `${LOCALE_COOKIE}=${next}; path=/; max-age=${60 * 60 * 24 * 365}; SameSite=Lax`;
    setLocale(next);
    router.refresh();
  }

  async function handleLogout() {
    await apiFetch<{ ok: boolean }>("/api/auth/logout", { method: "POST" });
    window.dispatchEvent(new Event("alice-auth-change"));
    setMobileOpen(false);
    router.push("/login");
    router.refresh();
  }

  async function handleRestoreAdmin() {
    setRestoring(true);
    const res = await apiFetch<{ ok: boolean }>("/api/admin/system/restore-admin", {
      method: "POST",
    });
    setRestoring(false);
    if (res.ok) {
      window.dispatchEvent(new Event("alice-auth-change"));
      router.push("/admin");
      router.refresh();
    }
  }

  const navLinkClass = (href: string) => {
    const active = pathname === href || (href !== "/" && pathname.startsWith(`${href}/`));
    return `rounded-lg px-2.5 py-1.5 text-xs font-medium transition ${
      active
        ? "bg-white/12 text-brand-foreground shadow-inner shadow-white/5"
        : "text-brand-muted hover:bg-white/[0.06] hover:text-brand-foreground"
    }`;
  };

  return (
    <header className="sticky top-0 z-40 border-b border-white/[0.08] bg-[#07080c]/80 backdrop-blur-xl">
      {me?.adminTesting ? (
        <div className="flex flex-wrap items-center justify-center gap-3 border-b border-indigo-400/20 bg-indigo-500/15 px-4 py-1.5 text-xs text-indigo-100">
          <span className="inline-flex items-center gap-1.5">
            <IconShield className="h-3.5 w-3.5 text-indigo-300" />
            {t["admin.testingAsUserBanner"]}
          </span>
          <button
            type="button"
            disabled={restoring}
            onClick={() => void handleRestoreAdmin()}
            className="rounded-md border border-indigo-300/40 bg-indigo-500/30 px-2.5 py-0.5 font-medium text-brand-foreground hover:bg-indigo-500/50 disabled:opacity-50"
          >
            {restoring ? t["common.loading"] : t["admin.restoreAdmin"]}
          </button>
        </div>
      ) : null}

      {me?.flags?.maintenance ? (
        <div className="flex items-center justify-center gap-2 border-b border-[var(--alice-accent)]/55 bg-[var(--alice-accent)]/20 px-4 py-2 text-center text-xs text-[var(--alice-link)]">
          <IconAlert className="h-3.5 w-3.5 shrink-0" />
          <span>{me.flags.banner || t.errors.MAINTENANCE}</span>
        </div>
      ) : null}

      <nav className="mx-auto flex max-w-6xl items-center gap-3 px-4 py-3 sm:px-6">
        <a href="/" className="group flex items-center gap-2.5">
          <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-gradient-to-br from-rose-500 via-rose-600 to-fuchsia-600 text-brand-foreground shadow-md shadow-rose-500/25 transition group-hover:scale-105">
            <IconSparkles className="h-4 w-4" />
          </span>
          <span className="text-sm font-bold tracking-tight text-brand-foreground">{t["app.name"]}</span>
        </a>

        {/* Desktop links */}
        <div className="ml-4 hidden items-center gap-1 md:flex">
          <a href="/studio" className={navLinkClass("/studio")}>
            {t["nav.studio"]}
          </a>
          <a href="/splitter" className={navLinkClass("/splitter")}>
            {t["nav.splitter"]}
          </a>
          <a href="/thumbnail" className={navLinkClass("/thumbnail")}>
            {t["nav.thumbnail"]}
          </a>
          <a href="/creator" className={navLinkClass("/creator")}>
            {t["nav.creator"]}
          </a>
          <a href="/plans" className={navLinkClass("/plans")}>
            {t["nav.plans"]}
          </a>
          {me?.user ? (
            <>
              <a href="/library" className={navLinkClass("/library")}>
                {t["nav.library"]}
              </a>
              <a href="/manual" className={navLinkClass("/manual")}>
                {t["nav.manual"]}
              </a>
              <a href="/wallet" className={navLinkClass("/wallet")}>
                {t["nav.wallet"]}
              </a>
              <a href="/settings" className={navLinkClass("/settings")}>
                {t["nav.settings"]}
              </a>
              <a href="/account" className={navLinkClass("/account")}>
                {t["nav.account"]}
              </a>
              {me.user.role === "ADMIN" ? (
                <a
                  href="/admin"
                  className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium transition ${
                    pathname.startsWith("/admin")
                      ? "bg-[var(--alice-primary)]/15 text-[var(--alice-link)] ring-1 ring-rose-500/40"
                      : "text-[var(--alice-link)] hover:bg-[var(--alice-primary)]/15 hover:text-[var(--alice-link)]"
                  }`}
                >
                  <IconShield className="h-3.5 w-3.5" />
                  {t["nav.admin"]}
                </a>
              ) : null}
            </>
          ) : null}
        </div>

        <div className="ml-auto flex items-center gap-2.5">
          {me?.user ? (
            <div className="hidden items-center gap-2 sm:flex">
              <a
                href="/wallet"
                className="inline-flex items-center gap-1.5 rounded-full border border-white/12 bg-white/[0.04] px-3 py-1 text-xs font-medium text-brand-muted hover:border-[var(--alice-primary)]/40 hover:bg-white/[0.08]"
              >
                <IconWallet className="h-3.5 w-3.5 text-[var(--alice-link)]" />
                {me.user.role === "ADMIN" ? (
                  <>
                    <span className="font-semibold text-[var(--alice-link)]">∞</span>
                    <span className="text-[var(--alice-link)]">{t["common.unlimited"]}</span>
                  </>
                ) : (
                  <>
                    <span className="tabular-nums font-semibold text-brand-foreground">{me.user.credits}</span>
                    <span className="text-brand-muted">{t["common.credits"]}</span>
                  </>
                )}
              </a>
              <button
                type="button"
                onClick={handleLogout}
                className="studio-btn-secondary !px-2.5 !py-1 !text-xs"
              >
                {t["auth.signout"]}
              </button>
            </div>
          ) : (
            <div className="hidden items-center gap-2 sm:flex">
              <a href="/login" className="studio-btn-secondary !px-3 !py-1.5 !text-xs">
                {t["auth.signin"]}
              </a>
              <a href="/register" className="studio-btn-primary !px-3 !py-1.5 !text-xs">
                {t["auth.signup"]}
              </a>
            </div>
          )}

          {/* Locale switcher */}
          <div className="flex items-center gap-0.5 rounded-lg border border-white/12 bg-black/40 p-0.5 text-[11px]">
            {LOCALES.map((loc) => (
              <button
                key={loc}
                type="button"
                onClick={() => switchLocale(loc)}
                className={`rounded-md px-2 py-1 font-medium uppercase transition ${
                  locale === loc
                    ? "bg-white/15 text-brand-foreground shadow-sm"
                    : "text-brand-muted hover:text-brand-muted"
                }`}
              >
                {loc}
              </button>
            ))}
          </div>

          <button
            type="button"
            aria-label="Menu"
            onClick={() => setMobileOpen((prev) => !prev)}
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-white/12 bg-white/[0.04] text-brand-muted md:hidden"
          >
            {mobileOpen ? <IconClose className="h-4 w-4" /> : <IconMenu className="h-4 w-4" />}
          </button>
        </div>
      </nav>

      {/* Mobile menu */}
      {mobileOpen ? (
        <div className="space-y-3 border-t border-white/10 bg-[#0b0d14] px-4 py-4 md:hidden">
          <div className="grid grid-cols-2 gap-2">
            <a href="/studio" onClick={() => setMobileOpen(false)} className={navLinkClass("/studio")}>
              {t["nav.studio"]}
            </a>
            <a href="/splitter" onClick={() => setMobileOpen(false)} className={navLinkClass("/splitter")}>
              {t["nav.splitter"]}
            </a>
            <a href="/thumbnail" onClick={() => setMobileOpen(false)} className={navLinkClass("/thumbnail")}>
              {t["nav.thumbnail"]}
            </a>
            <a href="/creator" onClick={() => setMobileOpen(false)} className={navLinkClass("/creator")}>
              {t["nav.creator"]}
            </a>
            <a href="/plans" onClick={() => setMobileOpen(false)} className={navLinkClass("/plans")}>
              {t["nav.plans"]}
            </a>
            {me?.user ? (
              <>
                <a href="/library" onClick={() => setMobileOpen(false)} className={navLinkClass("/library")}>
                  {t["nav.library"]}
                </a>
                <a href="/manual" onClick={() => setMobileOpen(false)} className={navLinkClass("/manual")}>
                  {t["nav.manual"]}
                </a>
                <a href="/wallet" onClick={() => setMobileOpen(false)} className={navLinkClass("/wallet")}>
                  {t["nav.wallet"]} ({me.user.role === "ADMIN" ? `∞ ${t["common.unlimited"]}` : me.user.credits})
                </a>
                <a href="/settings" onClick={() => setMobileOpen(false)} className={navLinkClass("/settings")}>
                  {t["nav.settings"]}
                </a>
                <a href="/account" onClick={() => setMobileOpen(false)} className={navLinkClass("/account")}>
                  {t["nav.account"]}
                </a>
                {me.user.role === "ADMIN" ? (
                  <a href="/admin" onClick={() => setMobileOpen(false)} className="rounded-lg bg-[var(--alice-primary)]/15 px-2.5 py-1.5 text-xs font-medium text-[var(--alice-link)]">
                    {t["nav.admin"]}
                  </a>
                ) : null}
              </>
            ) : null}
          </div>
          <div className="flex items-center gap-2 border-t border-white/10 pt-3">
            {me?.user ? (
              <button type="button" onClick={handleLogout} className="studio-btn-secondary w-full !text-xs">
                {t["auth.signout"]}
              </button>
            ) : (
              <>
                <a href="/login" onClick={() => setMobileOpen(false)} className="studio-btn-secondary flex-1 !text-xs">
                  {t["auth.signin"]}
                </a>
                <a href="/register" onClick={() => setMobileOpen(false)} className="studio-btn-primary flex-1 !text-xs">
                  {t["auth.signup"]}
                </a>
              </>
            )}
          </div>
        </div>
      ) : null}
    </header>
  );
}
