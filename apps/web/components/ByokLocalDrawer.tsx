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
  const [savedBanner, setSavedBanner] = useState<string | null>(null);

  useEffect(() => {
    const loaded = readLocalByokKeys();
    setSavedKeys(loaded);
    setGeminiInput(loaded.geminiApiKey);
    setSttProvider(loaded.sttProvider);
    setSttInput(loaded.sttApiKey);
  }, []);

  const configured = hasAnyLocalByokKey(savedKeys);

  function handleSave(e: FormEvent) {
    e.preventDefault();
    const next = writeLocalByokKeys({
      geminiApiKey: geminiInput.trim(),
      sttProvider,
      sttApiKey: sttProvider === "none" ? "" : sttInput.trim(),
    });
    setSavedKeys(next);
    setGeminiInput(next.geminiApiKey);
    setSttProvider(next.sttProvider);
    setSttInput(next.sttApiKey);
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
    onKeysChange?.(empty);
    setSavedBanner(t["manual.byokClearedBanner"]);
    setTimeout(() => setSavedBanner(null), 2500);
  }

  function toggleOpen() {
    if (onToggle) onToggle();
    else setInternalOpen((v) => !v);
  }

  return (
    <section className="studio-subcard border-emerald-500/35 bg-emerald-500/[0.04] p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-300">
            <IconKey className="h-4 w-4" />
          </span>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-xs font-semibold text-emerald-100">
                {t["manual.byokSetupTitle"]}
              </h3>
              <span
                className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${
                  configured
                    ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-200"
                    : "border-amber-500/40 bg-amber-500/15 text-amber-200"
                }`}
              >
                {configured ? t["manual.byokStatusReady"] : t["manual.byokStatusMissing"]}
              </span>
            </div>
            <p className="mt-0.5 flex items-center gap-1 text-[11px] text-white/55">
              <IconShield className="h-3 w-3 shrink-0 text-emerald-300" />
              <span>{t["manual.byokLocalOnlyHint"]}</span>
            </p>
          </div>
        </div>

        <button
          type="button"
          aria-expanded={isOpen}
          onClick={toggleOpen}
          className="rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 text-xs font-medium text-emerald-100 hover:bg-emerald-500/25"
        >
          {isOpen ? t["common.close"] : t["manual.byokConfigureBtn"]}
        </button>
      </div>

      {!isOpen && configured ? (
        <div className="mt-2.5 flex flex-wrap gap-2 text-[11px] text-white/70">
          {savedKeys.geminiApiKey ? (
            <span className="rounded bg-black/40 px-2 py-0.5 font-mono">
              Gemini: {maskApiKeyPreview(savedKeys.geminiApiKey)}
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
            <div className="flex items-center gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 text-xs text-emerald-200">
              <IconCheck className="h-3.5 w-3.5" />
              <span>{savedBanner}</span>
            </div>
          ) : null}

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block space-y-1 text-xs">
              <span className="font-medium text-white/75">{t["manual.byokGeminiLabel"]}</span>
              <input
                type="password"
                autoComplete="off"
                value={geminiInput}
                onChange={(e) => setGeminiInput(e.target.value)}
                placeholder="AIza..."
                className="studio-input font-mono !text-xs"
              />
            </label>

            <div className="grid grid-cols-[120px_1fr] gap-2">
              <label className="block space-y-1 text-xs">
                <span className="font-medium text-white/75">{t["manual.byokSttProviderLabel"]}</span>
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
                <span className="font-medium text-white/75">{t["manual.byokSttKeyLabel"]}</span>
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

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="submit"
                className="rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-emerald-500"
              >
                {t["manual.byokSaveLocalBtn"]}
              </button>
              {configured ? (
                <button
                  type="button"
                  onClick={handleClear}
                  className="rounded-lg border border-white/15 bg-black/40 px-3 py-1.5 text-xs text-white/75 hover:border-rose-500/40 hover:text-rose-200"
                >
                  {t["manual.byokClearLocalBtn"]}
                </button>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-2 text-[11px] text-white/65">
              <span>{t["manual.byokCreditFallbackBody"]}</span>
              <a
                href="/plans"
                className="font-medium text-rose-300 underline hover:text-rose-200"
              >
                {t["manual.byokTopUpPlansBtn"]}
              </a>
              <span>·</span>
              <a
                href="/wallet"
                className="font-medium text-rose-300 underline hover:text-rose-200"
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
