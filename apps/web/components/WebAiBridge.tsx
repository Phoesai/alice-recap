"use client";

import { useState } from "react";
import type { Locale } from "@alice/core/i18n";

const PROMPT_PRESETS = [
  {
    id: "recap",
    titleEn: "Burmese Movie Recap Script",
    titleMy: "မြန်မာ Movie Recap စာသား",
    prompt:
      "Rewrite this movie transcript into an engaging, natural Burmese movie recap narration with short punchy sentences, clear emotional pacing, and no robotic phrasing.",
  },
  {
    id: "srt",
    titleEn: "SRT Subtitle Translator",
    titleMy: "SRT စာတန်း ဘာသာပြန်",
    prompt:
      "Translate these SRT subtitle lines into natural spoken Burmese while preserving exact timestamps and keeping each line concise for 9:16 mobile reading.",
  },
  {
    id: "hooks",
    titleEn: "Viral 9:16 TikTok Hooks",
    titleMy: "9:16 TikTok Hook ခေါင်းစဉ်များ",
    prompt:
      "Write 5 scroll-stopping Burmese 9:16 opening hooks (under 10 words each) for this video recap.",
  },
] as const;

const VIDEO_VOICE_LAUNCHERS = [
  {
    id: "vidu",
    name: "Vidu AI",
    url: "https://www.vidu.com",
    descEn: "AI video generation & character-consistent scene clips",
    descMy: "AI ဗီဒီယိုနှင့် ဇာတ်ကောင်တူ Scene များ ဖန်တီးရန်",
    template: "Cinematic 35mm film still, dramatic lighting, smooth camera push-in, 9:16 vertical framing.",
  },
  {
    id: "vids",
    name: "Google Vids / Flow",
    url: "https://vids.google.com",
    descEn: "Storyboarding & AI-assisted scene assembly",
    descMy: "Storyboard နှင့် AI Scene များ စီစဉ်ဖန်တီးရန်",
    template: "Create a 3-scene visual storyboard: Hook (0-3s), Conflict (3-12s), Climax Tease (12-20s).",
  },
  {
    id: "fish",
    name: "Fish Audio",
    url: "https://fish.audio",
    descEn: "Expressive multilingual AI voice cloning & TTS",
    descMy: "သဘာဝကျသော AI အသံတုနှင့် TTS အသံသွင်းရန်",
    template: "[warm, storytelling tone, 1.05x pace] ဇာတ်လမ်းအစမှာတော့...",
  },
] as const;

