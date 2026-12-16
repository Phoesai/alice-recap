"use client";

import { useEffect, useState } from "react";

const DISMISS_KEY = "alice.pwa.install-dismissed.v1";
type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
};

export function InstallAppBanner() {
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [iosTip, setIosTip] = useState(false);
  const [dismissed, setDismissed] = useState(true);

  useEffect(() => {
    try {
      if (window.localStorage.getItem(DISMISS_KEY) === "1") return;
    } catch {
      // Private browsing may block persistence; still allow a session-only prompt.
    }
    const isStandalone = window.matchMedia?.("(display-mode: standalone)").matches ||
      (navigator as Navigator & { standalone?: boolean }).standalone === true;
    if (isStandalone) return;
    setDismissed(false);

    const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent) && !("MSStream" in window);
    const isSafari = /safari/i.test(navigator.userAgent) && !/crios|fxios|edgios|chrome/i.test(navigator.userAgent);
    if (isIos && isSafari) setIosTip(true);

    const onBeforeInstall = (event: Event) => {
      event.preventDefault();
      setInstallPrompt(event as BeforeInstallPromptEvent);
    };
    const onInstalled = () => {
      setInstallPrompt(null);
      setIosTip(false);
      setDismissed(true);
    };
    window.addEventListener("beforeinstallprompt", onBeforeInstall);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", onBeforeInstall);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  function dismiss() {
    setDismissed(true);
    try { window.localStorage.setItem(DISMISS_KEY, "1"); } catch { /* session dismissal still applies */ }
  }

  async function install() {
    if (!installPrompt) return;
    await installPrompt.prompt().catch(() => {});
    const choice = await installPrompt.userChoice.catch(() => null);
    setInstallPrompt(null);
    if (choice?.outcome === "accepted") dismiss();
  }

  if (dismissed || (!installPrompt && !iosTip)) return null;
  return (
    <aside className="fixed inset-x-3 bottom-[5.5rem] z-[70] mx-auto flex max-w-lg flex-col gap-3 rounded-2xl border border-white/15 bg-[var(--alice-surface)] p-4 text-brand-foreground shadow-2xl sm:bottom-4 sm:flex-row sm:items-center sm:justify-between" aria-label="Install ALICE Recap">
      <div className="min-w-0">
        <p className="text-sm font-semibold">Install ALICE Recap</p>
        <p className="mt-1 text-xs leading-relaxed text-brand-muted">{iosTip ? "In Safari, tap Share → Add to Home Screen to install the app." : "Add ALICE Recap to your home screen for quick access."}</p>
      </div>
      <div className="flex shrink-0 gap-2">
        {installPrompt ? <button type="button" onClick={() => void install()} className="min-h-11 rounded-lg bg-[var(--alice-primary)] px-3 text-xs font-bold text-[var(--alice-primary-contrast)]">Install App</button> : null}
        <button type="button" onClick={dismiss} className="min-h-11 rounded-lg border border-white/15 px-3 text-xs font-semibold">Not now</button>
      </div>
    </aside>
  );
}
