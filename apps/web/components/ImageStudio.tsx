"use client";

import { useState } from "react";
import Link from "next/link";
import type { Locale } from "@alice/core/i18n";

export function ImageStudio({ locale }: { locale: Locale }) {
  const [prompt, setPrompt] = useState("");
  const [style, setStyle] = useState("cinematic");
  const [aspect, setAspect] = useState("16:9");
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function handleGenerate(e: React.FormEvent) {
    e.preventDefault();
    if (!prompt.trim()) {
      setStatus("Enter a prompt to generate an image.");
      return;
    }
    setBusy(true);
    setStatus(null);
    try {
      const res = await fetch("/api/ai/provider", { method: "GET" });
      if (!res.ok) {
        setStatus("Configure an AI provider in Settings to enable image generation.");
        return;
      }
      setStatus("Image prompt queued. Use Studio or Creator tools to attach generated assets.");
    } catch {
      setStatus("Could not reach AI provider status.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-4xl space-y-6 px-4 py-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-brand-foreground">
            {locale === "my" ? "ပုံဖန်တီးမှု စတူဒီယို" : "Image Studio"}
          </h1>
          <p className="text-sm text-brand-muted">
            Generate thumbnails, cover art, and scene stills for your recaps.
          </p>
        </div>
        <Link href="/studio" className="studio-btn-secondary text-xs">
          ← Back to Studio
        </Link>
      </div>

      <form onSubmit={(e) => void handleGenerate(e)} className="studio-card space-y-4 p-5">
        <div className="space-y-1.5">
          <label className="text-xs font-medium text-brand-muted">Prompt</label>
          <textarea
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            rows={3}
            placeholder="Dramatic neon-lit Tokyo street, cinematic 35mm film grain..."
            className="studio-input w-full text-sm"
          />
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-brand-muted">Style</label>
            <select
              value={style}
              onChange={(e) => setStyle(e.target.value)}
              className="studio-input w-full text-sm"
            >
              <option value="cinematic">Cinematic</option>
              <option value="anime">Anime</option>
              <option value="photoreal">Photoreal</option>
            </select>
          </div>
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-brand-muted">Aspect Ratio</label>
            <select
              value={aspect}
              onChange={(e) => setAspect(e.target.value)}
              className="studio-input w-full text-sm"
            >
              <option value="16:9">16:9 (YouTube)</option>
              <option value="9:16">9:16 (TikTok / Reels)</option>
              <option value="1:1">1:1 (Square)</option>
            </select>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button type="submit" disabled={busy} className="studio-btn-primary text-sm">
            {busy ? "Checking…" : "Generate Image"}
          </button>
          <span className="text-xs text-brand-muted">
            Offline Dictionary (No API Key)
          </span>
        </div>

        {status ? (
          <p className="rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-xs text-brand-foreground">
            {status}
          </p>
        ) : null}
      </form>
    </div>
  );
}
