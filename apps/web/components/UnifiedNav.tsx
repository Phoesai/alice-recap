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
  IconImage,
  IconLayers,
  IconMenu,
  IconMic,
  IconMusic,
  IconScissors,
  IconSearch,
  IconShield,
  IconSparkles,
  IconWallet,
} from "./Icons";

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
  const [me, setMe] = useState<MeResponse | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(initialToolsOpen);
  const [drawerOpen, setDrawerOpen] = useState(initialDrawerOpen);
  const [mobileMoreOpen, setMobileMoreOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement | null>(null);

  const t = dictionary(locale);
  const grouped = useMemo(() => groupToolsByCategory(), []);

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
        setMobileMoreOpen(false);
      }
    };
    const onPointerDown = (event: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setToolsOpen(false);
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
    if (typeof window !== "undefined") {
      window.location.reload();
    }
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
    return `inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition ${
      active
        ? "bg-white/12 text-white shadow-inner shadow-white/5"
        : "text-white/65 hover:bg-white/[0.06] hover:text-white"
    }`;
  };

  const bottomTabClass = (active: boolean) =>
    `flex min-h-[48px] flex-col items-center justify-center gap-0.5 rounded-xl px-1 py-1.5 text-[11px] font-medium transition ${
      active ? "bg-rose-500/18 text-white" : "text-white/65 hover:text-white"
    }`;

  return (
    <>
      <header
        data-testid="unified-nav"
        className="sticky top-0 z-40 border-b border-white/[0.08] bg-[#07080c]/85 backdrop-blur-xl"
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
              className="rounded-md border border-indigo-300/40 bg-indigo-500/30 px-2.5 py-0.5 font-medium text-white hover:bg-indigo-500/50 disabled:opacity-50"
            >
              {restoring ? t["common.loading"] : t["admin.restoreAdmin"]}
            </button>
          </div>
        ) : null}

        {me?.flags?.maintenance ? (
          <div className="flex items-center justify-center gap-2 border-b border-amber-500/25 bg-amber-500/15 px-4 py-2 text-center text-xs text-amber-200">
            <IconAlert className="h-3.5 w-3.5 shrink-0" />
            <span>{me.flags.banner || t.errors.MAINTENANCE}</span>
          </div>
        ) : null}

        <nav className="mx-auto flex max-w-6xl items-center gap-3 px-4 py-2.5 sm:px-6">
          <a href="/" className="group flex shrink-0 items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-gradient-to-br from-rose-500 via-rose-600 to-fuchsia-600 text-white shadow-md shadow-rose-500/25 transition group-hover:scale-105">
              <IconSparkles className="h-4 w-4" />
            </span>
            <span className="text-sm font-bold tracking-tight text-white">{t["app.name"]}</span>
          </a>

          {/* Desktop Primary Links */}
          <div className="ml-3 hidden items-center gap-1 md:flex">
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
                    ? "bg-white/12 text-white"
                    : "text-white/75 hover:bg-white/[0.06] hover:text-white"
                }`}
              >
                <span>{t["nav.allTools"]}</span>
                <IconChevronDown
                  className={`h-3.5 w-3.5 transition-transform ${toolsOpen ? "rotate-180" : ""}`}
                />
              </button>

              {toolsOpen ? (
                <div
                  data-testid="desktop-all-tools-menu"
                  role="menu"
                  className="absolute left-0 top-full z-50 mt-2 w-[540px] max-w-[90vw] rounded-2xl border border-white/12 bg-[#0b0d14]/98 p-4 shadow-2xl shadow-black/80 backdrop-blur-xl"
                >
                  <div className="grid grid-cols-2 gap-4">
                    {TOOL_CATEGORIES.map((category) => (
                      <div key={category} className="space-y-1.5">
                        <p className="px-2 text-[10px] font-semibold uppercase tracking-wider text-white/45">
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
                                    ? "bg-rose-500/20 text-white"
                                    : "text-white/80 hover:bg-white/[0.06] hover:text-white"
                                }`}
                              >
                                <span className="flex min-w-0 items-center gap-2">
                                  <ToolMiniIcon
                                    id={tool.id}
                                    className="h-3.5 w-3.5 shrink-0 text-rose-300"
                                  />
                                  <span className="truncate font-medium">
                                    {translate(locale, tool.i18nTitleKey)}
                                  </span>
                                </span>
                                <span className="shrink-0 rounded-full border border-white/12 bg-white/[0.04] px-1.5 py-0.5 text-[10px] font-semibold text-white/70">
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
                    <span className="text-[11px] text-white/45">{t["hub.statusFreeReady"]}</span>
                    <a
                      href="/hub"
                      onClick={() => setToolsOpen(false)}
                      className="font-semibold text-rose-300 hover:text-rose-200"
                    >
                      {t["nav.hub"]} →
                    </a>
                  </div>
                </div>
              ) : null}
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

            {me?.user ? (
              <>
                <a
                  href="/manual"
                  aria-current={isRouteActive(pathname, "/manual") ? "page" : undefined}
                  className={navLinkClass("/manual")}
                >
                  <span>{t["nav.manual"]}</span>
                </a>
                <a
                  href="/settings"
                  aria-current={isRouteActive(pathname, "/settings") ? "page" : undefined}
                  className={navLinkClass("/settings")}
                >
                  <span>{t["nav.settings"]}</span>
                </a>
                <a
                  href="/account"
                  aria-current={isRouteActive(pathname, "/account") ? "page" : undefined}
                  className={navLinkClass("/account")}
                >
                  <span>{t["nav.account"]}</span>
                </a>
                {me.user.role === "ADMIN" ? (
                  <a
                    href="/admin"
                    aria-current={isRouteActive(pathname, "/admin") ? "page" : undefined}
                    className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium transition ${
                      isRouteActive(pathname, "/admin")
                        ? "bg-rose-500/20 text-rose-200 ring-1 ring-rose-500/40"
                        : "text-rose-300/90 hover:bg-rose-500/10 hover:text-rose-200"
                    }`}
                  >
                    <IconShield className="h-3.5 w-3.5" />
                    <span>{t["nav.admin"]}</span>
                  </a>
                ) : null}
              </>
            ) : null}
          </div>

          {/* Right Controls (Desktop + Mobile Top Header) */}
          <div className="ml-auto flex items-center gap-2">
            {me?.user ? (
              <div className="flex items-center gap-2">
                <a
                  href="/wallet"
                  className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-white/12 bg-white/[0.04] px-2.5 py-1 text-xs font-medium text-white/85 hover:border-rose-500/40 hover:bg-white/[0.08]"
                >
                  <IconWallet className="h-3.5 w-3.5 text-rose-400" />
                  {me.user.role === "ADMIN" ? (
                    <>
                      <span className="font-semibold text-emerald-300">∞</span>
                      <span className="hidden text-emerald-200 sm:inline">{t["common.unlimited"]}</span>
                    </>
                  ) : (
                    <>
                      <span className="tabular-nums font-semibold text-white">{me.user.credits}</span>
                      <span className="hidden text-white/50 sm:inline">{t["common.credits"]}</span>
                    </>
                  )}
                </a>
                <button
                  type="button"
                  onClick={() => void handleLogout()}
                  className="studio-btn-secondary hidden !px-2.5 !py-1 !text-xs md:inline-flex"
                >
                  {t["auth.signout"]}
                </button>
              </div>
            ) : (
              <div className="hidden items-center gap-2 md:flex">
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
                  className={`min-h-[32px] rounded-md px-2 py-1 font-medium uppercase transition ${
                    locale === loc
                      ? "bg-white/15 text-white shadow-sm"
                      : "text-white/45 hover:text-white/85"
                  }`}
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
              className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg border border-white/12 bg-white/[0.04] text-white/80 md:hidden"
            >
              {mobileMoreOpen ? <IconClose className="h-4 w-4" /> : <IconMenu className="h-4 w-4" />}
            </button>
          </div>
        </nav>

        {/* Mobile Compact Secondary Menu (Account / Plans / Settings / Auth) */}
        {mobileMoreOpen ? (
          <div
            data-testid="mobile-more-menu"
            className="space-y-3 border-t border-white/10 bg-[#0b0d14] px-4 py-4 md:hidden"
          >
            <div className="grid grid-cols-2 gap-2">
              <a
                href="/plans"
                onClick={() => setMobileMoreOpen(false)}
                className={`${navLinkClass("/plans")} min-h-[44px]`}
              >
                {t["nav.plans"]}
              </a>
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
                      className="inline-flex min-h-[44px] items-center gap-1 rounded-lg bg-rose-500/15 px-2.5 py-1.5 text-xs font-medium text-rose-200"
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
            className="flex-1 w-full cursor-default"
          />
          <div className="max-h-[82vh] overflow-y-auto rounded-t-3xl border-t border-white/15 bg-[#0b0d14] px-4 pt-4 pb-6 shadow-2xl pb-safe">
            <div className="mb-3 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <IconGrid className="h-4 w-4 text-rose-300" />
                <span className="text-sm font-bold text-white">{t["nav.allTools"]}</span>
              </div>
              <button
                type="button"
                aria-label="Close"
                onClick={() => setDrawerOpen(false)}
                className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-white/12 bg-white/[0.04] text-white/75"
              >
                <IconClose className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-4">
              {TOOL_CATEGORIES.map((category) => (
                <div key={category} className="space-y-1.5">
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-white/45">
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
                              ? "border-rose-400/55 bg-rose-500/20 text-white"
                              : "border-white/10 bg-white/[0.03] text-white/85"
                          }`}
                        >
                          <span className="flex min-w-0 items-center gap-2.5">
                            <ToolMiniIcon id={tool.id} className="h-4 w-4 shrink-0 text-rose-300" />
                            <span className="truncate font-semibold">
                              {translate(locale, tool.i18nTitleKey)}
                            </span>
                          </span>
                          <span className="shrink-0 rounded-full border border-white/12 bg-white/[0.04] px-2 py-0.5 text-[10px] font-semibold text-white/75">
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

      {/* Mobile Thumb-Friendly Bottom Navigation Bar */}
      <nav
        data-testid="mobile-bottom-nav"
        aria-label="Mobile Navigation"
        className="fixed inset-x-0 bottom-0 z-40 border-t border-white/[0.1] bg-[#07080c]/95 px-2 pt-1 backdrop-blur-xl pb-safe md:hidden"
      >
        <div className="mx-auto grid max-w-md grid-cols-4 gap-1 pb-1">
          <a
            href="/hub"
            aria-current={isRouteActive(pathname, "/hub") ? "page" : undefined}
            className={bottomTabClass(isRouteActive(pathname, "/hub"))}
          >
            <IconGrid className="h-4 w-4" />
            <span className="truncate">{t["nav.hub"]}</span>
          </a>

          <a
            href="/studio"
            aria-current={isRouteActive(pathname, "/studio") ? "page" : undefined}
            onClick={() => recordRecentTool("studio")}
            className={bottomTabClass(isRouteActive(pathname, "/studio"))}
          >
            <IconFilm className="h-4 w-4" />
            <span className="truncate">{t["nav.studio"]}</span>
          </a>

          <button
            type="button"
            data-testid="mobile-tools-drawer-btn"
            aria-expanded={drawerOpen}
            onClick={() => {
              setDrawerOpen((prev) => !prev);
              setMobileMoreOpen(false);
            }}
            className={bottomTabClass(drawerOpen)}
          >
            <IconSparkles className="h-4 w-4" />
            <span className="truncate">{t["nav.tools"]}</span>
          </button>

          <a
            href="/library"
            aria-current={isRouteActive(pathname, "/library") ? "page" : undefined}
            onClick={() => recordRecentTool("library")}
            className={bottomTabClass(isRouteActive(pathname, "/library"))}
          >
            <IconLayers className="h-4 w-4" />
            <span className="truncate">{t["nav.library"]}</span>
          </a>
        </div>
      </nav>
    </>
  );
}
