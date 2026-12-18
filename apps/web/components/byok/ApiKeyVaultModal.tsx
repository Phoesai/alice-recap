"use client";
import { useState } from "react";
import { apiFetch } from "@/lib/client-api";
import {
  BYOK_VAULT_STORAGE_KEY,
  EMPTY_BYOK_VAULT,
  readByokVault,
  writeByokVault,
  type ByokVault,
  type VaultKey,
  type VaultKeyId,
} from "@/lib/byok/vault";

const fields: Array<{ id: VaultKeyId; label: string; provider: string; vpn: string; url: string }> = [
  { id: "geminiPrimary", label: "Primary Gemini API Key", provider: "gemini", vpn: "VPN Required in Myanmar / မြန်မာနိုင်ငံတွင် VPN လိုအပ်သည်", url: "https://aistudio.google.com/apikey" },
  { id: "sttPrimary", label: "Primary Whisper STT Key (Groq or AssemblyAI)", provider: "groq", vpn: "Groq: VPN Required · AssemblyAI: No VPN Needed", url: "https://console.groq.com/keys" },
  { id: "geminiBackup", label: "Backup Gemini API Key #2", provider: "gemini", vpn: "VPN Required / VPN လိုအပ်သည်", url: "https://aistudio.google.com/apikey" },
  { id: "openrouter", label: "OpenRouter Free API Key", provider: "openrouter", vpn: "VPN may be required / VPN လိုအပ်နိုင်သည်", url: "https://openrouter.ai/keys" },
  { id: "sttBackup", label: "Secondary STT Backup (AssemblyAI or Groq)", provider: "assemblyai", vpn: "AssemblyAI: No VPN Needed", url: "https://www.assemblyai.com/app" },
];

const EXTRA_KEYS_STORAGE_KEY = "alice.byok.extra.v1";

type ExtraKeys = {
  falApiKey: string;
  openaiCompatKey: string;
  openaiCompatBaseUrl: string;
};

function readExtraKeys(): ExtraKeys {
  if (typeof window === "undefined") {
    return { falApiKey: "", openaiCompatKey: "", openaiCompatBaseUrl: "" };
  }
  try {
    const raw = window.localStorage.getItem(EXTRA_KEYS_STORAGE_KEY);
    if (!raw) return { falApiKey: "", openaiCompatKey: "", openaiCompatBaseUrl: "" };
    const parsed = JSON.parse(raw) as Partial<ExtraKeys>;
    return {
      falApiKey: typeof parsed.falApiKey === "string" ? parsed.falApiKey : "",
      openaiCompatKey: typeof parsed.openaiCompatKey === "string" ? parsed.openaiCompatKey : "",
      openaiCompatBaseUrl: typeof parsed.openaiCompatBaseUrl === "string" ? parsed.openaiCompatBaseUrl : "",
    };
  } catch {
    return { falApiKey: "", openaiCompatKey: "", openaiCompatBaseUrl: "" };
  }
}

function writeExtraKeys(next: ExtraKeys) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(EXTRA_KEYS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore storage quota errors
  }
}