export function WebAiBridge({ locale }: { locale: Locale }) {
  const [copiedId, setCopiedId] = useState<string | null>(null);

  async function copyAndOpen(id: string, text: string, url?: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 2500);
    } catch {
      // ignore clipboard errors
    }
    if (url && typeof window !== "undefined") {
      window.open(url, "_blank", "noopener,noreferrer");
    }
  }

  return (
    <div className="mx-auto max-w-5xl space-y-6 px-4 py-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-brand-foreground">
            {locale === "my" ? "Web AI Workspace Bridge" : "Web AI Workspace Bridge"}
          </h1>
          <p className="mt-1 text-sm text-brand-muted">
            {locale === "my"
              ? "Gemini Web, ChatGPT Web နှင့် Video/Voice AI များကို 1-Click Prompt ဖြင့် ချိတ်ဆက်အသုံးပြုပါ။"
              : "Launch Gemini Web, ChatGPT Web, and Video/Voice AI tools with 1-click copied Burmese recap prompts."}
          </p>
        </div>
        <a href="/studio?mode=MANUAL" className="studio-btn-secondary text-xs">
          ← Back to Manual Studio
        </a>
      </div>

      {/* Chat AI Launchers */}
      <section className="studio-card space-y-4 p-5">
        <h2 className="text-sm font-semibold text-brand-foreground">
          {locale === "my" ? "Chat AI Launchers (Gemini / ChatGPT)" : "Chat AI Launchers"}
        </h2>
        <div className="grid gap-3 sm:grid-cols-2">
          <a
            href="https://gemini.google.com/app"
            target="_blank"
            rel="noopener noreferrer"
            className="studio-subcard flex items-center justify-between p-4 transition hover:border-[var(--alice-primary)]/40"
          >
            <div>
              <div className="font-semibold text-brand-foreground">Open Gemini Web</div>
              <div className="text-xs text-brand-muted">gemini.google.com/app</div>
            </div>
            <span className="text-xs text-[var(--alice-link)]">↗</span>
          </a>
          <a
            href="https://chatgpt.com"
            target="_blank"
            rel="noopener noreferrer"
            className="studio-subcard flex items-center justify-between p-4 transition hover:border-[var(--alice-primary)]/40"
          >
            <div>
              <div className="font-semibold text-brand-foreground">Open ChatGPT Web</div>
              <div className="text-xs text-brand-muted">chatgpt.com</div>
            </div>
            <span className="text-xs text-[var(--alice-link)]">↗</span>
          </a>
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          {PROMPT_PRESETS.map((preset) => (
            <div key={preset.id} className="studio-subcard flex flex-col justify-between gap-3 p-3.5 text-xs">
              <div>
                <div className="font-semibold text-brand-foreground">
                  {locale === "my" ? preset.titleMy : preset.titleEn}
                </div>
                <p className="mt-1 line-clamp-3 text-[11px] text-brand-muted">{preset.prompt}</p>
              </div>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => void copyAndOpen(`${preset.id}-gem`, preset.prompt, "https://gemini.google.com/app")}
                  className="studio-btn-primary !px-2.5 !py-1 !text-[11px]"
                >
                  {copiedId === `${preset.id}-gem` ? "Copied!" : "Copy → Gemini"}
                </button>
                <button
                  type="button"
                  onClick={() => void copyAndOpen(`${preset.id}-gpt`, preset.prompt, "https://chatgpt.com")}
                  className="studio-btn-secondary !px-2.5 !py-1 !text-[11px]"
                >
                  {copiedId === `${preset.id}-gpt` ? "Copied!" : "Copy → ChatGPT"}
                </button>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Video & Voice AI Launchers */}
      <section className="studio-card space-y-4 p-5">
        <h2 className="text-sm font-semibold text-brand-foreground">
          {locale === "my" ? "Video & Voice AI Launchers" : "Video & Voice AI Launchers"}
        </h2>
        <div className="grid gap-3 sm:grid-cols-3">
          {VIDEO_VOICE_LAUNCHERS.map((item) => (
            <div key={item.id} className="studio-subcard flex flex-col justify-between gap-3 p-3.5 text-xs">
              <div>
                <div className="font-semibold text-brand-foreground">{item.name}</div>
                <p className="mt-1 text-[11px] text-brand-muted">
                  {locale === "my" ? item.descMy : item.descEn}
                </p>
              </div>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => void copyAndOpen(item.id, item.template)}
                  className="studio-btn-secondary !px-2.5 !py-1 !text-[11px]"
                >
                  {copiedId === item.id ? "Copied!" : "Copy Template"}
                </button>
                <a
                  href={item.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="studio-btn-primary !px-2.5 !py-1 !text-[11px]"
                >
                  Open ↗
                </a>
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}

/**
 * Compact inline Web AI quick-launcher strip for embedding inside
 * Manual Studio / Script Step / Voiceover Studio without switching pages.
 */
export function WebAiQuickLinks({
  mode,
  textToCopy,
}: {
  mode: "script" | "voice" | "video";
  textToCopy?: string;
}) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  async function handleCopyOpen(key: string, url: string, fallbackPrompt: string) {
    const payload = textToCopy?.trim() || fallbackPrompt;
    try {
      await navigator.clipboard.writeText(payload);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 2200);
    } catch {
      // ignore clipboard errors
    }
    if (typeof window !== "undefined") {
      window.open(url, "_blank", "noopener,noreferrer");
    }
  }

  if (mode === "script") {
    const defaultPrompt =
      "Rewrite this movie transcript into an engaging, natural Burmese movie recap narration with short punchy sentences.";
    return (
      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
        <button
          type="button"
          onClick={() => void handleCopyOpen("gemini", "https://gemini.google.com/app", defaultPrompt)}
          className="rounded-lg border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-2.5 py-1 font-semibold text-[var(--alice-link)] transition hover:bg-[var(--alice-primary)]/25"
        >
          {copiedKey === "gemini" ? "Copied! Opening…" : "Copy → Gemini ↗"}
        </button>
        <button
          type="button"
          onClick={() => void handleCopyOpen("chatgpt", "https://chatgpt.com", defaultPrompt)}
          className="rounded-lg border border-white/15 bg-white/5 px-2.5 py-1 font-medium text-brand-foreground transition hover:border-white/30"
        >
          {copiedKey === "chatgpt" ? "Copied! Opening…" : "Copy → ChatGPT ↗"}
        </button>
      </div>
    );
  }

  if (mode === "voice") {
    return (
      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
        <button
          type="button"
          onClick={() =>
            void handleCopyOpen(
              "fish",
              "https://fish.audio",
              "[warm, storytelling tone, 1.05x pace] ဇာတ်လမ်းအစမှာတော့...",
            )
          }
          className="rounded-lg border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-2.5 py-1 font-semibold text-[var(--alice-link)] transition hover:bg-[var(--alice-primary)]/25"
        >
          {copiedKey === "fish" ? "Copied! Opening…" : "Copy → Fish Audio ↗"}
        </button>
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
      <a
        href="https://www.vidu.com"
        target="_blank"
        rel="noopener noreferrer"
        className="rounded-lg border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-2.5 py-1 font-semibold text-[var(--alice-link)] transition hover:bg-[var(--alice-primary)]/25"
      >
        Vidu AI ↗
      </a>
      <a
        href="https://vids.google.com"
        target="_blank"
        rel="noopener noreferrer"
        className="rounded-lg border border-white/15 bg-white/5 px-2.5 py-1 font-medium text-brand-foreground transition hover:border-white/30"
      >
        Google Vids ↗
      </a>
    </div>
  );
}
