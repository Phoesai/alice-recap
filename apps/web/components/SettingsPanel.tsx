"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { type Locale } from "@alice/core/i18n";
import { apiFetch } from "@/lib/client-api";
import { dictionary, translate } from "@/lib/i18n";
import { IconCheck, IconKey } from "./Icons";
import { ApiKeyVaultModal } from "./byok/ApiKeyVaultModal";

type StreamResolverUiState = {
  resolverUrl: string | null;
  relaySecretSet: boolean;
  relaySecretLast4: string | null;
  youtubeCookiesSet: boolean;
  youtubeCookiesLength: number;
  updatedAt: string | null;
  source: {
    resolverUrl: "user" | "env" | "none";
    relaySecret: "user" | "env" | "none";
    youtubeCookies: "user" | "env" | "none";
  };
};

export function SettingsPanel({ locale }: { locale: Locale }) {
  const t = dictionary(locale);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [infoText, setInfoText] = useState<string | null>(null);

  const [tgState, setTgState] = useState<{
    chatId: string;
    username?: string;
    firstName?: string;
    mode: "AI" | "PRO" | "SUBTITLE" | "MANUAL" | "DUBBING";
    lang: "my" | "en";
  } | null>(null);
  const [tgBotUsername, setTgBotUsername] = useState<string | null>(null);
  const [tgConfigured, setTgConfigured] = useState(false);
  const [tgPair, setTgPair] = useState<{
    command: string;
    deepLink: string | null;
  } | null>(null);
  const [tgBusy, setTgBusy] = useState(false);


  const [streamResolverState, setStreamResolverState] = useState<StreamResolverUiState | null>(null);
  const [streamResolverUrlInput, setStreamResolverUrlInput] = useState("");
  const [relaySecretInput, setRelaySecretInput] = useState("");
  const [youtubeCookiesInput, setYoutubeCookiesInput] = useState("");
  const [relayBusy, setRelayBusy] = useState(false);
  const [vaultOpen, setVaultOpen] = useState(false);

  const errMsg = useCallback(
    (code: string, fallback: string) => {
      const m = translate(locale, `errors.${code}`);
      return m.startsWith("errors.") ? fallback : m;
    },
    [locale],
  );

  const load = useCallback(async () => {
    const [tgRes, srRes] = await Promise.all([
      apiFetch<{
        telegram: {
          chatId: string;
          username?: string;
          firstName?: string;
          mode: "AI" | "PRO" | "SUBTITLE" | "MANUAL" | "DUBBING";
          lang: "my" | "en";
        } | null;
        botUsername: string | null;
        configured: boolean;
      }>("/api/telegram/link"),
      apiFetch<{ streamResolver: StreamResolverUiState }>("/api/settings/stream-resolver"),
    ]);
    if (tgRes.ok) {
      setTgState(tgRes.data.telegram);
      setTgBotUsername(tgRes.data.botUsername);
      setTgConfigured(tgRes.data.configured);
    }
    if (srRes.ok) {
      setStreamResolverState(srRes.data.streamResolver);
      setStreamResolverUrlInput(
        srRes.data.streamResolver.source.resolverUrl === "user"
          ? srRes.data.streamResolver.resolverUrl ?? ""
          : "",
      );
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleGenerateTgToken() {
    setErrorText(null);
    setInfoText(null);
    setTgBusy(true);
    const res = await apiFetch<{ token: string; command: string; deepLink: string | null }>(
      "/api/telegram/link",
      {
        method: "POST",
        body: JSON.stringify({ action: "token" }),
      },
    );
    setTgBusy(false);
    if (!res.ok) {
      setErrorText(errMsg(res.error.code, res.error.error));
      return;
    }
    setTgPair({ command: res.data.command, deepLink: res.data.deepLink });
  }

  async function handleSaveTgPrefs() {
    if (!tgState) return;
    setErrorText(null);
    setInfoText(null);
    setTgBusy(true);
    const res = await apiFetch("/api/telegram/link", {
      method: "POST",
      body: JSON.stringify({
        action: "prefs",
        mode: tgState.mode,
        lang: tgState.lang,
      }),
    });
    setTgBusy(false);
    if (!res.ok) {
      setErrorText(errMsg(res.error.code, res.error.error));
      return;
    }
    setInfoText(t["settings.prefsSaved"]);
    await load();
  }

  async function handleUnlinkTg() {
    setErrorText(null);
    setInfoText(null);
    setTgBusy(true);
    const res = await apiFetch("/api/telegram/link", { method: "DELETE" });
    setTgBusy(false);
    if (!res.ok) {
      setErrorText(errMsg(res.error.code, res.error.error));
      return;
    }
    setTgState(null);
    setTgPair(null);
    await load();
  }

  async function handleSaveStreamResolver(e: FormEvent) {
    e.preventDefault();
    if (relayBusy) return;
    setErrorText(null);
    setInfoText(null);
    setRelayBusy(true);
    const payload: Record<string, string | null> = {
      resolverUrl: streamResolverUrlInput.trim() || null,
    };
    if (relaySecretInput.trim()) {
      payload.relaySecret = relaySecretInput.trim();
    }
    if (youtubeCookiesInput.trim()) {
      payload.youtubeCookies = youtubeCookiesInput.trim();
    }
    const res = await apiFetch<{ streamResolver: StreamResolverUiState }>(
      "/api/settings/stream-resolver",
      {
        method: "PUT",
        body: JSON.stringify(payload),
      },
    );
    setRelayBusy(false);
    if (!res.ok) {
      setErrorText(errMsg(res.error.code, res.error.error));
      return;
    }
    setRelaySecretInput("");
    setYoutubeCookiesInput("");
    setStreamResolverState(res.data.streamResolver);
    setInfoText(t["settings.streamRelaySaved"]);
  }

  async function handleClearStreamResolver() {
    if (relayBusy) return;
    setErrorText(null);
    setInfoText(null);
    setRelayBusy(true);
    const res = await apiFetch<{ streamResolver: StreamResolverUiState }>(
      "/api/settings/stream-resolver",
      { method: "DELETE" },
    );
    setRelayBusy(false);
    if (!res.ok) {
      setErrorText(errMsg(res.error.code, res.error.error));
      return;
    }
    setStreamResolverUrlInput("");
    setRelaySecretInput("");
    setYoutubeCookiesInput("");
    setStreamResolverState(res.data.streamResolver);
    setInfoText(t["settings.streamRelaySaved"]);
  }

  return (
    <div className="mx-auto max-w-3xl space-y-8">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">{t["settings.title"]}</h1>
      </div>

      {errorText ? (
        <div className="rounded-xl border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-4 py-2.5 text-sm text-[var(--alice-link)]">
          {errorText}
        </div>
      ) : null}
      {infoText ? (
        <div className="flex items-center gap-2 rounded-xl border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-4 py-2.5 text-sm text-[var(--alice-link)]">
          <IconCheck className="h-4 w-4 text-[var(--alice-link)]" />
          <span>{infoText}</span>
        </div>
      ) : null}

      <section className="studio-card flex flex-wrap items-center justify-between gap-4 p-5" aria-labelledby="local-vault-title">
        <div className="flex min-w-0 items-start gap-3">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--alice-primary)]/15 text-[var(--alice-link)]"><IconKey className="h-4 w-4" /></span>
          <div><h2 id="local-vault-title" className="text-base font-semibold">Local API Key Vault</h2><p className="mt-1 text-xs text-brand-muted">Two-tier Gemini and STT key failover. Keys are stored only in this browser and never uploaded to ALICE storage.</p></div>
        </div>
        <button type="button" onClick={() => setVaultOpen(true)} className="studio-btn-primary min-h-11 shrink-0 !text-xs">Open Local API Key Vault (Two-Tier + VPN Guide)</button>
      </section>

      <section id="stream-relay" className="studio-card space-y-4 p-6">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold">{t["settings.streamRelayTitle"]}</h2>
            <p className="mt-0.5 text-xs text-brand-muted">{t["settings.streamRelaySubtitle"]}</p>
          </div>
          {streamResolverState?.resolverUrl ? (
            <span className="rounded-full border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-2.5 py-0.5 text-[11px] font-medium text-[var(--alice-link)]">
              {streamResolverState.source.resolverUrl === "env" ? "ENV" : t["settings.keySet"]}
            </span>
          ) : null}
        </div>

        <form onSubmit={(e) => void handleSaveStreamResolver(e)} className="space-y-3">
          <label className="block space-y-1.5 text-xs">
            <span className="text-brand-muted">{t["settings.streamResolverUrlLabel"]}</span>
            <input
              type="url"
              value={streamResolverUrlInput}
              onChange={(e) => setStreamResolverUrlInput(e.target.value)}
              placeholder={
                streamResolverState?.source.resolverUrl === "env" && streamResolverState.resolverUrl
                  ? `${streamResolverState.resolverUrl} (env fallback)`
                  : "https://alice-stream-relay.your-subdomain.workers.dev"
              }
              className="studio-input text-xs"
            />
          </label>

          <label className="block space-y-1.5 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="text-brand-muted">{t["settings.relaySecretLabel"]}</span>
              {streamResolverState?.relaySecretSet ? (
                <span className="text-[11px] text-[var(--alice-link)]">
                  {streamResolverState.source.relaySecret === "env"
                    ? "ENV"
                    : `${t["settings.keySet"]} (••••${streamResolverState.relaySecretLast4 ?? ""})`}
                </span>
              ) : null}
            </div>
            <input
              type="password"
              value={relaySecretInput}
              onChange={(e) => setRelaySecretInput(e.target.value)}
              placeholder={
                streamResolverState?.relaySecretSet
                  ? "Leave blank to keep existing secret"
                  : "Optional shared secret header (X-Relay-Secret)"
              }
              className="studio-input text-xs"
            />
          </label>

          <label className="block space-y-1.5 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="text-brand-muted">{t["settings.youtubeCookiesLabel"]}</span>
              {streamResolverState?.youtubeCookiesSet ? (
                <span className="text-[11px] text-[var(--alice-link)]">
                  {streamResolverState.source.youtubeCookies === "env"
                    ? "ENV"
                    : `${t["settings.keySet"]} (${streamResolverState.youtubeCookiesLength} chars)`}
                </span>
              ) : null}
            </div>
            <textarea
              rows={3}
              value={youtubeCookiesInput}
              onChange={(e) => setYoutubeCookiesInput(e.target.value)}
              placeholder={
                streamResolverState?.youtubeCookiesSet
                  ? "Saved encrypted on server — paste new cookies to overwrite"
                  : "# Netscape HTTP Cookie File or SID=...; HSID=...;"
              }
              className="studio-input font-mono text-xs"
            />
          </label>

          <div className="flex flex-wrap items-center gap-2">
            <button type="submit" disabled={relayBusy} className="studio-btn-primary !text-xs">
              {t["common.save"]}
            </button>
            {streamResolverState &&
            (streamResolverState.source.resolverUrl === "user" ||
              streamResolverState.source.relaySecret === "user" ||
              streamResolverState.source.youtubeCookies === "user") ? (
              <button
                type="button"
                disabled={relayBusy}
                onClick={() => void handleClearStreamResolver()}
                className="rounded-lg border border-[var(--alice-primary)]/40 px-3 py-1.5 text-xs text-[var(--alice-link)] hover:bg-[var(--alice-primary)]/15"
              >
                {t["settings.removeKey"]}
              </button>
            ) : null}
          </div>
        </form>
      </section>

      <section id="telegram" className="studio-card space-y-4 p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold">{t["telegram.title"]}</h2>
            <p className="mt-0.5 text-xs text-brand-muted">{t["telegram.subtitle"]}</p>
          </div>
          <span
            className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
              tgState
                ? "border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 text-[var(--alice-link)]"
                : "bg-white/10 text-brand-muted"
            }`}
          >
            {tgState
              ? `${t["telegram.linked"]}${tgState.username ? ` (@${tgState.username})` : ""}`
              : t["telegram.unlinked"]}
          </span>
        </div>

        {!tgConfigured ? (
          <p className="rounded-xl border border-[var(--alice-accent)]/55 bg-[var(--alice-accent)]/20 px-3.5 py-2 text-xs text-[var(--alice-link)]">
            {t["telegram.notConfigured"]}
          </p>
        ) : null}

        {tgState ? (
          <div className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="block space-y-1.5 text-xs">
                <span className="text-brand-muted">{t["telegram.defaultMode"]}</span>
                <select
                  value={tgState.mode}
                  onChange={(e) =>
                    setTgState((prev) =>
                      prev ? { ...prev, mode: e.target.value as typeof prev.mode } : prev,
                    )
                  }
                  className="studio-input"
                >
                  <option value="PRO">PRO</option>
                  <option value="AI">AI</option>
                  <option value="DUBBING">DUBBING</option>
                  <option value="SUBTITLE">SUBTITLE</option>
                  <option value="MANUAL">MANUAL</option>
                </select>
              </label>

              <label className="block space-y-1.5 text-xs">
                <span className="text-brand-muted">{t["telegram.defaultLang"]}</span>
                <select
                  value={tgState.lang}
                  onChange={(e) =>
                    setTgState((prev) =>
                      prev ? { ...prev, lang: e.target.value as typeof prev.lang } : prev,
                    )
                  }
                  className="studio-input"
                >
                  <option value="my">MY (Burmese)</option>
                  <option value="en">EN (English)</option>
                </select>
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={tgBusy}
                onClick={() => void handleSaveTgPrefs()}
                className="studio-btn-primary !text-xs"
              >
                {t["telegram.savePrefs"]}
              </button>
              <button
                type="button"
                disabled={tgBusy}
                onClick={() => void handleUnlinkTg()}
                className="rounded-lg border border-[var(--alice-primary)]/40 px-3 py-1.5 text-xs text-[var(--alice-link)] hover:bg-[var(--alice-primary)]/15"
              >
                {t["telegram.unlink"]}
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <button
              type="button"
              disabled={tgBusy}
              onClick={() => void handleGenerateTgToken()}
              className="studio-btn-primary !text-xs"
            >
              {t["telegram.generateCode"]}
            </button>

            {tgPair ? (
              <div className="studio-subcard space-y-2.5 p-4 text-xs">
                {tgPair.deepLink ? (
                  <a
                    href={tgPair.deepLink}
                    target="_blank"
                    rel="noreferrer"
                    className="studio-btn-secondary inline-flex !text-xs"
                  >
                    {t["telegram.openBot"]} (@{tgBotUsername}) →
                  </a>
                ) : null}
                <p className="text-brand-muted">{t["telegram.copyCmd"]}</p>
                <div className="flex flex-wrap items-center gap-2">
                  <code className="flex-1 rounded-lg border border-white/10 bg-black/50 px-3 py-1.5 font-mono text-[var(--alice-link)]">
                    {tgPair.command}
                  </code>
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard?.writeText(tgPair.command);
                      setInfoText(t["common.copied"]);
                    }}
                    className="studio-btn-secondary !px-3 !py-1.5 !text-xs"
                  >
                    {t["common.copy"]}
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        )}
      </section>
      <ApiKeyVaultModal open={vaultOpen} onClose={() => setVaultOpen(false)} />
    </div>
  );
}