export function ApiKeyVaultModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [vault, setVault] = useState<ByokVault>(() =>
    typeof window !== "undefined" ? readByokVault() : structuredClone(EMPTY_BYOK_VAULT),
  );
  const [extra, setExtra] = useState<ExtraKeys>(() => readExtraKeys());
  const [health, setHealth] = useState<Record<string, string>>({});

  if (!open) return null;

  function update(id: VaultKeyId, value: string) {
    setVault((current) => ({ ...current, [id]: { ...current[id], value } }));
  }

  async function check(id: VaultKeyId) {
    const entry = vault[id];
    if (!entry.value.trim()) {
      setHealth((h) => ({ ...h, [id]: "No key entered" }));
      return;
    }
    setHealth((h) => ({ ...h, [id]: "Checking…" }));
    const result = await apiFetch<{ status: string }>("/api/byok/health", {
      method: "POST",
      body: JSON.stringify({ provider: entry.provider, apiKey: entry.value }),
    });
    setHealth((h) => ({
      ...h,
      [id]: result.ok
        ? result.data.status
        : result.error.code === "BYOK_QUOTA"
          ? "Quota Depleted (429)"
          : "Invalid Key / Check failed",
    }));
  }

  async function checkAll() {
    for (const field of fields) await check(field.id);
  }

  function handleSave() {
    writeByokVault(vault);
    writeExtraKeys(extra);
    window.dispatchEvent(new Event("storage"));
    onClose();
  }

  return (
    <div
      className="fixed inset-0 z-[100] flex items-start justify-center overflow-y-auto overscroll-contain bg-black/75 p-2 sm:p-4"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="byok-title"
        style={{ boxSizing: "border-box", width: "100%", maxWidth: "48rem", overflowX: "hidden" }}
        className="my-2 max-h-[calc(100dvh-1rem)] overflow-y-auto rounded-2xl border border-white/15 bg-[var(--alice-surface)] p-3 text-[var(--alice-foreground)] shadow-2xl sm:my-6 sm:p-5"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <h2 id="byok-title" className="text-lg font-bold sm:text-xl">
              API Key Vault
            </h2>
            <p className="mt-1 break-words text-xs text-brand-muted sm:text-sm">
              Keys stay in this browser&apos;s localStorage only ({BYOK_VAULT_STORAGE_KEY}). Built-in Burmese Edge TTS is free and needs no key.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="shrink-0 rounded-lg px-3 py-1 text-lg hover:bg-white/10"
          >
            ×
          </button>
        </div>

        <div className="mt-4 rounded-xl border border-amber-400/30 bg-amber-400/5 p-3 text-xs sm:text-sm">
          <b>မြန်မာ VPN / Setup လမ်းညွှန်</b>
          <ol className="mt-2 list-inside list-decimal space-y-1 text-brand-muted">
            <li>Gemini key ရယူရန် Google AI Studio ကိုဖွင့်ပါ။ Myanmar မှ အသုံးပြုရန် VPN လိုအပ်နိုင်သည်။</li>
            <li>Audio transcription အတွက် Groq (VPN) သို့မဟုတ် AssemblyAI (VPN မလို) ကိုရွေးပါ။ .srt တင်ပါက STT key မလိုပါ။</li>
            <li>အရန် key များကို Tier 2 တွင်ထည့်ပါ။ Primary provider quota ကုန်လျှင် failover ပြုလုပ်နိုင်သည်။</li>
          </ol>
        </div>

        <h3 className="mt-5 text-sm font-semibold sm:text-base">
          Tier 1 — Essential Keys / မဖြစ်မနေ လိုအပ်သော Key များ
        </h3>
        <div className="mt-2 space-y-3">
          {fields.slice(0, 2).map((field) => (
            <KeyField
              key={field.id}
              field={field}
              provider={vault[field.id].provider}
              value={vault[field.id].value}
              health={health[field.id]}
              onChange={update}
              onProvider={(id, provider) =>
                setVault((current) => ({ ...current, [id]: { ...current[id], provider } }))
              }
              onCheck={check}
            />
          ))}
        </div>

        <h3 className="mt-5 text-sm font-semibold sm:text-base">
          Tier 2 — Backup / Fallback Keys / အပို / အရန် Key များ
        </h3>
        <div className="mt-2 space-y-3">
          {fields.slice(2).map((field) => (
            <KeyField
              key={field.id}
              field={field}
              provider={vault[field.id].provider}
              value={vault[field.id].value}
              health={health[field.id]}
              onChange={update}
              onProvider={(id, provider) =>
                setVault((current) => ({ ...current, [id]: { ...current[id], provider } }))
              }
              onCheck={check}
            />
          ))}
        </div>

        <h3 className="mt-5 text-sm font-semibold sm:text-base">
          Tier 3 — External / Media Keys (fal.ai, OpenAI-Compatible)
        </h3>
        <div className="mt-2 space-y-3">
          <div className="rounded-xl border border-white/10 p-3">
            <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
              <label className="text-sm font-medium" htmlFor="byok-fal">
                fal.ai API Key (Optional)
              </label>
              <a href="https://fal.ai/dashboard/keys" target="_blank" rel="noreferrer" className="text-xs underline">
                Get fal.ai key ↗
              </a>
            </div>
            <input
              id="byok-fal"
              type="password"
              autoComplete="off"
              placeholder="fal_key_..."
              value={extra.falApiKey}
              onChange={(e) => setExtra((prev) => ({ ...prev, falApiKey: e.target.value }))}
              style={{ boxSizing: "border-box", width: "100%" }}
              className="mt-2 min-h-11 rounded-lg border border-white/15 bg-black/20 px-3 py-2 text-sm"
            />
          </div>

          <div className="rounded-xl border border-white/10 p-3">
            <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
              <label className="text-sm font-medium" htmlFor="byok-openai-compat">
                Custom OpenAI-Compatible Key &amp; Base URL (Optional)
              </label>
              <span className="text-xs text-brand-muted">DeepSeek / Together / Custom</span>
            </div>
            <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
              <input
                id="byok-openai-compat-url"
                type="url"
                autoComplete="off"
                placeholder="https://api.example.com/v1"
                value={extra.openaiCompatBaseUrl}
                onChange={(e) => setExtra((prev) => ({ ...prev, openaiCompatBaseUrl: e.target.value }))}
                style={{ boxSizing: "border-box", width: "100%" }}
                className="min-h-11 rounded-lg border border-white/15 bg-black/20 px-3 py-2 text-sm"
              />
              <input
                id="byok-openai-compat"
                type="password"
                autoComplete="off"
                placeholder="sk-..."
                value={extra.openaiCompatKey}
                onChange={(e) => setExtra((prev) => ({ ...prev, openaiCompatKey: e.target.value }))}
                style={{ boxSizing: "border-box", width: "100%" }}
                className="min-h-11 rounded-lg border border-white/15 bg-black/20 px-3 py-2 text-sm"
              />
            </div>
          </div>
        </div>

        <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button
            type="button"
            onClick={() => void checkAll()}
            className="min-h-11 w-full rounded-lg border border-white/20 px-4 py-2 text-sm sm:w-auto"
          >
            Check All Keys
          </button>
          <button
            type="button"
            onClick={handleSave}
            className="min-h-11 w-full rounded-lg bg-[var(--alice-primary)] px-4 py-2 text-sm font-semibold text-black sm:w-auto"
          >
            Save to this device
          </button>
        </div>
      </section>
    </div>
  );
}

