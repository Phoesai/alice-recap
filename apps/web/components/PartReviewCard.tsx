"use client";

import type { ReactNode } from "react";
import type { Locale } from "@alice/core/i18n";
import { estimateSpeechDurationSeconds, PART_SPEECH_RATE_OPTIONS } from "@alice/core/pipeline";
import { dictionary, translate } from "@/lib/i18n";
import { formatPartTimecode, getPartSpeedBadge } from "@/lib/part-review";
import { IconPlay } from "./Icons";

export function PartReviewCard({
  locale,
  index,
  start,
  end,
  text,
  lang,
  speechRate,
  audioDuration,
  playing,
  loading,
  onTextChange,
  onListen,
  onRegenerate,
  onSpeechRateChange,
  leading,
}: {
  locale: Locale;
  index: number;
  start: number;
  end: number;
  text: string;
  lang: string;
  speechRate: number;
  audioDuration?: number;
  playing: boolean;
  loading: boolean;
  onTextChange: (text: string) => void;
  onListen: () => void;
  onRegenerate: () => void;
  onSpeechRateChange: (rate: number) => void;
  leading?: ReactNode;
}) {
  const t = dictionary(locale);
  const clipDuration = Math.max(0.1, end - start);
  const estimate = Math.max(0.1, estimateSpeechDurationSeconds(text, lang, speechRate));
  const badge = getPartSpeedBadge(clipDuration, audioDuration ?? estimate);
  const badgeText = badge.kind === "synced"
    ? t["studio.sync.synced"]
    : badge.kind === "fast"
      ? translate(locale, "studio.sync.fast", { rate: badge.rate.toFixed(2) })
      : translate(locale, "studio.sync.freeze", { seconds: badge.extraSeconds.toFixed(1) });
  const badgeClass = badge.kind === "synced"
    ? "border-emerald-400/35 bg-emerald-500/15 text-emerald-300"
    : badge.kind === "fast"
      ? "border-amber-400/40 bg-amber-500/15 text-amber-200"
      : "border-rose-400/40 bg-rose-500/15 text-rose-200";
  return (
    <article data-testid="part-review-card" className="studio-subcard space-y-2 p-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2 text-brand-muted">
        <div className="flex flex-wrap items-center gap-2">
          {leading}
          <span className="font-semibold text-[var(--alice-link)]">
            {translate(locale, "studio.reviewPartLabel", {
              index: String(index).padStart(2, "0"),
              start: formatPartTimecode(start),
              end: formatPartTimecode(end),
            })}
          </span>
          <span className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${badgeClass}`} data-testid={`part-speed-${badge.kind}`}>
            {badgeText}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <label className="flex min-h-8 items-center gap-1.5 text-[11px] text-brand-muted">
            <span>{locale === "my" ? "အသံနှုန်း" : "Speech speed"}</span>
            <select
              aria-label={`${locale === "my" ? "အပိုင်းအသံနှုန်း" : "Part speech speed"} ${index}`}
              data-testid="part-speech-rate"
              value={speechRate}
              disabled={loading}
              onChange={(event) => onSpeechRateChange(Number(event.target.value))}
              className="studio-input !min-h-8 !w-[5.5rem] !px-2 !py-1 text-[11px]"
            >
              {PART_SPEECH_RATE_OPTIONS.map((rate) => (
                <option key={rate} value={rate}>{rate.toFixed(2)}×</option>
              ))}
            </select>
          </label>
          <button type="button" data-testid="part-listen-btn" disabled={!text.trim() || loading} onClick={onListen} className={`inline-flex min-h-8 items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition disabled:opacity-45 ${playing ? "border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 text-[var(--alice-link)]" : "border-white/15 bg-black/40 text-brand-muted hover:border-[var(--alice-primary)]/40 hover:text-brand-foreground"}`}>
            <IconPlay className="h-3 w-3 text-[var(--alice-link)]" />
            {loading ? t["studio.cueAudioLoading"] : playing ? t["studio.playingCueAudio"] : t["studio.partListen"]}
          </button>
          <button type="button" data-testid="part-regenerate-btn" disabled={!text.trim() || loading} onClick={onRegenerate} className="min-h-8 rounded-lg border border-[var(--alice-primary)]/40 px-2 py-1 text-[11px] font-medium text-[var(--alice-link)] transition hover:bg-[var(--alice-primary)]/15 disabled:opacity-45">
            {t["studio.partRegenerate"]}
          </button>
        </div>
      </div>
      <textarea aria-label={t["studio.reviewPartLabel"].replace("{index}", String(index).padStart(2, "0")).replace("{start}", formatPartTimecode(start)).replace("{end}", formatPartTimecode(end))} rows={2} value={text} onChange={(e) => onTextChange(e.target.value)} className="studio-input !py-1.5 text-xs leading-relaxed" />
    </article>
  );
}
