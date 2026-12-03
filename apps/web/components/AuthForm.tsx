"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { type Locale } from "@alice/core/i18n";
import { apiFetch } from "@/lib/client-api";
import { dictionary, translate } from "@/lib/i18n";
import { IconAlert, IconSparkles } from "./Icons";

type Props = {
  mode: "login" | "register";
  locale: Locale;
  googleEnabled: boolean;
  initialError?: string | null;
};

function GoogleMark() {
  return (
    <svg viewBox="0 0 24 24" className="h-4 w-4 shrink-0" aria-hidden="true">
      <path
        fill="#EA4335"
        d="M12 10.2v3.9h5.5c-.24 1.25-.96 2.3-2.05 3.01l3.31 2.57c1.93-1.78 3.04-4.4 3.04-7.52 0-.72-.06-1.42-.19-2.1H12z"
      />
      <path
        fill="#34A853"
        d="M12 22c2.75 0 5.06-.91 6.75-2.46l-3.31-2.57c-.91.61-2.08.98-3.44.98-2.64 0-4.88-1.78-5.68-4.18H2.9v2.64A10.01 10.01 0 0 0 12 22z"
      />
      <path
        fill="#4A90E2"
        d="M6.32 13.77a5.98 5.98 0 0 1 0-3.54V7.59H2.9a10.01 10.01 0 0 0 0 8.82l3.42-2.64z"
      />
      <path
        fill="#FBBC05"
        d="M12 6.05c1.5 0 2.84.52 3.9 1.53l2.92-2.92C17.05 3.01 14.74 2 12 2A10.01 10.01 0 0 0 2.9 7.59l3.42 2.64C7.12 7.83 9.36 6.05 12 6.05z"
      />
    </svg>
  );
}

export function AuthForm({ mode, locale, googleEnabled, initialError }: Props) {
  const router = useRouter();
  const t = dictionary(locale);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(() => {
    if (initialError === "google_cancelled") {
      return locale === "my"
        ? "Google ဝင်ရောက်မှုကို ပယ်ဖျက်လိုက်ပါသည်။ ထပ်မံကြိုးစားနိုင်သလို Email ဖြင့်လည်း ဝင်နိုင်ပါသည်။"
        : "Google sign-in was cancelled. You can retry or sign in with email below.";
    }
    if (initialError === "google_not_configured") {
      return t["auth.googleNotConfigured"];
    }
    return null;
  });

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setErrorText(null);
    setSubmitting(true);

    const endpoint = mode === "login" ? "/api/auth/login" : "/api/auth/register";
    const payload =
      mode === "login"
        ? { email, password }
        : { email, password, name: name.trim() || undefined, locale };

    const res = await apiFetch<{ user: unknown }>(endpoint, {
      method: "POST",
      body: JSON.stringify(payload),
    });

    setSubmitting(false);
    if (!res.ok) {
      const vars: Record<string, string | number> = {};
      if (res.error.details) {
        for (const [k, v] of Object.entries(res.error.details)) {
          if (typeof v === "string" || typeof v === "number") vars[k] = v;
        }
      }
      const msg = translate(locale, `errors.${res.error.code}`, vars);
      setErrorText(msg.startsWith("errors.") ? res.error.error : msg);
      return;
    }

    window.dispatchEvent(new Event("alice-auth-change"));
    router.push("/studio");
    router.refresh();
  }

  return (
    <div className="mx-auto max-w-md py-4">
      <div className="studio-card space-y-5 p-7">
        <div className="space-y-2 text-center">
          <span className="mx-auto inline-flex h-11 w-11 items-center justify-center rounded-2xl bg-gradient-to-br from-rose-500 via-rose-600 to-fuchsia-600 text-brand-foreground shadow-lg shadow-rose-500/25">
            <IconSparkles className="h-5 w-5" />
          </span>
          <h1 className="text-2xl font-bold tracking-tight">
            {mode === "login" ? t["auth.signin"] : t["auth.signup"]}
          </h1>
          <p className="text-xs text-brand-muted">{t["app.tagline"]}</p>
        </div>

        {errorText ? (
          <div className="flex items-start gap-2 rounded-xl border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-3.5 py-2.5 text-sm text-[var(--alice-link)]">
            <IconAlert className="mt-0.5 h-4 w-4 shrink-0 text-[var(--alice-link)]" />
            <span>{errorText}</span>
          </div>
        ) : null}

        {/* 1-Click Google Sign-Up / Sign-In at the top */}
        <div className="space-y-2">
          {googleEnabled ? (
            <a
              href="/api/auth/google/start?redirect=/studio"
              data-testid="google-signin-btn"
              className="flex w-full items-center justify-center gap-2.5 rounded-xl bg-white px-4 py-2.5 text-sm font-semibold text-slate-900 shadow-lg shadow-black/25 transition hover:bg-white/90 active:scale-[0.99]"
            >
              <GoogleMark />
              <span>{mode === "register" ? t["auth.signupGoogle"] : t["auth.continueGoogle"]}</span>
            </a>
          ) : (
            <p
              data-testid="google-signin-muted-note"
              className="rounded-xl border border-white/[0.08] bg-white/[0.02] px-3 py-2 text-center text-[11px] text-brand-muted"
            >
              {t["auth.googleNotConfigured"]}
            </p>
          )}
        </div>

        <div className="relative flex items-center py-1">
          <div className="grow border-t border-white/10" />
          <span className="mx-3 shrink-0 text-[11px] text-brand-muted">{t["auth.orEmail"]}</span>
          <div className="grow border-t border-white/10" />
        </div>

        <form onSubmit={onSubmit} className="space-y-4">
          {mode === "register" ? (
            <label className="block space-y-1.5 text-xs">
              <span className="font-medium text-brand-muted">{t["auth.name"]}</span>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t["auth.namePlaceholder"]}
                className="studio-input"
              />
            </label>
          ) : null}

          <label className="block space-y-1.5 text-xs">
            <span className="font-medium text-brand-muted">{t["auth.email"]}</span>
            <input
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="studio-input"
            />
          </label>

          <label className="block space-y-1.5 text-xs">
            <span className="font-medium text-brand-muted">{t["auth.password"]}</span>
            <input
              type="password"
              required
              minLength={mode === "register" ? 8 : 1}
              autoComplete={mode === "login" ? "current-password" : "new-password"}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={mode === "register" ? t["auth.passwordMin"] : undefined}
              className="studio-input"
            />
          </label>

          <button type="submit" disabled={submitting} className="studio-btn-primary w-full !py-2.5">
            {submitting
              ? t["common.loading"]
              : mode === "login"
                ? t["auth.signin"]
                : t["auth.signup"]}
          </button>
        </form>

        <p className="text-center text-xs text-brand-muted">
          {mode === "login" ? (
            <>
              {t["auth.noAccount"]}{" "}
              <a href="/register" className="font-medium text-[var(--alice-link)] hover:text-[var(--alice-link)]">
                {t["auth.signup"]}
              </a>
            </>
          ) : (
            <>
              {t["auth.haveAccount"]}{" "}
              <a href="/login" className="font-medium text-[var(--alice-link)] hover:text-[var(--alice-link)]">
                {t["auth.signin"]}
              </a>
            </>
          )}
        </p>
      </div>
    </div>
  );
}