function KeyField({
  field,
  provider,
  value,
  health,
  onChange,
  onProvider,
  onCheck,
}: {
  field: (typeof fields)[number];
  provider: VaultKey["provider"];
  value: string;
  health?: string;
  onChange: (id: VaultKeyId, value: string) => void;
  onProvider: (id: VaultKeyId, provider: VaultKey["provider"]) => void;
  onCheck: (id: VaultKeyId) => void;
}) {
  const isStt = field.id.startsWith("stt");
  return (
    <div style={{ boxSizing: "border-box", width: "100%" }} className="rounded-xl border border-white/10 p-3">
      <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
        <label className="text-sm font-medium" htmlFor={`byok-${field.id}`}>
          {field.label}
        </label>
        <span className="text-xs text-amber-300">{field.vpn}</span>
      </div>
      <div
        className={
          isStt
            ? "mt-2 grid grid-cols-1 gap-2 sm:grid-cols-[140px_minmax(0,1fr)_auto] sm:items-center"
            : "mt-2 grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center"
        }
      >
        {isStt ? (
          <select
            aria-label={`${field.label} provider`}
            value={provider}
            onChange={(e) => onProvider(field.id, e.target.value as VaultKey["provider"])}
            style={{ boxSizing: "border-box", width: "100%" }}
            className="min-h-11 rounded-lg border border-white/15 bg-black/20 px-3 text-xs"
          >
            <option value="groq">Groq</option>
            <option value="assemblyai">AssemblyAI</option>
          </select>
        ) : null}
        <input
          id={`byok-${field.id}`}
          type="password"
          autoComplete="off"
          value={value}
          onChange={(e) => onChange(field.id, e.target.value)}
          style={{ boxSizing: "border-box", width: "100%", minWidth: 0 }}
          className="min-h-11 rounded-lg border border-white/15 bg-black/20 px-3 py-2 text-sm"
        />
        <button
          type="button"
          onClick={() => void onCheck(field.id)}
          className="min-h-11 w-full whitespace-nowrap rounded-lg border border-white/20 px-3 text-xs sm:w-auto"
        >
          Test / Check Status
        </button>
      </div>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs">
        <span>{health ?? "Not checked"}</span>
        <a href={field.url} target="_blank" rel="noreferrer" className="underline">
          Get {field.provider} key ↗
        </a>
      </div>
    </div>
  );
}
