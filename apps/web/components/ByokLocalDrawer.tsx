"use client";

import { useEffect, useState, type FormEvent } from "react";
import type { Locale } from "@alice/core/i18n";
import {
  clearLocalByokKeys,
  hasAnyLocalByokKey,
  maskApiKeyPreview,
  readLocalByokKeys,
  writeLocalByokKeys,
  type LocalByokKeys,
  type LocalSttProvider,
} from "@/lib/byok-local";
import { dictionary } from "@/lib/i18n";
import { IconCheck, IconKey, IconShield } from "./Icons";

export function ByokLocalDrawer({
  locale,
  open,
  onToggle,
  onKeysChange,
}: {
  locale: Locale;
  open?: boolean;
  onToggle?: () => void;
  onKeysChange?: (keys: LocalByokKeys) => void;
}) {
  const t = dictionary(locale);
  const [internalOpen, setInternalOpen] = useState(false);
  const isOpen = open ?? internalOpen;

  const [savedKeys, setSavedKeys] = useState<LocalByokKeys>(() => readLocalByokKeys());
  const [geminiInput, setGeminiInput] = useState("");
  const [sttProvider, setSttProvider] = useState<LocalSttProvider>("groq");
  const [sttInput, setSttInput] = useState("");
  const [openrouterInput, setOpenrouterInput] = useState("");
  const [groqTextInput, setGroqTextInput] = useState("");
  const [openaiCompatKeyInput, setOpenaiCompatKeyInput] = useState("");
  const [openaiCompatUrlInput, setOpenaiCompatUrlInput] = useState("");
  const [failoverFieldsOpen, setFailoverFieldsOpen] = useState(false);
  const [savedBanner, setSavedBanner] = useState<string | null>(null);

  useEffect(() => {
    const loaded = readLocalByokKeys();
    setSavedKeys(loaded);
    setGeminiInput(loaded.geminiApiKey);
    setSttProvider(loaded.sttProvider);
    setSttInput(loaded.sttApiKey);
    setOpenrouterInput(loaded.openrouterKey ?? "");
    setGroqTextInput(loaded.groqKey ?? "");
    setOpenaiCompatKeyInput(loaded.openaiCompatKey ?? "");
    setOpenaiCompatUrlInput(loaded.openaiCompatBaseUrl ?? "");
    if (
      loaded.openrouterKey ||
      loaded.groqKey ||
      loaded.openaiCompatKey ||
      loaded.openaiCompatBaseUrl
    ) {
      setFailoverFieldsOpen(true);
    }
  }, []);

  const configured = hasAnyLocalByokKey(savedKeys);

  function handleSave(e: FormEvent) {
    e.preventDefault();
    const next = writeLocalByokKeys({
      geminiApiKey: geminiInput.trim(),
      sttProvider,
      sttApiKey: sttProvider === "none" ? "" : sttInput.trim(),
      openrouterKey: openrouterInput.trim(),
      groqKey: groqTextInput.trim(),
      openaiCompatKey: openaiCompatKeyInput.trim(),
      openaiCompatBaseUrl: openaiCompatUrlInput.trim(),
    });
    setSavedKeys(next);
    setGeminiInput(next.geminiApiKey);
    setSttProvider(next.sttProvider);
    setSttInput(next.sttApiKey);
    setOpenrouterInput(next.openrouterKey ?? "");
    setGroqTextInput(next.groqKey ?? "");
    setOpenaiCompatKeyInput(next.openaiCompatKey ?? "");
    setOpenaiCompatUrlInput(next.openaiCompatBaseUrl ?? "");
    onKeysChange?.(next);
    setSavedBanner(t["manual.byokSavedBadge"]);
    setTimeout(() => setSavedBanner(null), 3000);
  }

  function handleClear() {
    clearLocalByokKeys();
    const empty = readLocalByokKeys();
    setSavedKeys(empty);
    setGeminiInput("");
    setSttProvider("groq");
    setSttInput("");
    setOpenrouterInput("");
    setGroqTextInput("");
    setOpenaiCompatKeyInput("");
    setOpenaiCompatUrlInput("");
    onKeysChange?.(empty);
    setSavedBanner(t["manual.byokClearedBanner"]);
    setTimeout(() => setSavedBanner(null), 2500);
  }

  function toggleOpen() {
    if (onToggle) onToggle();
    else setInternalOpen((v) => !v);
  }

  return (
    <section className="studio-subcard border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15/[0.04] p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-[var(--alice-primary)]/15 text-[var(--alice-link)]">
            <IconKey className="h-4 w-4" />
          </span>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-xs font-semibold text-[var(--alice-link)]">
                {t["manual.byokSetupTitle"]}
              </h3>
              <span
                className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${
                  configured
                    ? "border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 text-[var(--alice-link)]"
                    : "border-[var(--alice-accent)]/55 bg-[var(--alice-accent)]/20 text-[var(--alice-link)]"
                }`}
              >
                {configured ? t["manual.byokStatusReady"] : t["manual.byokStatusMissing"]}
              </span>
            </div>
            <p className="mt-0.5 flex items-center gap-1 text-[11px] text-brand-muted">
              <IconShield className="h-3 w-3 shrink-0 text-[var(--alice-link)]" />
              <span>{t["manual.byokLocalOnlyHint"]}</span>
            </p>
          </div>
        </div>

        <button
          type="button"
          aria-expanded={isOpen}
          onClick={toggleOpen}
          className="rounded-lg border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-3 py-1.5 text-xs font-medium text-[var(--alice-link)] hover:bg-[var(--alice-primary)]/15"
        >
          {isOpen ? t["common.close"] : t["manual.byokConfigureBtn"]}
        </button>
      </div>

      {!isOpen && configured ? (
        <div className="mt-2.5 flex flex-wrap gap-2 text-[11px] text-brand-muted">
          {savedKeys.geminiApiKey ? (
            <span className="rounded bg-black/40 px-2 py-0.5 font-mono">
              Gemini: {maskApiKeyPreview(savedKeys.geminiApiKey)}
            </span>
          ) : null}
          {savedKeys.openrouterKey ? (
            <span className="rounded bg-black/40 px-2 py-0.5 font-mono">
              OpenRouter: {maskApiKeyPreview(savedKeys.openrouterKey)}
            </span>
          ) : null}
          {savedKeys.groqKey ? (
            <span className="rounded bg-black/40 px-2 py-0.5 font-mono">
              Groq AI: {maskApiKeyPreview(savedKeys.groqKey)}
            </span>
          ) : null}
          {savedKeys.openaiCompatKey ? (
            <span className="rounded bg-black/40 px-2 py-0.5 font-mono">
              OpenAI-Compat: {maskApiKeyPreview(savedKeys.openaiCompatKey)}
            </span>
          ) : null}
          {savedKeys.sttProvider !== "none" && savedKeys.sttApiKey ? (
            <span className="rounded bg-black/40 px-2 py-0.5 font-mono">
              {savedKeys.sttProvider.toUpperCase()}: {maskApiKeyPreview(savedKeys.sttApiKey)}
            </span>
          ) : null}
        </div>
      ) : null}

      {isOpen ? (
        <form onSubmit={handleSave} className="mt-4 space-y-3 border-t border-white/10 pt-3.5">
          {savedBanner ? (
            <div className="flex items-center gap-2 rounded-lg border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-3 py-1.5 text-xs text-[var(--alice-link)]">
              <IconCheck className="h-3.5 w-3.5" />
              <span>{savedBanner}</span>
            </div>
          ) : null}

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block space-y-1 text-xs">
              <span className="font-medium text-brand-muted">{t["manual.byokGeminiLabel"]}</span>
              <input
                type="password"
                autoComplete="off"
                value={geminiInput}
                onChange={(e) => setGeminiInput(e.target.value)}
                placeholder="AIza... or AQ...."
                className="studio-input font-mono !text-xs"
              />
            </label>

            <div className="grid grid-cols-[120px_1fr] gap-2">
              <label className="block space-y-1 text-xs">
                <span className="font-medium text-brand-muted">{t["manual.byokSttProviderLabel"]}</span>
                <select
                  value={sttProvider}
                  onChange={(e) => setSttProvider(e.target.value as LocalSttProvider)}
                  className="studio-input !text-xs"
                >
                  <option value="groq">Groq</option>
                  <option value="assemblyai">AssemblyAI</option>
                  <option value="none">{t["manual.byokSttNone"]}</option>
                </select>
              </label>
              <label className="block space-y-1 text-xs">
                <span className="font-medium text-brand-muted">{t["manual.byokSttKeyLabel"]}</span>
                <input
                  type="password"
                  autoComplete="off"
                  disabled={sttProvider === "none"}
                  value={sttProvider === "none" ? "" : sttInput}
                  onChange={(e) => setSttInput(e.target.value)}
                  placeholder={sttProvider === "assemblyai" ? "aai_..." : "gsk_..."}
                  className="studio-input font-mono !text-xs disabled:opacity-45"
                />
              </label>
            </div>
          </div>

          <div className="rounded-xl border border-white/10 bg-black/25 p-3">
            <button
              type="button"
              data-testid="byok-failover-toggle"
              aria-expanded={failoverFieldsOpen}
              onClick={() => setFailoverFieldsOpen((v) => !v)}
              className="flex w-full items-center justify-between text-left text-[11px] font-medium text-[var(--alice-link)] hover:text-[var(--alice-link)]"
            >
              <span>{t["byok.failoverProvidersToggle"]}</span>
              <span className="text-brand-muted">{failoverFieldsOpen ? "▲" : "▼"}</span>
            </button>

            {failoverFieldsOpen ? (
              <div className="mt-3 grid gap-3 border-t border-white/10 pt-3 sm:grid-cols-2">
                <label className="block space-y-1 text-xs">
                  <span className="font-medium text-brand-muted">{t["byok.openrouterLabel"]}</span>
                  <input
                    type="password"
                    autoComplete="off"
                    value={openrouterInput}
                    onChange={(e) => setOpenrouterInput(e.target.value)}
                    placeholder="sk-or-v1-..."
                    className="studio-input font-mono !text-xs"
                  />
                </label>

                <label className="block space-y-1 text-xs">
                  <span className="font-medium text-brand-muted">{t["byok.groqLabel"]}</span>
                  <input
                    type="password"
                    autoComplete="off"
                    value={groqTextInput}
                    onChange={(e) => setGroqTextInput(e.target.value)}
                    placeholder="gsk_..."
                    className="studio-input font-mono !text-xs"
                  />
                </label>

                <label className="block space-y-1 text-xs">
                  <span className="font-medium text-brand-muted">{t["byok.openaiCompatLabel"]}</span>
                  <input
                    type="password"
                    autoComplete="off"
                    value={openaiCompatKeyInput}
                    onChange={(e) => setOpenaiCompatKeyInput(e.target.value)}
                    placeholder="sk-..."
                    className="studio-input font-mono !text-xs"
                  />
                </label>

                <label className="block space-y-1 text-xs">
                  <span className="font-medium text-brand-muted">{t["byok.openaiBaseUrlLabel"]}</span>
                  <input
                    type="url"
                    autoComplete="off"
                    value={openaiCompatUrlInput}
                    onChange={(e) => setOpenaiCompatUrlInput(e.target.value)}
                    placeholder="https://api.openai.com/v1"
                    className="studio-input font-mono !text-xs"
                  />
                </label>
              </div>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="submit"
                className="rounded-lg bg-[var(--alice-primary)]/15 px-3.5 py-1.5 text-xs font-medium text-brand-foreground hover:bg-[var(--alice-primary)]/15"
              >
                {t["manual.byokSaveLocalBtn"]}
              </button>
              {configured ? (
                <button
                  type="button"
                  onClick={handleClear}
                  className="rounded-lg border border-white/15 bg-black/40 px-3 py-1.5 text-xs text-brand-muted hover:border-[var(--alice-primary)]/40 hover:text-[var(--alice-link)]"
                >
                  {t["manual.byokClearLocalBtn"]}
                </button>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-2 text-[11px] text-brand-muted">
              <span>{t["manual.byokCreditFallbackBody"]}</span>
              <a
                href="/plans"
                className="font-medium text-[var(--alice-link)] underline hover:text-[var(--alice-link)]"
              >
                {t["manual.byokTopUpPlansBtn"]}
              </a>
              <span>·</span>
              <a
                href="/wallet"
                className="font-medium text-[var(--alice-link)] underline hover:text-[var(--alice-link)]"
              >
                {t["manual.byokWalletBtn"]}
              </a>
            </div>
          </div>
        </form>
      ) : null}
    </section>
  );
}
