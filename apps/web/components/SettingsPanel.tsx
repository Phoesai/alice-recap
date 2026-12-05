"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { LOCALES, LOCALE_COOKIE, type Locale } from "@alice/core/i18n";
import { FONTS_CATALOG, VOICES_CATALOG } from "@alice/core/render";
import { apiFetch } from "@/lib/client-api";
import { dictionary, translate } from "@/lib/i18n";
import { IconCheck, IconKey, IconSliders } from "./Icons";

type KeyEntry = {
  set: boolean;
  last4: string | null;
  lastTestedAt: string | null;
};

type KeysState = {
  groq: KeyEntry;
  assemblyai: KeyEntry;
  gemini: KeyEntry;
  openrouter: KeyEntry;
};

type VoiceProfileItem = {
  id: string;
  name: string;
  gender: "MALE" | "FEMALE" | "NEUTRAL";
  provider: "edge" | "elevenlabs" | "fish-audio" | "custom";
  externalVoiceId: string;
  sampleAudioUrl?: string | null;
};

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

const PROVIDERS = ["groq", "assemblyai", "gemini", "openrouter"] as const;

export function SettingsPanel({ locale }: { locale: Locale }) {
  const router = useRouter();
  const t = dictionary(locale);
  const [keys, setKeys] = useState<KeysState | null>(null);
  const [inputs, setInputs] = useState<Record<string, string>>({
    groq: "",
    assemblyai: "",
    gemini: "",
    openrouter: "",
  });
  const [prefLocale, setPrefLocale] = useState<Locale>(locale);
  const [prefFont, setPrefFont] = useState("noto-sans-myanmar");
  const [prefVoice, setPrefVoice] = useState("my-nilar");
  const [prefQuality, setPrefQuality] = useState<"720p" | "1080p">("1080p");
  const [busyProvider, setBusyProvider] = useState<string | null>(null);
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

  const [voiceProfiles, setVoiceProfiles] = useState<VoiceProfileItem[]>([]);
  const [vpName, setVpName] = useState("");
  const [vpGender, setVpGender] = useState<"MALE" | "FEMALE" | "NEUTRAL">("FEMALE");
  const [vpProvider, setVpProvider] = useState<"edge" | "elevenlabs" | "fish-audio" | "custom">("edge");
  const [vpExternalId, setVpExternalId] = useState("");
  const [vpBusy, setVpBusy] = useState(false);

  const [streamResolverState, setStreamResolverState] = useState<StreamResolverUiState | null>(null);
  const [streamResolverUrlInput, setStreamResolverUrlInput] = useState("");
  const [relaySecretInput, setRelaySecretInput] = useState("");
  const [youtubeCookiesInput, setYoutubeCookiesInput] = useState("");
  const [relayBusy, setRelayBusy] = useState(false);

  const errMsg = useCallback(
    (code: string, fallback: string) => {
      const m = translate(locale, `errors.${code}`);
      return m.startsWith("errors.") ? fallback : m;
    },
    [locale],
  );

  const load = useCallback(async () => {
    const [kRes, pRes, tgRes, vpRes, srRes] = await Promise.all([
      apiFetch<{ keys: KeysState }>("/api/keys"),
      apiFetch<{
        prefs: { locale: Locale; font: string; voice: string; quality: "720p" | "1080p" };
      }>("/api/me/preferences"),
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
      apiFetch<{ voiceProfiles: VoiceProfileItem[] }>("/api/voices/profiles"),
      apiFetch<{ streamResolver: StreamResolverUiState }>("/api/settings/stream-resolver"),
    ]);
    if (kRes.ok) setKeys(kRes.data.keys);
    if (pRes.ok) {
      setPrefLocale(pRes.data.prefs.locale);
      setPrefFont(pRes.data.prefs.font);
      setPrefVoice(pRes.data.prefs.voice);
      setPrefQuality(pRes.data.prefs.quality);
    }
    if (tgRes.ok) {
      setTgState(tgRes.data.telegram);
      setTgBotUsername(tgRes.data.botUsername);
      setTgConfigured(tgRes.data.configured);
    }
    if (vpRes.ok) {
      setVoiceProfiles(vpRes.data.voiceProfiles);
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

  async function handleSaveKey(e: FormEvent, provider: (typeof PROVIDERS)[number]) {
    e.preventDefault();
    const rawKey = inputs[provider]?.trim() ?? "";
    if (!rawKey) return;
    setErrorText(null);
    setInfoText(null);
    setBusyProvider(provider);
    const res = await apiFetch(`/api/keys/${provider}`, {
      method: "PUT",
      body: JSON.stringify({ key: rawKey }),
    });
    setBusyProvider(null);
    if (!res.ok) {
      setErrorText(errMsg(res.error.code, res.error.error));
      return;
    }
    setInputs((prev) => ({ ...prev, [provider]: "" }));
    setInfoText(`${provider.toUpperCase()} — ${t["settings.keySet"]}`);
    await load();
  }

  async function handleTestKey(provider: (typeof PROVIDERS)[number]) {
    setErrorText(null);
    setInfoText(null);
    setBusyProvider(provider);
    const res = await apiFetch<{ ok: boolean; message: string }>(`/api/keys/${provider}/test`, {
      method: "POST",
    });
    setBusyProvider(null);
    if (!res.ok) {
      setErrorText(errMsg(res.error.code, res.error.error));
      return;
    }
    if (!res.data.ok) {
      setErrorText(res.data.message);
    } else {
      setInfoText(`${provider.toUpperCase()} — ${res.data.message}`);
    }
    await load();
  }

  async function handleDeleteKey(provider: (typeof PROVIDERS)[number]) {
    setErrorText(null);
    setInfoText(null);
    const res = await apiFetch(`/api/keys/${provider}`, { method: "DELETE" });
    if (!res.ok) {
      setErrorText(errMsg(res.error.code, res.error.error));
      return;
    }
    await load();
  }

  async function handleSavePrefs(e: FormEvent) {
    e.preventDefault();
    setErrorText(null);
    setInfoText(null);
    const res = await apiFetch("/api/me/preferences", {
      method: "PUT",
      body: JSON.stringify({
        locale: prefLocale,
        font: prefFont,
        voice: prefVoice,
        quality: prefQuality,
      }),
    });
    if (!res.ok) {
      setErrorText(errMsg(res.error.code, res.error.error));
      return;
    }
    document.cookie = `${LOCALE_COOKIE}=${prefLocale}; path=/; max-age=${60 * 60 * 24 * 365}; SameSite=Lax`;
    setInfoText(t["settings.prefsSaved"]);
    router.refresh();
  }

  async function handleCreateVoiceProfile(e: FormEvent) {
    e.preventDefault();
    if (!vpName.trim() || !vpExternalId.trim() || vpBusy) return;
    setErrorText(null);
    setInfoText(null);
    setVpBusy(true);
    const res = await apiFetch<{ voiceProfile: VoiceProfileItem }>("/api/voices/profiles", {
      method: "POST",
      body: JSON.stringify({
        name: vpName.trim(),
        gender: vpGender,
        provider: vpProvider,
        externalVoiceId: vpExternalId.trim(),
      }),
    });
    setVpBusy(false);
    if (!res.ok) {
      setErrorText(errMsg(res.error.code, res.error.error));
      return;
    }
    setVpName("");
    setVpExternalId("");
    setInfoText(`${t["studio.voiceProfiles.customBadge"]}: ${res.data.voiceProfile.name}`);
    await load();
  }

  async function handleDeleteVoiceProfile(profileId: string) {
    setErrorText(null);
    setInfoText(null);
    setVpBusy(true);
    const res = await apiFetch(`/api/voices/profiles/${encodeURIComponent(profileId)}`, {
      method: "DELETE",
    });
    setVpBusy(false);
    if (!res.ok) {
      setErrorText(errMsg(res.error.code, res.error.error));
      return;
    }
    await load();
  }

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

      <section className="studio-card space-y-4 p-6">
        <div className="flex items-start gap-3">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--alice-primary)]/15 text-[var(--alice-link)]">
            <IconKey className="h-4 w-4" />
          </span>
          <div>
            <h2 className="text-base font-semibold">{t["settings.keysTitle"]}</h2>
            <p className="text-xs text-brand-muted">{t["settings.keysSubtitle"]}</p>
          </div>
        </div>

        <div className="space-y-3">
          {PROVIDERS.map((p) => {
            const summary = keys?.[p];
            return (
              <form
                key={p}
                onSubmit={(e) => void handleSaveKey(e, p)}
                className="studio-subcard flex flex-wrap items-center gap-3 p-3.5 text-sm"
              >
                <div className="w-28 font-mono text-xs font-bold uppercase text-brand-foreground">{p}</div>
                <span
                  className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                    summary?.set
                      ? "border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 text-[var(--alice-link)]"
                      : "bg-white/10 text-brand-muted"
                  }`}
                >
                  {summary?.set
                    ? `${t["settings.keySet"]} (••••${summary.last4})`
                    : t["settings.keyUnset"]}
                </span>

                <input
                  type="password"
                  value={inputs[p] ?? ""}
                  onChange={(e) => setInputs((prev) => ({ ...prev, [p]: e.target.value }))}
                  placeholder={t["settings.keyPlaceholder"]}
                  className="studio-input !min-w-[180px] !flex-1 !py-1.5 !text-xs"
                />

                <button
                  type="submit"
                  disabled={busyProvider === p || !(inputs[p]?.trim())}
                  className="studio-btn-primary !px-3 !py-1.5 !text-xs"
                >
                  {t["settings.saveKey"]}
                </button>

                {summary?.set ? (
                  <>
                    <button
                      type="button"
                      disabled={busyProvider === p}
                      onClick={() => void handleTestKey(p)}
                      className="studio-btn-secondary !px-2.5 !py-1.5 !text-xs"
                    >
                      {t["settings.testKey"]}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeleteKey(p)}
                      className="rounded-lg border border-[var(--alice-primary)]/40 px-2.5 py-1.5 text-xs text-[var(--alice-link)] hover:bg-[var(--alice-primary)]/15"
                    >
                      {t["settings.removeKey"]}
                    </button>
                  </>
                ) : null}
              </form>
            );
          })}
        </div>
      </section>

      <section className="studio-card space-y-4 p-6">
        <div className="flex items-center gap-2.5">
          <IconSliders className="h-4 w-4 text-[var(--alice-link)]" />
          <h2 className="text-base font-semibold">{t["settings.prefsTitle"]}</h2>
        </div>

        <form onSubmit={handleSavePrefs} className="grid gap-4 sm:grid-cols-2">
          <label className="block space-y-1.5 text-xs">
            <span className="text-brand-muted">{t["settings.localeLabel"]}</span>
            <select
              value={prefLocale}
              onChange={(e) => setPrefLocale(e.target.value as Locale)}
              className="studio-input"
            >
              {LOCALES.map((loc) => (
                <option key={loc} value={loc}>
                  {loc.toUpperCase()}
                </option>
              ))}
            </select>
          </label>

          <label className="block space-y-1.5 text-xs">
            <span className="text-brand-muted">{t["studio.qualityLabel"]}</span>
            <select
              value={prefQuality}
              onChange={(e) => setPrefQuality(e.target.value as "720p" | "1080p")}
              className="studio-input"
            >
              <option value="720p">720p</option>
              <option value="1080p">1080p</option>
            </select>
          </label>

          <label className="block space-y-1.5 text-xs">
            <span className="text-brand-muted">{t["studio.fontLabel"]}</span>
            <select
              value={prefFont}
              onChange={(e) => setPrefFont(e.target.value)}
              className="studio-input"
            >
              {FONTS_CATALOG.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
            </select>
          </label>

          <label className="block space-y-1.5 text-xs">
            <span className="text-brand-muted">{t["studio.voiceLabel"]}</span>
            <select
              value={prefVoice}
              onChange={(e) => setPrefVoice(e.target.value)}
              className="studio-input"
            >
              {VOICES_CATALOG.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </select>
          </label>

          <div className="sm:col-span-2">
            <button type="submit" className="studio-btn-primary">
              {t["common.save"]}
            </button>
          </div>
        </form>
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

      <section id="voice-profiles" className="studio-card space-y-4 p-6">
        <div>
          <h2 className="text-base font-semibold">{t["studio.voiceProfiles.savedGroup"]}</h2>
          <p className="mt-0.5 text-xs text-brand-muted">
            {t["studio.voiceProfiles.customBadge"]} (Edge / ElevenLabs / Fish Audio / Custom)
          </p>
        </div>

        <form onSubmit={(e) => void handleCreateVoiceProfile(e)} className="grid gap-3 sm:grid-cols-4">
          <input
            type="text"
            required
            maxLength={80}
            value={vpName}
            onChange={(e) => setVpName(e.target.value)}
            placeholder="Profile Name (e.g. Heroine)"
            className="studio-input text-xs"
          />
          <select
            value={vpGender}
            onChange={(e) => setVpGender(e.target.value as typeof vpGender)}
            className="studio-input text-xs"
          >
            <option value="FEMALE">FEMALE</option>
            <option value="MALE">MALE</option>
            <option value="NEUTRAL">NEUTRAL</option>
          </select>
          <select
            value={vpProvider}
            onChange={(e) => setVpProvider(e.target.value as typeof vpProvider)}
            className="studio-input text-xs"
          >
            <option value="edge">Edge Neural</option>
            <option value="elevenlabs">ElevenLabs</option>
            <option value="fish-audio">Fish Audio</option>
            <option value="custom">Custom Clone</option>
          </select>
          <div className="flex gap-2">
            <input
              type="text"
              required
              maxLength={160}
              value={vpExternalId}
              onChange={(e) => setVpExternalId(e.target.value)}
              placeholder="Voice ID / Model ID"
              className="studio-input flex-1 text-xs"
            />
            <button type="submit" disabled={vpBusy} className="studio-btn-primary shrink-0 !px-3 !text-xs">
              +
            </button>
          </div>
        </form>

        {voiceProfiles.length > 0 ? (
          <div className="space-y-2">
            {voiceProfiles.map((vp) => (
              <div
                key={vp.id}
                className="studio-subcard flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-xs"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-brand-foreground">{vp.name}</span>
                  <span className="rounded bg-white/10 px-2 py-0.5 text-[10px] text-brand-muted">
                    {vp.gender}
                  </span>
                  <span className="rounded bg-violet-500/20 px-2 py-0.5 text-[10px] text-violet-200">
                    {vp.provider}
                  </span>
                  <span className="font-mono text-[11px] text-brand-muted">{vp.externalVoiceId}</span>
                </div>
                <button
                  type="button"
                  disabled={vpBusy}
                  onClick={() => void handleDeleteVoiceProfile(vp.id)}
                  className="rounded-lg border border-[var(--alice-primary)]/40 px-2.5 py-1 text-[11px] text-[var(--alice-link)] hover:bg-[var(--alice-primary)]/15"
                >
                  {t["common.delete"]}
                </button>
              </div>
            ))}
          </div>
        ) : null}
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
    </div>
  );
}
