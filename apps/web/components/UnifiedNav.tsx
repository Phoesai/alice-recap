"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { LOCALES, LOCALE_COOKIE, type Locale } from "@alice/core/i18n";
import { apiFetch } from "@/lib/client-api";
import { dictionary, translate } from "@/lib/i18n";
import {
  groupToolsByCategory,
  isRouteActive,
  recordRecentTool,
  TOOL_CATEGORIES,
  type CreatorTool,
} from "@/lib/tool-registry";
import {
  IconAlert,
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
import { useThemePreferences } from "./ThemeProvider";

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
    case "story":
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
  initialAccountOpen = false,
}: {
  initialLocale: Locale;
  currentPathname?: string;
  initialToolsOpen?: boolean;
  initialDrawerOpen?: boolean;
  initialAccountOpen?: boolean;
}) {
  const [pathname, setPathname] = useState<string>(currentPathname || "/");
  const [locale, setLocale] = useState<Locale>(initialLocale);
  const { preferences, updatePreferences } = useThemePreferences();
  const [me, setMe] = useState<MeResponse | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(initialToolsOpen);
  const [accountOpen, setAccountOpen] = useState(initialAccountOpen);
  const [drawerOpen, setDrawerOpen] = useState(initialDrawerOpen);
  const [mobileMoreOpen, setMobileMoreOpen] = useState(false);
  const toolsDropdownRef = useRef<HTMLDivElement | null>(null);
  const accountDropdownRef = useRef<HTMLDivElement | null>(null);

  const t = dictionary(locale);
  const grouped = useMemo(() => groupToolsByCategory(), []);

  useEffect(() => {
    setLocale(preferences.language);
  }, [preferences.language]);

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
        setAccountOpen(false);
        setDrawerOpen(false);
        setMobileMoreOpen(false);
      }
    };
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (toolsDropdownRef.current && !toolsDropdownRef.current.contains(target)) {
        setToolsOpen(false);
      }
      if (accountDropdownRef.current && !accountDropdownRef.current.contains(target)) {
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

  async function switchLocale(next: Locale) {
    document.cookie = `${LOCALE_COOKIE}=${next}; path=/; max-age=${60 * 60 * 24 * 365}; SameSite=Lax`;
    setLocale(next);
    await updatePreferences({ language: next });
    if (typeof window !== "undefined") {
      window.location.reload();
    }
  }

  async function handleLogout() {
    await apiFetch<{ ok: boolean }>("/api/auth/logout", { method: "POST" });
    window.dispatchEvent(new Event("alice-auth-change"));
    setAccountOpen(false);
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

  const accountMenuItemClass = (href: string) => {
    const active = isRouteActive(pathname, href);
    return `flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-xs font-medium transition ${
      active
        ? "alice-nav-active"
        : "text-brand-foreground hover:bg-[var(--alice-surface-raised)]"
    }`;
  };

  const isAccountSectionActive =
    isRouteActive(pathname, "/account") ||
    isRouteActive(pathname, "/manual") ||
    isRouteActive(pathname, "/settings") ||
    isRouteActive(pathname, "/help") ||
    isRouteActive(pathname, "/admin");

  const bottomTabClass = () =>
    "alice-bottom-tab flex min-h-[50px] flex-col items-center justify-center gap-0.5 rounded-xl px-1 py-1.5 text-[11px] font-semibold transition";

  return (
    <>
      <header
        data-testid="unified-nav"
        className="alice-app-header sticky top-0 z-40 border-b"
      >
        {me?.adminTesting ? (
          <div className="flex flex-wrap items-center justify-center gap-3 border-b border-brand-border bg-brand-surface px-4 py-1.5 text-xs text-brand-foreground">
            <span className="inline-flex items-center gap-1.5">
              <IconShield className="h-3.5 w-3.5 text-[var(--alice-link)]" />
              {t["admin.testingAsUserBanner"]}
            </span>
            <button
              type="button"
              disabled={restoring}
              onClick={() => void handleRestoreAdmin()}
              className="studio-btn-secondary !px-2.5 !py-0.5 !text-xs disabled:opacity-50"
            >
              {restoring ? t["common.loading"] : t["admin.restoreAdmin"]}
            </button>
          </div>
        ) : null}

        {me?.flags?.maintenance ? (
          <div className="flex items-center justify-center gap-2 border-b border-[var(--alice-accent)]/55 bg-[var(--alice-accent)]/20 px-4 py-2 text-center text-xs text-brand-foreground">
            <IconAlert className="h-3.5 w-3.5 shrink-0 text-[var(--alice-link)]" />
            <span>{me.flags.banner || t.errors.MAINTENANCE}</span>
          </div>
        ) : null}

        <nav className="mx-auto flex w-full max-w-6xl items-center justify-between gap-2 px-4 py-2.5 sm:px-6">
          {/* Left: Brand Logo + Max 5 Primary Links */}
          <div className="flex min-w-0 items-center gap-2 lg:gap-4">
            <a href="/hub" className="group flex shrink-0 items-center gap-2">
              <span
                className="alice-brand-mark flex h-8 w-8 shrink-0 items-center justify-center rounded-xl shadow-md transition group-hover:scale-105"
                style={{
                  background: "linear-gradient(135deg, var(--alice-primary), var(--alice-accent))",
                }}
              >
                <IconSparkles className="h-4 w-4" />
              </span>
              <span className="hidden whitespace-nowrap text-sm font-bold tracking-tight text-brand-foreground sm:inline">
                {t["app.name"]}
              </span>
            </a>

            {/* Strictly 5 primary desktop destinations: Hub, Studio, Library, All Tools, Plans */}
            <div className="hidden min-w-0 items-center gap-1 md:flex">
              <a
                href="/hub"
                aria-current={isRouteActive(pathname, "/hub") ? "page" : undefined}
                className={navLinkClass("/hub")}
              >
                <IconGrid className="h-3.5 w-3.5 shrink-0" />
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

              <a
                href="/library"
                aria-current={isRouteActive(pathname, "/library") ? "page" : undefined}
                onClick={() => recordRecentTool("library")}
                className={navLinkClass("/library")}
              >
                <span>{t["nav.library"]}</span>
              </a>

              {/* Categorized All Tools Dropdown */}
              <div ref={toolsDropdownRef} className="relative shrink-0">
                <button
                  type="button"
                  data-testid="desktop-all-tools-btn"
                  aria-haspopup="menu"
                  aria-expanded={toolsOpen}
                  onClick={() => {
                    setToolsOpen((prev) => !prev);
                    setAccountOpen(false);
                  }}
                  className={`alice-nav-link inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-xs font-medium transition ${
                    toolsOpen ? "bg-[var(--alice-surface-raised)] text-brand-foreground" : ""
                  }`}
                >
                  <span>{t["nav.allTools"]}</span>
                  <IconChevronDown
                    className={`h-3.5 w-3.5 shrink-0 transition-transform ${
                      toolsOpen ? "rotate-180" : ""
                    }`}
                  />
                </button>

                {toolsOpen ? (
                  <div
                    data-testid="desktop-all-tools-menu"
                    role="menu"
                    className="alice-menu-surface absolute left-0 top-full z-50 mt-2 w-[540px] max-w-[90vw] rounded-2xl border p-4"
                  >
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
                                      ? "alice-nav-active"
                                      : "text-brand-muted hover:bg-[var(--alice-surface-raised)] hover:text-brand-foreground"
                                  }`}
                                >
                                  <span className="flex min-w-0 items-center gap-2">
                                    <ToolMiniIcon
                                      id={tool.id}
                                      className={`h-3.5 w-3.5 shrink-0 ${
                                        active
                                          ? "text-[var(--alice-primary-contrast)]"
                                          : "text-[var(--alice-link)]"
                                      }`}
                                    />
                                    <span className="min-w-0">
                                      <span className="block truncate font-medium">
                                        {translate(locale, tool.i18nTitleKey)}
                                      </span>
                                      <span className="mt-0.5 block line-clamp-1 text-[10px] leading-snug text-brand-muted">
                                        {translate(locale, tool.i18nDescKey)}
                                      </span>
                                    </span>
                                  </span>
                                  <span className="mt-0.5 shrink-0 rounded-full border border-brand-border bg-brand-card px-1.5 py-0.5 text-[10px] font-semibold text-brand-muted">
                                    {tool.badge}
                                  </span>
                                </a>
                              );
                            })}
                          </div>
                        </div>
                      ))}
                    </div>
                    <div className="mt-3 flex items-center justify-between border-t border-brand-border pt-2.5 text-xs">
                      <span className="text-[11px] text-brand-muted">{t["hub.statusFreeReady"]}</span>
                      <a
                        href="/hub"
                        onClick={() => setToolsOpen(false)}
                        className="font-semibold text-[var(--alice-link)] hover:underline"
                      >
                        {t["nav.hub"]} →
                      </a>
                    </div>
                  </div>
                ) : null}
              </div>

              <a
                href="/plans"
                aria-current={isRouteActive(pathname, "/plans") ? "page" : undefined}
                className={navLinkClass("/plans")}
              >
                <span>{t["nav.plans"]}</span>
              </a>
            </div>
          </div>

          {/* Right Utility Cluster: Credits, Theme, MY/EN, Account */}
          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
            {me?.user ? (
              <a
                href="/wallet"
                className="alice-theme-control hidden min-h-[34px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-medium transition hover:border-[var(--alice-primary)] sm:inline-flex"
              >
                <IconWallet className="h-3.5 w-3.5 shrink-0 text-[var(--alice-link)]" />
                {me.user.role === "ADMIN" ? (
                  <>
                    <span className="font-semibold text-[var(--alice-link)]">∞</span>
                    <span className="hidden text-[var(--alice-link)] lg:inline">
                      {t["common.unlimited"]}
                    </span>
                  </>
                ) : (
                  <>
                    <span className="tabular-nums font-semibold text-brand-foreground">
                      {me.user.credits}
                    </span>
                    <span className="hidden text-brand-muted lg:inline">{t["common.credits"]}</span>
                  </>
                )}
              </a>
            ) : null}

            <ThemeQuickControls className="shrink-0" />

            {/* Locale switcher (MY/EN) */}
            <div className="alice-theme-control flex shrink-0 items-center gap-0.5 rounded-xl p-0.5 text-[11px]">
              {LOCALES.map((loc) => (
                <button
                  key={loc}
                  type="button"
                  aria-pressed={locale === loc}
                  onClick={() => void switchLocale(loc)}
                  className={`min-h-[28px] shrink-0 rounded-lg px-1.5 py-0.5 font-semibold uppercase transition ${
                    locale === loc
                      ? "bg-brand-primary text-[var(--alice-primary-contrast)]"
                      : "text-brand-muted hover:text-brand-foreground"
                  }`}
                >
                  {loc}
                </button>
              ))}
            </div>

            {/* Desktop Account Dropdown (Manual mode, Settings, Help, Admin, Sign out / Auth) */}
            <div ref={accountDropdownRef} className="relative hidden shrink-0 md:block">
              <button
                type="button"
                data-testid="desktop-account-btn"
                aria-haspopup="menu"
                aria-expanded={accountOpen}
                onClick={() => {
                  setAccountOpen((prev) => !prev);
                  setToolsOpen(false);
                }}
                className={`alice-theme-control inline-flex min-h-[34px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl px-2.5 py-1 text-xs font-semibold transition hover:border-[var(--alice-primary)] ${
                  accountOpen || isAccountSectionActive ? "border-[var(--alice-primary)]" : ""
                }`}
              >
                <IconUser className="h-3.5 w-3.5 shrink-0 text-[var(--alice-link)]" />
                <span>{t["nav.account"]}</span>
                <IconChevronDown
                  className={`h-3.5 w-3.5 shrink-0 transition-transform ${
                    accountOpen ? "rotate-180" : ""
                  }`}
                />
              </button>

              {accountOpen ? (
                <div
                  data-testid="desktop-account-menu"
                  role="menu"
                  className="alice-menu-surface absolute right-0 top-full z-50 mt-2 w-60 max-w-[90vw] rounded-2xl border p-2"
                >
                  {me?.user ? (
                    <>
                      <div className="mb-1.5 border-b border-brand-border px-3 py-2">
                        <p className="truncate text-xs font-semibold text-brand-foreground">
                          {me.user.name || me.user.email}
                        </p>
                        <p className="truncate text-[11px] text-brand-muted">{me.user.email}</p>
                      </div>

                      <div className="space-y-0.5">
                        <a
                          role="menuitem"
                          href="/account"
                          aria-current={isRouteActive(pathname, "/account") ? "page" : undefined}
                          onClick={() => setAccountOpen(false)}
                          className={accountMenuItemClass("/account")}
                        >
                          <span>{t["nav.account"]}</span>
                        </a>

                        <a
                          role="menuitem"
                          href="/manual"
                          aria-current={isRouteActive(pathname, "/manual") ? "page" : undefined}
                          onClick={() => setAccountOpen(false)}
                          className={accountMenuItemClass("/manual")}
                        >
                          <span>{t["nav.manual"]}</span>
                        </a>

                        <a
                          role="menuitem"
                          href="/settings"
                          aria-current={isRouteActive(pathname, "/settings") ? "page" : undefined}
                          onClick={() => setAccountOpen(false)}
                          className={accountMenuItemClass("/settings")}
                        >
                          <span>{t["nav.settings"]}</span>
                        </a>

                        <a
                          role="menuitem"
                          href="/help"
                          aria-current={isRouteActive(pathname, "/help") ? "page" : undefined}
                          onClick={() => setAccountOpen(false)}
                          className={accountMenuItemClass("/help")}
                        >
                          <span>{t["nav.help"]}</span>
                        </a>

                        {me.user.role === "ADMIN" ? (
                          <a
                            role="menuitem"
                            href="/admin"
                            aria-current={isRouteActive(pathname, "/admin") ? "page" : undefined}
                            onClick={() => setAccountOpen(false)}
                            className={`flex w-full items-center gap-2 rounded-xl px-3 py-2 text-xs font-semibold transition ${
                              isRouteActive(pathname, "/admin")
                                ? "alice-nav-active"
                                : "text-[var(--alice-link)] hover:bg-[var(--alice-surface-raised)]"
                            }`}
                          >
                            <IconShield className="h-3.5 w-3.5 shrink-0" />
                            <span>{t["nav.admin"]}</span>
                          </a>
                        ) : null}
                      </div>

                      <div className="mt-1.5 border-t border-brand-border pt-1.5">
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => void handleLogout()}
                          className="flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-xs font-semibold text-[var(--alice-link)] transition hover:bg-[var(--alice-surface-raised)]"
                        >
                          <span>{t["auth.signout"]}</span>
                        </button>
                      </div>
                    </>
                  ) : (
                    <div className="space-y-1">
                      <a
                        role="menuitem"
                        href="/help"
                        aria-current={isRouteActive(pathname, "/help") ? "page" : undefined}
                        onClick={() => setAccountOpen(false)}
                        className={accountMenuItemClass("/help")}
                      >
                        <span>{t["nav.help"]}</span>
                      </a>
                      <div className="mt-1.5 flex flex-col gap-1.5 border-t border-brand-border pt-2">
                        <a
                          role="menuitem"
                          href="/login"
                          onClick={() => setAccountOpen(false)}
                          className="studio-btn-secondary w-full !py-1.5 !text-xs"
                        >
                          {t["auth.signin"]}
                        </a>
                        <a
                          role="menuitem"
                          href="/register"
                          onClick={() => setAccountOpen(false)}
                          className="studio-btn-primary w-full !py-1.5 !text-xs"
                        >
                          {t["auth.signup"]}
                        </a>
                      </div>
                    </div>
                  )}
                </div>
              ) : null}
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
              className="alice-theme-control inline-flex min-h-[38px] min-w-[38px] shrink-0 items-center justify-center rounded-xl transition md:hidden"
            >
              {mobileMoreOpen ? <IconClose className="h-4 w-4" /> : <IconMenu className="h-4 w-4" />}
            </button>
          </div>
        </nav>

        {/* Mobile Compact Secondary Menu (Account / Plans / Settings / Help / Auth) */}
        {mobileMoreOpen ? (
          <div
            data-testid="mobile-more-menu"
            className="alice-menu-surface space-y-3 border-t px-4 py-4 md:hidden"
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
                      className="inline-flex min-h-[44px] items-center gap-1 rounded-lg border border-brand-border bg-brand-surface px-2.5 py-1.5 text-xs font-semibold text-[var(--alice-link)]"
                    >
                      <IconShield className="h-3.5 w-3.5" />
                      <span>{t["nav.admin"]}</span>
                    </a>
                  ) : null}
                </>
              ) : null}
            </div>
            <div className="flex items-center gap-2 border-t border-brand-border pt-3">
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

      {/* Mobile Slide-Up Quick-Tool Drawer */}
      {drawerOpen ? (
        <div
          data-testid="mobile-tools-drawer"
          className="fixed inset-0 z-50 flex flex-col justify-end bg-black/70 backdrop-blur-sm md:hidden"
          role="dialog"
          aria-modal="true"
          aria-label={t["nav.allTools"]}
        >
          <button
            type="button"
            aria-label={t["common.close"] ?? "Close"}
            onClick={() => setDrawerOpen(false)}
            className="w-full flex-1 cursor-default"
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
                className="alice-theme-control inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-brand-muted"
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
                              ? "alice-nav-active"
                              : "border-brand-border bg-brand-surface text-brand-muted"
                          }`}
                        >
                          <span className="flex min-w-0 items-center gap-2.5">
                            <ToolMiniIcon
                              id={tool.id}
                              className={`h-4 w-4 shrink-0 ${
                                active
                                  ? "text-[var(--alice-primary-contrast)]"
                                  : "text-[var(--alice-link)]"
                              }`}
                            />
                            <span className="min-w-0">
                              <span className="block truncate font-semibold">
                                {translate(locale, tool.i18nTitleKey)}
                              </span>
                              <span className="mt-0.5 block line-clamp-2 text-[10px] leading-snug text-brand-muted">
                                {translate(locale, tool.i18nDescKey)}
                              </span>
                            </span>
                          </span>
                          <span className="mt-0.5 shrink-0 rounded-full border border-brand-border bg-brand-card px-2 py-0.5 text-[10px] font-semibold text-brand-muted">
                            {tool.badge}
                          </span>
                        </a>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>

            <div className="mt-4 border-t border-brand-border pt-3">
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
        className="alice-bottom-nav fixed inset-x-0 bottom-0 z-40 border-t px-2 pt-1 pb-safe md:hidden"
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
    </>
  );
}