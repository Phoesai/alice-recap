"use client";
import { useState } from "react";
import { apiFetch } from "@/lib/client-api";
import { BYOK_VAULT_STORAGE_KEY, EMPTY_BYOK_VAULT, readByokVault, writeByokVault, type ByokVault, type VaultKey, type VaultKeyId } from "@/lib/byok/vault";

const fields: Array<{ id: VaultKeyId; label: string; provider: string; vpn: string; url: string }> = [
  { id: "geminiPrimary", label: "Primary Gemini API Key", provider: "gemini", vpn: "VPN Required in Myanmar / မြန်မာနိုင်ငံတွင် VPN လိုအပ်သည်", url: "https://aistudio.google.com/apikey" },
  { id: "sttPrimary", label: "Primary Whisper STT Key (Groq or AssemblyAI)", provider: "groq", vpn: "Groq: VPN Required · AssemblyAI: No VPN Needed", url: "https://console.groq.com/keys" },
  { id: "geminiBackup", label: "Backup Gemini API Key #2", provider: "gemini", vpn: "VPN Required / VPN လိုအပ်သည်", url: "https://aistudio.google.com/apikey" },
  { id: "openrouter", label: "OpenRouter Free API Key", provider: "openrouter", vpn: "VPN may be required / VPN လိုအပ်နိုင်သည်", url: "https://openrouter.ai/keys" },
  { id: "sttBackup", label: "Secondary STT Backup (AssemblyAI or Groq)", provider: "assemblyai", vpn: "AssemblyAI: No VPN Needed", url: "https://www.assemblyai.com/app" },
];
export function ApiKeyVaultModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [vault, setVault] = useState<ByokVault>(() => typeof window !== "undefined" ? readByokVault() : structuredClone(EMPTY_BYOK_VAULT));
  const [health, setHealth] = useState<Record<string, string>>({});
  if (!open) return null;
  function update(id: VaultKeyId, value: string) {
    setVault((current) => ({ ...current, [id]: { ...current[id], value } }));
  }
  async function check(id: VaultKeyId) {
    const entry = vault[id];
    if (!entry.value.trim()) { setHealth((h) => ({ ...h, [id]: "No key entered" })); return; }\n    setHealth((h) => ({ ...h, [id]: "Checking…" }));
    const result = await apiFetch<{ status: string }>("/api/byok/health", { method: "POST", body: JSON.stringify({ provider: entry.provider, apiKey: entry.value }) });
    setHealth((h) => ({ ...h, [id]: result.ok ? result.data.status : result.error.code === "BYOK_QUOTA" ? "Quota Depleted (429)" : "Invalid Key / Check failed" }));
  }
  async function checkAll() { for (const field of fields) await check(field.id); }
  return <div className="fixed inset-0 z-[100] overflow-y-auto overscroll-contain bg-black/70 p-2 sm:p-4" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
    <section role="dialog" aria-modal="true" aria-labelledby="byok-title" className="mx-auto my-2 max-h-[calc(100dvh-1rem)] max-w-3xl overflow-y-auto rounded-2xl border border-white/15 bg-[var(--alice-surface)] p-3 text-[var(--alice-foreground)] shadow-2xl sm:my-8 sm:max-h-none sm:p-5">
      <div className="flex items-start justify-between gap-4"><div><h2 id="byok-title" className="text-xl font-bold">API Key Vault</h2><p className="mt-1 text-sm text-brand-muted">Keys stay in this browser&apos;s localStorage only ({BYOK_VAULT_STORAGE_KEY}). Built-in Burmese Edge TTS is free and needs no key.</p></div><button type="button" onClick={onClose} aria-label="Close" className="shrink-0 rounded-lg px-3 py-1 hover:bg-white/10">×</button></div>
      <div className="mt-5 rounded-xl border border-amber-400/30 bg-amber-400/5 p-3 text-sm"><b>မြန်မာ VPN / Setup လမ်းညွှန်</b><ol className="mt-2 list-inside list-decimal space-y-1 text-brand-muted"><li>Gemini key ရယူရန် Google AI Studio ကိုဖွင့်ပါ။ Myanmar မှ အသုံးပြုရန် VPN လိုအပ်နိုင်သည်။</li><li>Audio transcription အတွက် Groq (VPN) သို့မဟုတ် AssemblyAI (VPN မလို) ကိုရွေးပါ။ .srt တင်ပါက STT key မလိုပါ။</li><li>အရန် key များကို Tier 2 တွင်ထည့်ပါ။ Primary provider quota ကုန်လျှင် failover ပြုလုပ်နိုင်သည်။</li></ol></div>
      <h3 className="mt-5 font-semibold">Tier 1 — Essential Keys / မဖြစ်မနေ လိုအပ်သော Key များ</h3>
      <div className="mt-2 space-y-3">{fields.slice(0, 2).map((field) => <KeyField key={field.id} field={field} provider={vault[field.id].provider} value={vault[field.id].value} health={health[field.id]} onChange={update} onProvider={(id, provider) => setVault((current) => ({ ...current, [id]: { ...current[id], provider } }))} onCheck={check} />)}</div>
      <h3 className="mt-5 font-semibold">Tier 2 — Backup / Fallback Keys / အပို / အရန် Key များ</h3>
      <div className="mt-2 space-y-3">{fields.slice(2).map((field) => <KeyField key={field.id} field={field} provider={vault[field.id].provider} value={vault[field.id].value} health={health[field.id]} onChange={update} onProvider={(id, provider) => setVault((current) => ({ ...current, [id]: { ...current[id], provider } }))} onCheck={check} />)}</div>
      <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end"><button type="button" onClick={() => void checkAll()} className="min-h-11 w-full rounded-lg border border-white/20 px-4 py-2 sm:w-auto">Check All Keys</button><button type="button" onClick={() => { writeByokVault(vault); window.dispatchEvent(new Event("storage")); onClose(); }} className="min-h-11 w-full rounded-lg bg-[var(--alice-primary)] px-4 py-2 font-semibold text-black sm:w-auto">Save to this device</button></div>
    </section>
  </div>;
}
function KeyField({ field, provider, value, health, onChange, onProvider, onCheck }: { field: typeof fields[number]; provider: VaultKey["provider"]; value: string; health?: string; onChange: (id: VaultKeyId, value: string) => void; onProvider: (id: VaultKeyId, provider: VaultKey["provider"]) => void; onCheck: (id: VaultKeyId) => void }) {
  return <div className="rounded-xl border border-white/10 p-3"><div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between"><label className="text-sm font-medium" htmlFor={`byok-${field.id}`}>{field.label}</label><span className="text-xs text-amber-300">{field.vpn}</span></div><div className="mt-2 flex flex-col gap-2 sm:flex-row sm:items-center">{field.id.startsWith("stt") ? <select aria-label={`${field.label} provider`} value={provider} onChange={(e) => onProvider(field.id, e.target.value as VaultKey["provider"])} className="min-h-11 w-full shrink-0 rounded-lg border border-white/15 bg-black/20 px-3 text-xs sm:w-36"><option value="groq">Groq</option><option value="assemblyai">AssemblyAI</option></select> : null}<input id={`byok-${field.id}`} type="password" autoComplete="off" value={value} onChange={(e) => onChange(field.id, e.target.value)} className="min-h-11 min-w-0 flex-1 rounded-lg border border-white/15 bg-black/20 px-3 py-2" /><button type="button" onClick={() => void onCheck(field.id)} className="min-h-11 w-full shrink-0 whitespace-nowrap rounded-lg border border-white/20 px-3 text-xs sm:w-auto">Test / Check Status</button></div><div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs"><span>{health ?? "Not checked"}</span><a href={field.url} target="_blank" rel="noreferrer" className="underline">Get {field.provider} key ↗</a></div></div>;
}
