"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { LOCALES, LOCALE_COOKIE, type Locale } from "@alice/core/i18n";
import { apiFetch } from "@/lib/client-api";
import { dictionary, translate } from "@/lib/i18n";
import {
  groupToolsByCategory,
  CREATOR_TOOLS,
  isRouteActive,
  recordRecentTool,
  TOOL_CATEGORIES,
  type CreatorTool,
} from "@/lib/tool-registry";
import {
  IconAlert,
  IconCheck,
  IconChevronDown,
  IconClose,
  IconFilm,
  IconGrid,
  IconHistory,
  IconImage,
  IconLayers,
  IconMenu,
  IconMic,
  IconMusic,
  IconScissors,
  IconSearch,
  IconShield,
  IconSparkles,
  IconUser,
  IconWallet,
} from "./Icons";
import { ThemeQuickControls } from "./ThemeQuickControls";
import { QuickModesDrawer } from "./QuickModesDrawer";
import { AliceLogo } from "./AliceLogo";
import { useThemePreferences } from "./ThemeProvider";
import { ApiKeyVaultModal } from "./byok/ApiKeyVaultModal";
import { formatLicenseCountdown } from "@/lib/license/policy";

type MeResponse = {
  user: {
    id: string;
    email: string;
    name: string | null;
    role: "USER" | "ADMIN";
    planId: string;
    credits: number;
    licenseStatus: "PENDING" | "ACTIVE" | "EXPIRED" | "SUSPENDED";
    licensePlan: "NONE" | "PASS_30D" | "LIFETIME";
    licenseExpiresAt: string | null;
  } | null;
  flags: { maintenance: boolean; banner: string };
  adminTesting?: boolean;
};

function ToolMiniIcon({ id, className }: { id: CreatorTool["id"]; className?: string }) {
  switch (id) {
    case "studio":
      return <IconFilm className={className} />;
    case "music-video":
      return <IconMusic className={className} />;
    case "splitter":
      return <IconScissors className={className} />;
    case "analyzer":
      return <IconSearch className={className} />;
    case "voices":
      return <IconMic className={className} />;
    case "thumbnail":
      return <IconImage className={className} />;
    case "images":
      return <IconSparkles className={className} />;
    case "creator":
      return <IconSparkles className={className} />;
    case "library":
      return <IconLayers className={className} />;
  }
}

