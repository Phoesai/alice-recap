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
};

export function AuthForm({ mode, locale, googleEnabled }: Props) {
  const router = useRouter();
  const t = dictionary(locale);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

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
    router.push("/account");
    router.refresh();
  }

  return (
    <div className="mx-auto max-w-md py-4">
      <div className="studio-card space-y-6 p-7">
        <div className="space-y-2 text-center">
          <span className="mx-auto inline-flex h-11 w-11 items-center justify-center rounded-2xl bg-gradient-to-br from-rose-500 via-rose-600 to-fuchsia-600 text-white shadow-lg shadow-rose-500/25">
            <IconSparkles className="h-5 w-5" />
          </span>
          <h1 className="text-2xl font-bold tracking-tight">
            {mode === "login" ? t["auth.signin"] : t["auth.signup"]}
          </h1>
          <p className="text-xs text-white/55">{t["app.tagline"]}</p>
        </div>

        {errorText ? (
          <div className="flex items-start gap-2 rounded-xl border border-rose-500/35 bg-rose-500/10 px-3.5 py-2.5 text-sm text-rose-200">
            <IconAlert className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
            <span>{errorText}</span>
          </div>
        ) : null}

        <form onSubmit={onSubmit} className="space-y-4">
          {mode === "register" ? (
            <label className="block space-y-1.5 text-xs">
              <span className="font-medium text-white/75">{t["auth.name"]}</span>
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
            <span className="font-medium text-white/75">{t["auth.email"]}</span>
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
            <span className="font-medium text-white/75">{t["auth.password"]}</span>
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

        <div className="border-t border-white/10 pt-4">
          {googleEnabled ? (
            <a
              href="/api/auth/google/start?redirect=/account"
              className="studio-btn-secondary w-full !py-2.5"
            >
              {t["auth.continueGoogle"]}
            </a>
          ) : (
            <p className="text-center text-xs text-white/40">{t["auth.googleNotConfigured"]}</p>
          )}
        </div>

        <p className="text-center text-xs text-white/60">
          {mode === "login" ? (
            <>
              {t["auth.noAccount"]}{" "}
              <a href="/register" className="font-medium text-rose-400 hover:text-rose-300">
                {t["auth.signup"]}
              </a>
            </>
          ) : (
            <>
              {t["auth.haveAccount"]}{" "}
              <a href="/login" className="font-medium text-rose-400 hover:text-rose-300">
                {t["auth.signin"]}
              </a>
            </>
          )}
        </p>
      </div>
    </div>
  );
}