export function UnifiedNav({
  initialLocale,
  currentPathname = "/",
  initialToolsOpen = false,
  initialDrawerOpen = false,
}: {
  initialLocale: Locale;
  currentPathname?: string;
  initialToolsOpen?: boolean;
  initialDrawerOpen?: boolean;
}) {
  const [pathname, setPathname] = useState<string>(currentPathname || "/");
  const [locale, setLocale] = useState<Locale>(initialLocale);
  const { preferences, updatePreferences } = useThemePreferences();
  const [me, setMe] = useState<MeResponse | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(initialToolsOpen);
  const [drawerOpen, setDrawerOpen] = useState(initialDrawerOpen);
  const [quickModesOpen, setQuickModesOpen] = useState(false);
  const [mobileMoreOpen, setMobileMoreOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [vaultOpen, setVaultOpen] = useState(false);
  const [clockNow, setClockNow] = useState(() => Date.now());
  const dropdownRef = useRef<HTMLDivElement | null>(null);
  const accountDropdownRef = useRef<HTMLDivElement | null>(null);

  const t = dictionary(locale);
  const licenseExpired = Boolean(me?.user?.licenseExpiresAt && new Date(me.user.licenseExpiresAt).getTime() <= clockNow);
  const hasActiveLicense = Boolean(me?.user && (me.user.role === "ADMIN" || (me.user.licenseStatus === "ACTIVE" && !licenseExpired)));
  const grouped = useMemo(() => groupToolsByCategory(), []);

  useEffect(() => {
    setLocale(preferences.language);
  }, [preferences.language]);

  useEffect(() => {
    const timer = window.setInterval(() => setClockNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const loadMe = useCallback(async () => {
    const res = await apiFetch<MeResponse>("/api/auth/me");
    if (res.ok) setMe(res.data);
  }, []);

  useEffect(() => {
    if (typeof window !== "undefined") {
      setPathname(window.location.pathname || "/");
    }
    void loadMe();
    const onAuthChange = () => void loadMe();
    window.addEventListener("alice-auth-change", onAuthChange);
    return () => window.removeEventListener("alice-auth-change", onAuthChange);
  }, [loadMe]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setToolsOpen(false);
        setDrawerOpen(false);
        setQuickModesOpen(false);
        setMobileMoreOpen(false);
        setAccountOpen(false);
      }
    };
    const onPointerDown = (event: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setToolsOpen(false);
      }
      if (accountDropdownRef.current && !accountDropdownRef.current.contains(event.target as Node)) {
        setAccountOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    document.addEventListener("mousedown", onPointerDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("mousedown", onPointerDown);
    };
  }, []);

  function switchLocale(next: Locale) {
    document.cookie = `${LOCALE_COOKIE}=${next}; path=/; max-age=${60 * 60 * 24 * 365}; SameSite=Lax`;
    setLocale(next);
    // Persist locally and through the preferences provider before re-fetching
    // server-rendered copy. The browser event lets other client surfaces react
    // without coupling this navigation component to Next's App Router context.
    void updatePreferences({ language: next }).catch(() => {});
    window.dispatchEvent(new CustomEvent("alice-locale-change", { detail: { locale: next } }));
    window.location.reload();
  }

  async function handleLogout() {
    await apiFetch<{ ok: boolean }>("/api/auth/logout", { method: "POST" });
    window.dispatchEvent(new Event("alice-auth-change"));
    setMobileMoreOpen(false);
    setDrawerOpen(false);
    if (typeof window !== "undefined") {
      window.location.assign("/login");
    }
  }

  async function handleRestoreAdmin() {
    setRestoring(true);
    const res = await apiFetch<{ ok: boolean }>("/api/admin/system/restore-admin", {
      method: "POST",
    });
    setRestoring(false);
    if (res.ok) {
      window.dispatchEvent(new Event("alice-auth-change"));
      if (typeof window !== "undefined") {
        window.location.assign("/admin");
      }
    }
  }

  const navLinkClass = (href: string) => {
    const active = isRouteActive(pathname, href);
    return `alice-nav-link inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-xs font-medium transition ${
      active ? "alice-nav-active" : ""
    }`;
  };

  const bottomTabClass = () =>
    "alice-bottom-tab flex min-h-[50px] flex-col items-center justify-center gap-0.5 rounded-xl px-1 py-1.5 text-[11px] font-semibold transition";

  return (
    <>
      <header
        data-testid="unified-nav"
        className="alice-app-header alice-glass-nav max-w-full overflow-x-clip border-b"
      >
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

        <nav className="mx-auto flex w-full max-w-6xl items-center gap-1.5 overflow-x-clip px-3 py-2.5 sm:px-5 xl:gap-2.5 xl:px-6">
          <a href="/hub" className="group flex shrink-0 items-center gap-2.5">
            <AliceLogo size={32} variant="nav" showWordmark={false} className="transition group-hover:scale-105" />
            <span className="hidden text-sm font-bold tracking-tight text-[var(--alice-fg)] sm:inline">{t["app.name"]}</span>
          </a>

          {/* Desktop Primary Links */}
          <div data-testid="desktop-primary-links" className="ml-2 hidden min-w-0 flex-1 items-center gap-1.5 lg:flex xl:gap-2.5">
            <a
              href="/hub"
              aria-current={isRouteActive(pathname, "/hub") ? "page" : undefined}
              className={navLinkClass("/hub")}
            >
              <IconGrid className="h-3.5 w-3.5" />
              <span>{t["nav.hub"]}</span>
            </a>

            <a
              href="/studio"
              aria-current={isRouteActive(pathname, "/studio") ? "page" : undefined}
              onClick={() => recordRecentTool("studio")}
              className={navLinkClass("/studio")}
            >
              <span>{t["nav.studio"]}</span>
            </a>

            {/* Categorized All Tools Dropdown */}
            <div ref={dropdownRef} className="relative">
              <button
                type="button"
                data-testid="desktop-all-tools-btn"
                aria-haspopup="menu"
                aria-expanded={toolsOpen}
                onClick={() => setToolsOpen((prev) => !prev)}
                className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium transition ${
                  toolsOpen
                    ? "bg-white/12 text-brand-foreground"
                    : "text-brand-muted hover:bg-white/[0.06] hover:text-brand-foreground"
                }`}
              >
                <span>{t["nav.allTools"]}</span>
                <IconChevronDown
                  className={`h-3.5 w-3.5 transition-transform ${toolsOpen ? "rotate-180" : ""}`}
                />
              </button>

              <div
                data-testid="desktop-all-tools-menu"
                role="menu"
                data-open={toolsOpen}
                aria-hidden={!toolsOpen}
                inert={!toolsOpen}
                className="alice-menu-surface alice-popover-panel absolute left-0 top-full z-50 mt-2 w-[540px] max-w-[90vw] rounded-2xl border p-4 backdrop-blur-xl"
              >
                  <button
                    type="button"
                    onClick={() => { setToolsOpen(false); setQuickModesOpen(true); }}
                    className="mb-3 flex w-full items-center justify-between gap-3 rounded-xl border border-[var(--alice-primary)]/35 bg-[var(--alice-primary)]/10 px-3 py-2.5 text-left text-xs transition hover:bg-[var(--alice-primary)]/15"
                    data-testid="nav-quick-modes-trigger"
                  >
                    <span className="flex items-center gap-2 font-semibold text-brand-foreground"><IconSparkles className="h-4 w-4 text-[var(--alice-link)]" />{t["quickModes.navLabel"]}</span>
                    <span className="text-[var(--alice-link)]">{t["quickModes.launch"]} →</span>
                  </button>
                  <div className="grid grid-cols-2 gap-4">
                    {TOOL_CATEGORIES.map((category) => (
                      <div key={category} className="space-y-1.5">
                        <p className="px-2 text-[10px] font-semibold uppercase tracking-wider text-brand-muted">
                          {translate(locale, `hub.category.${category}`)}
                        </p>
                        <div className="space-y-1">
                          {grouped[category].map((tool) => {
                            const active = isRouteActive(pathname, tool.href);
                            return (
                              <a
                                key={tool.id}
                                role="menuitem"
                                href={tool.href}
                                aria-current={active ? "page" : undefined}
                                onClick={() => {
                                  recordRecentTool(tool.id);
                                  setToolsOpen(false);
                                }}
                                className={`flex items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-xs transition ${
                                  active
                                    ? "bg-[var(--alice-primary)]/15 text-brand-foreground"
                                    : "text-brand-muted hover:bg-white/[0.06] hover:text-brand-foreground"
                                }`}
                              >
                                <span className="flex min-w-0 items-center gap-2">
                                  <ToolMiniIcon
                                    id={tool.id}
                                    className="h-3.5 w-3.5 shrink-0 text-[var(--alice-link)]"
                                  />
                                  <span className="truncate font-medium">
                                    {translate(locale, tool.i18nTitleKey)}
                                  </span>
                                </span>
                                <span className="shrink-0 rounded-full border border-white/12 bg-white/[0.04] px-1.5 py-0.5 text-[10px] font-semibold text-brand-muted">
                                  {tool.badge}
                                </span>
                              </a>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                  <div className="mt-3 flex items-center justify-between border-t border-white/10 pt-2.5 text-xs">
                    <span className="text-[11px] text-brand-muted">{t["hub.statusFreeReady"]}</span>
                    <a
                      href="/hub"
                      onClick={() => setToolsOpen(false)}
                      className="font-semibold text-[var(--alice-link)] hover:text-[var(--alice-link)]"
                    >
                      {t["nav.hub"]} →
                    </a>
                  </div>
              </div>
            </div>

            <a
              href="/library"
              aria-current={isRouteActive(pathname, "/library") ? "page" : undefined}
              onClick={() => recordRecentTool("library")}
              className={navLinkClass("/library")}
            >
              <span>{t["nav.library"]}</span>
            </a>

            <a
              href="/plans"
              aria-current={isRouteActive(pathname, "/plans") ? "page" : undefined}
              className={navLinkClass("/plans")}
            >
              <span>{t["nav.plans"]}</span>
            </a>


          </div>

          {/* Right Controls (Desktop + Mobile Top Header) */}
          <div className="ml-auto flex min-w-0 shrink-0 items-center gap-1.5 xl:gap-2.5">
            {me?.user ? (
              <div className="hidden min-w-0 items-center gap-2 sm:flex">
                <a
                  href="/wallet"
                  className="inline-flex min-h-[34px] shrink-0 items-center gap-1.5 rounded-full border border-white/12 bg-white/[0.04] px-2.5 py-1 text-xs font-medium text-brand-muted hover:border-[var(--alice-primary)]/40 hover:bg-white/[0.08]"
                >
                  <IconWallet className="h-3.5 w-3.5 text-[var(--alice-link)]" />
                  {me.user.role === "ADMIN" ? (
                    <>
                      <span className="font-semibold text-[var(--alice-link)]">∞</span>
                      <span className="hidden text-[var(--alice-link)] sm:inline">{t["common.unlimited"]}</span>
                    </>
                  ) : (
                    <>
                      <span className="tabular-nums font-semibold text-brand-foreground">{me.user.credits}</span>
                      <span className="hidden text-brand-muted sm:inline">{t["common.credits"]}</span>
                    </>
                  )}
                </a>
              </div>
            ) : (
              <div className="hidden items-center gap-2 lg:flex">
                <a href="/login" className="studio-btn-secondary !px-3 !py-1.5 !text-xs">
                  {t["auth.signin"]}
                </a>
                <a href="/register" className="studio-btn-primary !px-3 !py-1.5 !text-xs">
                  {t["auth.signup"]}
                </a>
              </div>
            )}

            {me?.user ? (
              <>
              <button type="button" onClick={() => setVaultOpen(true)} className="hidden max-w-48 truncate rounded-lg border border-[var(--alice-primary)]/30 px-2 py-1.5 text-[10px] font-semibold text-[var(--alice-link)] sm:block" title="License countdown / API Key Vault">
                {me.user.role === "ADMIN" ? "Admin · Lifetime" : hasActiveLicense ? formatLicenseCountdown(me.user.licenseExpiresAt, me.user.licensePlan, locale === "my" ? "my" : "en", new Date(clockNow)) : me.user.licenseStatus}
              </button>
              <div ref={accountDropdownRef} className="relative shrink-0">
                <button
                  type="button"
                  data-testid="desktop-account-btn"
                  aria-haspopup="menu"
                  aria-expanded={accountOpen}
                  onClick={() => setAccountOpen((open) => !open)}
                  className="inline-flex min-h-[34px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1.5 text-xs font-medium text-brand-muted hover:bg-white/[0.08] hover:text-brand-foreground"
                >
                  <IconUser className="h-3.5 w-3.5 shrink-0" />
                  <span>{t["nav.account"]}</span>
                  <IconChevronDown className={`h-3 w-3 transition-transform ${accountOpen ? "rotate-180" : ""}`} />
                </button>
                <div
                  data-testid="desktop-account-menu"
                  role="menu"
                  data-open={accountOpen}
                  aria-hidden={!accountOpen}
                  inert={!accountOpen}
                  className="alice-menu-surface alice-popover-panel absolute right-0 top-full z-50 mt-2 w-52 max-w-[calc(100vw-1.5rem)] rounded-xl border p-2 shadow-xl"
                >
                    <div className="px-3 py-2 text-[11px] font-semibold text-[var(--alice-link)]" data-testid="license-countdown">
                      {hasActiveLicense
                        ? formatLicenseCountdown(me.user.licenseExpiresAt, me.user.licensePlan, locale === "my" ? "my" : "en", new Date(clockNow))
                        : `${me.user.licenseStatus === "EXPIRED" || licenseExpired ? "License Expired" : "License Pending"} — Contact Admin`}
                    </div>
                    <button role="menuitem" type="button" onClick={() => { setAccountOpen(false); setVaultOpen(true); }} className="block w-full rounded-lg px-3 py-2 text-left text-xs text-brand-muted hover:bg-white/[0.06]">API Key Vault / API Key သိမ်းဆည်းရန်</button>
                    <a role="menuitem" href="/account" onClick={() => setAccountOpen(false)} className="block rounded-lg px-3 py-2 text-xs text-brand-muted hover:bg-white/[0.06] hover:text-brand-foreground">{t["nav.account"]}</a>
                    <a role="menuitem" href="/manual" onClick={() => setAccountOpen(false)} className="block rounded-lg px-3 py-2 text-xs text-brand-muted hover:bg-white/[0.06] hover:text-brand-foreground">{t["nav.manual"]}</a>
                    <a role="menuitem" href="/help" onClick={() => setAccountOpen(false)} className="block rounded-lg px-3 py-2 text-xs text-brand-muted hover:bg-white/[0.06] hover:text-brand-foreground">{t["nav.help"]}</a>
                    <a role="menuitem" href="/settings" onClick={() => setAccountOpen(false)} className="block rounded-lg px-3 py-2 text-xs text-brand-muted hover:bg-white/[0.06] hover:text-brand-foreground">{t["nav.settings"]}</a>
                    {me.user.role === "ADMIN" ? <a role="menuitem" href="/admin" onClick={() => setAccountOpen(false)} className="block rounded-lg px-3 py-2 text-xs text-[var(--alice-link)] hover:bg-white/[0.06]">{t["nav.admin"]}</a> : null}
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => { setAccountOpen(false); void handleLogout(); }}
                      className="mt-1 block w-full rounded-lg border-t border-white/10 px-3 py-2 text-left text-xs text-brand-muted hover:bg-white/[0.06] hover:text-brand-foreground"
                    >
                      {t["auth.signout"]}
                    </button>
                </div>
              </div>
              </>
            ) : null}

            <span
              data-testid="app-status-pill"
              className="alice-status-pill inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full px-2 text-[10px] font-semibold"
              title={t["shell.ready"]}
            >
              <IconCheck className="h-3 w-3" />
              <span className="alice-hide-xs">{t["shell.ready"]}</span>
            </span>
            <ThemeQuickControls className="shrink-0" />

            {/* Locale switcher */}
            <div className="alice-theme-control flex shrink-0 items-center gap-0.5 rounded-xl p-0.5 text-[11px]">
              {LOCALES.map((loc) => (
                <button
                  key={loc}
                  type="button"
                  aria-pressed={locale === loc}
                  onClick={() => void switchLocale(loc)}
                  className="min-h-[30px] rounded-lg px-1.5 py-1 font-medium uppercase transition"
                  style={
                    locale === loc
                      ? {
                          color: "var(--alice-primary)",
                          backgroundColor: "color-mix(in srgb, var(--alice-primary) 13%, var(--alice-surface))",
                        }
                      : { color: "var(--alice-muted)" }
                  }
                >
                  {loc}
                </button>
              ))}
            </div>

            {/* Mobile Account/More Drawer Trigger */}
            <button
              type="button"
              aria-label={t["nav.more"]}
              aria-expanded={mobileMoreOpen}
              onClick={() => {
                setMobileMoreOpen((prev) => !prev);
                setDrawerOpen(false);
              }}
              className="alice-theme-control inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-xl transition lg:hidden"
            >
              {mobileMoreOpen ? <IconClose className="h-4 w-4" /> : <IconMenu className="h-4 w-4" />}
            </button>
          </div>
        </nav>

        {/* Mobile Compact Secondary Menu (Account / Plans / Settings / Auth) */}
        {mobileMoreOpen ? (
          <div
            data-testid="mobile-more-menu"
            className="alice-menu-surface space-y-3 border-t px-4 py-4 lg:hidden"
          >
            <div className="grid grid-cols-2 gap-2">
              <a
                href="/plans"
                onClick={() => setMobileMoreOpen(false)}
                className={`${navLinkClass("/plans")} min-h-[44px]`}
              >
                {t["nav.plans"]}
              </a>
              <a
                href="/help"
                onClick={() => setMobileMoreOpen(false)}
                className={`${navLinkClass("/help")} min-h-[44px]`}
              >
                {t["nav.help"]}
              </a>
              <button
                type="button"
                onClick={() => {
                  setMobileMoreOpen(false);
                  setDrawerOpen(true);
                }}
                className={`${navLinkClass("/tools")} min-h-[44px] justify-start`}
              >
                <IconSparkles className="h-3.5 w-3.5" />
                {t["nav.allTools"]}
              </button>
              <button
                type="button"
                onClick={() => { setMobileMoreOpen(false); setQuickModesOpen(true); }}
                className={`${navLinkClass("/studio")} min-h-[44px] justify-start`}
                data-testid="mobile-quick-modes-trigger"
              >
                <IconSparkles className="h-3.5 w-3.5" />
                {t["quickModes.navLabel"]}
              </button>
              {me?.user ? (
                <>
                  <a
                    href="/manual"
                    onClick={() => setMobileMoreOpen(false)}
                    className={`${navLinkClass("/manual")} min-h-[44px]`}
                  >
                    {t["nav.manual"]}
                  </a>
                  <a
                    href="/wallet"
                    onClick={() => setMobileMoreOpen(false)}
                    className={`${navLinkClass("/wallet")} min-h-[44px]`}
                  >
                    {t["nav.wallet"]}
                  </a>
                  <a
                    href="/settings"
                    onClick={() => setMobileMoreOpen(false)}
                    className={`${navLinkClass("/settings")} min-h-[44px]`}
                  >
                    {t["nav.settings"]}
                  </a>
                  <a
                    href="/account"
                    onClick={() => setMobileMoreOpen(false)}
                    className={`${navLinkClass("/account")} min-h-[44px]`}
                  >
                    {t["nav.account"]}
                  </a>
                  {me.user.role === "ADMIN" ? (
                    <a
                      href="/admin"
                      onClick={() => setMobileMoreOpen(false)}
                      className="inline-flex min-h-[44px] items-center gap-1 rounded-lg bg-[var(--alice-primary)]/15 px-2.5 py-1.5 text-xs font-medium text-[var(--alice-link)]"
                    >
                      <IconShield className="h-3.5 w-3.5" />
                      <span>{t["nav.admin"]}</span>
                    </a>
                  ) : null}
                </>
              ) : null}
            </div>
            <div className="flex items-center gap-2 border-t border-white/10 pt-3">
              {me?.user ? (
                <button
                  type="button"
                  onClick={() => void handleLogout()}
                  className="studio-btn-secondary min-h-[44px] w-full !text-xs"
                >
                  {t["auth.signout"]}
                </button>
              ) : (
                <>
                  <a
                    href="/login"
                    onClick={() => setMobileMoreOpen(false)}
                    className="studio-btn-secondary min-h-[44px] flex-1 !text-xs"
                  >
                    {t["auth.signin"]}
                  </a>
                  <a
                    href="/register"
                    onClick={() => setMobileMoreOpen(false)}
                    className="studio-btn-primary min-h-[44px] flex-1 !text-xs"
                  >
                    {t["auth.signup"]}
                  </a>
                </>
              )}
            </div>
          </div>
        ) : null}
      </header>

      <QuickModesDrawer open={quickModesOpen} onClose={() => setQuickModesOpen(false)} locale={locale} />

      {/* Mobile Slide-Up Quick-Tool Drawer */}
      {drawerOpen ? (
        <div
          data-testid="mobile-tools-drawer"
          className="fixed inset-0 z-50 flex flex-col justify-end bg-black/70 backdrop-blur-sm lg:hidden"
          role="dialog"
          aria-modal="true"
          aria-label={t["nav.allTools"]}
        >
          <button
            type="button"
            aria-label={t["common.close"] ?? "Close"}
            onClick={() => setDrawerOpen(false)}
            className="flex-1 w-full cursor-default"
          />
          <div className="alice-menu-surface max-h-[82vh] overflow-y-auto rounded-t-3xl border-t px-4 pt-4 pb-6 pb-safe">
            <div className="mb-3 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <IconGrid className="h-4 w-4 text-[var(--alice-link)]" />
                <span className="text-sm font-bold text-brand-foreground">{t["nav.allTools"]}</span>
              </div>
              <button
                type="button"
                aria-label="Close"
                onClick={() => setDrawerOpen(false)}
                className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-white/12 bg-white/[0.04] text-brand-muted"
              >
                <IconClose className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-4">
              {TOOL_CATEGORIES.map((category) => (
                <div key={category} className="space-y-1.5">
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-brand-muted">
                    {translate(locale, `hub.category.${category}`)}
                  </p>
                  <div className="grid grid-cols-1 gap-1.5">
                    {grouped[category].map((tool) => {
                      const active = isRouteActive(pathname, tool.href);
                      return (
                        <a
                          key={tool.id}
                          href={tool.href}
                          aria-current={active ? "page" : undefined}
                          onClick={() => {
                            recordRecentTool(tool.id);
                            setDrawerOpen(false);
                          }}
                          className={`flex min-h-[44px] items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs transition ${
                            active
                              ? "border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 text-brand-foreground"
                              : "border-white/10 bg-white/[0.03] text-brand-muted"
                          }`}
                        >
                          <span className="flex min-w-0 items-center gap-2.5">
                            <ToolMiniIcon id={tool.id} className="h-4 w-4 shrink-0 text-[var(--alice-link)]" />
                            <span className="truncate font-semibold">
                              {translate(locale, tool.i18nTitleKey)}
                            </span>
                          </span>
                          <span className="shrink-0 rounded-full border border-white/12 bg-white/[0.04] px-2 py-0.5 text-[10px] font-semibold text-brand-muted">
                            {tool.badge}
                          </span>
                        </a>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>

            <div className="mt-4 border-t border-white/10 pt-3">
              <a
                href="/hub"
                onClick={() => setDrawerOpen(false)}
                className="studio-btn-primary min-h-[44px] w-full !text-xs"
              >
                <IconGrid className="h-4 w-4" />
                <span>{t["nav.hub"]}</span>
              </a>
            </div>
          </div>
        </div>
      ) : null}

      {/* Fixed mobile App Shell navigation (< 768px); desktop navigation stays above. */}
      <nav
        data-testid="mobile-bottom-nav"
        aria-label={t["nav.mobileNavigation"]}
        className="alice-bottom-nav fixed inset-x-0 bottom-0 z-40 border-t px-2 pt-1 backdrop-blur-xl pb-safe lg:hidden"
      >
        <div className="mx-auto grid max-w-md grid-cols-4 gap-1 pb-1">
          <a
            href="/hub"
            aria-current={isRouteActive(pathname, "/hub") ? "page" : undefined}
            className={bottomTabClass()}
          >
            <IconGrid className="h-4 w-4" />
            <span className="truncate">{t["nav.home"]}</span>
          </a>

          <a
            href="/history"
            aria-current={isRouteActive(pathname, "/history") ? "page" : undefined}
            className={bottomTabClass()}
          >
            <IconHistory className="h-4 w-4" />
            <span className="truncate">{t["nav.history"]}</span>
          </a>

          <a
            href="/plans"
            aria-current={isRouteActive(pathname, "/plans") ? "page" : undefined}
            className={bottomTabClass()}
          >
            <IconWallet className="h-4 w-4" />
            <span className="truncate">{t["nav.plans"]}</span>
          </a>

          <a
            href="/profile"
            aria-current={isRouteActive(pathname, "/profile") ? "page" : undefined}
            className={bottomTabClass()}
          >
            <IconUser className="h-4 w-4" />
            <span className="truncate">{t["nav.profile"]}</span>
          </a>
        </div>
      </nav>
      {me?.user && me.user.role !== "ADMIN" && !hasActiveLicense && CREATOR_TOOLS.map((tool) => tool.href).some((route) => pathname === route || pathname.startsWith(`${route}/`)) ? (
        <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/85 p-5 text-center backdrop-blur-sm" role="alert">
          <div className="max-w-lg rounded-2xl border border-white/15 bg-[var(--alice-surface)] p-8 shadow-2xl">
            <IconShield className="mx-auto h-10 w-10 text-[var(--alice-primary)]" />
            <h1 className="mt-4 text-2xl font-bold">{locale === "my"
              ? licenseExpired || me.user.licenseStatus === "EXPIRED" ? "လိုင်စင်သက်တမ်းကုန်ဆုံးပါပြီ" : "လိုင်စင်အတည်ပြုရန် စောင့်ဆိုင်းနေပါသည်"
              : licenseExpired || me.user.licenseStatus === "EXPIRED" ? "License Expired" : "License Pending"}</h1>
            <p className="mt-3 text-sm text-brand-muted">{locale === "my" ? "Studio နှင့် Tool များအသုံးပြုရန် Admin ကို ဆက်သွယ်၍ လိုင်စင်ဖွင့်ပါ။" : "Studio and tools are locked. Contact Admin to activate your license."}</p>
            <a href="mailto:admin@alice-recap.com" className="mt-5 inline-flex rounded-lg bg-[var(--alice-primary)] px-4 py-2 font-semibold text-black">Contact Admin / Admin ကို ဆက်သွယ်ရန်</a>
          </div>
        </div>
      ) : null}
      <ApiKeyVaultModal open={vaultOpen} onClose={() => setVaultOpen(false)} />
    </>
  );
}
