"use client";

import type { Locale } from "@alice/core/i18n";
import type { CastVoiceSlot } from "@alice/core/look";
import { findCastVoiceSlot } from "@alice/core/look";
import { estimateSpeechDurationSeconds, resolveDubbingTimingBadge, toggleDubbingCueGender, type DubbingCue } from "@alice/core/pipeline";
import { translate } from "@/lib/i18n";
import { formatPartTimecode } from "@/lib/part-review";

export function SmartDubbingEditor({
  locale,
  lang,
  cues,
  slots,
  speechRate,
  partSpeechRates = {},
  onSpeechRateChange,
  onCuesChange,
  onSlotsChange,
  onPreview,
  previewingId,
  loadingId,
}: {
  locale: Locale;
  lang: "my" | "en";
  cues: DubbingCue[];
  slots: CastVoiceSlot[];
  speechRate: number;
  partSpeechRates?: Record<string, number>;
  onSpeechRateChange?: (cueIndex: number, rate: number) => void;
  onCuesChange: (next: DubbingCue[]) => void;
  onSlotsChange: (next: CastVoiceSlot[]) => void;
  onPreview: (cue: DubbingCue, slot: CastVoiceSlot) => void;
  previewingId?: string | null;
  loadingId?: string | null;
}) {
  const t = (key: string, vars?: Record<string, string | number>) => translate(locale, key, vars);
  const selectedSlot = (cue: DubbingCue) => findCastVoiceSlot(slots, cue.castVoiceId, cue.speaker === "FEMALE" ? "female" : cue.speaker === "NARRATOR" ? "narrator" : "male") ?? slots[0]!;
  const lines = cues.map((cue) => {
    const slot = selectedSlot(cue);
    const rate = Math.max(0.75, Math.min(1.75, (partSpeechRates[String(cue.index)] ?? speechRate) + slot.rateOffset));
    const speechSeconds = estimateSpeechDurationSeconds(cue.translatedText, lang, rate);
    const badge = resolveDubbingTimingBadge(Math.max(0.1, cue.end - cue.start), speechSeconds);
    return { cue, slot, badge };
  });
  const maleCount = lines.filter(({ slot }) => slot.gender === "male").length;
  const femaleCount = lines.length - maleCount;
  const fitsCount = lines.filter(({ badge }) => badge.kind === "fits").length;
  const slowCount = lines.length - fitsCount;

  function updateCue(index: number, patch: Partial<DubbingCue>) {
    onCuesChange(cues.map((cue) => cue.index === index ? { ...cue, ...patch } : cue));
  }

  function chooseGender(cue: DubbingCue) {
    const nextCue = toggleDubbingCueGender(cue, slots);
    if (nextCue.castVoiceId) {
      onSlotsChange(slots.map((entry) => entry.id === nextCue.castVoiceId ? { ...entry, enabled: true } : entry));
    }
    updateCue(cue.index, nextCue);
  }

  return (
    <section className="space-y-3" data-testid="smart-dubbing-editor">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-[var(--alice-primary)]/35 bg-[var(--alice-primary)]/10 px-3 py-2 text-xs" data-testid="dubbing-summary">
        <strong className="text-brand-foreground">{t("studio.cast.summaryLines", { count: lines.length })}</strong>
        <span className="text-brand-muted">👨 {t("studio.cast.summaryMale", { count: maleCount })}</span>
        <span className="text-brand-muted">👧 {t("studio.cast.summaryFemale", { count: femaleCount })}</span>
        <span className="text-emerald-300">✓ {t("studio.cast.summaryFits", { count: fitsCount })}</span>
        <span className="text-amber-200">🐢 {t("studio.cast.summarySlow", { count: slowCount })}</span>
      </div>
      <div className="max-h-[30rem] space-y-2.5 overflow-y-auto pr-1">
        {lines.map(({ cue, slot, badge }, lineIndex) => {
          const selected = slot.id;
          const previewId = `dub-line-${cue.index}`;
          const voiceBusy = loadingId === previewId;
          const playing = previewingId === previewId;
          return (
            <article key={`${cue.index}-${cue.start}`} className="studio-subcard space-y-2.5 p-3" data-testid="dubbing-line">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <strong className="text-[var(--alice-link)]">{t("studio.cast.lineTime", { index: String(lineIndex + 1).padStart(2, "0"), start: formatPartTimecode(cue.start), end: formatPartTimecode(cue.end) })}</strong>
                  {badge.kind === "fits" ? (
                    <span className="rounded-full border border-emerald-400/40 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-300" data-testid="dubbing-fit-badge">✓ {t("studio.cast.timingFits")}</span>
                  ) : (
                    <span className="rounded-full border border-amber-400/40 bg-amber-500/10 px-2 py-0.5 text-[10px] font-semibold text-amber-200" data-testid="dubbing-slow-badge">🐢 {t("studio.cast.timingSlow", { seconds: badge.overflowSeconds.toFixed(1) })}</span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button type="button" onClick={() => chooseGender(cue)} aria-label={t("studio.cast.toggleGender")} className="min-h-8 rounded-lg border border-[var(--alice-primary)]/45 bg-[var(--alice-primary)]/15 px-2.5 text-xs font-semibold text-brand-foreground" data-testid="dubbing-gender-toggle">
                    {cue.speaker === "FEMALE" ? "👧" : cue.speaker === "NARRATOR" ? "🎙" : "👨"}
                  </button>
                  <label className="sr-only" htmlFor={`cast-select-${cue.index}`}>{t("studio.cast.selectVoice")}</label>
                  <select id={`cast-select-${cue.index}`} value={selected} onChange={(event) => {
                    const chosen = slots.find((entry) => entry.id === event.target.value);
                    if (!chosen) return;
                    if (!chosen.enabled) onSlotsChange(slots.map((entry) => entry.id === chosen.id ? { ...entry, enabled: true } : entry));
                    updateCue(cue.index, {
                      castVoiceId: chosen.id,
                      speaker: chosen.gender === "male" ? "MALE" : chosen.gender === "female" ? "FEMALE" : "NARRATOR",
                    });
                  }} className="studio-input !min-h-8 !w-auto !py-1 text-[11px]" data-testid="dubbing-cast-select">
                    {slots.map((entry) => <option key={entry.id} value={entry.id}>{entry.id.toUpperCase().replace("_", " ")} · {entry.label}</option>)}
                  </select>
                  <select aria-label={`Part speech speed ${lineIndex + 1}`} data-testid="part-speech-rate" value={partSpeechRates[String(cue.index)] ?? speechRate} disabled={voiceBusy} onChange={(event) => onSpeechRateChange?.(cue.index, Number(event.target.value))} className="studio-input !min-h-8 !w-[5.5rem] !px-2 !py-1 text-[11px]">{[0.85, 0.95, 1, 1.1, 1.2, 1.3].map((rate) => <option key={rate} value={rate}>{rate.toFixed(2)}×</option>)}</select>
                  <button type="button" onClick={() => onPreview(cue, slot)} disabled={!cue.translatedText.trim() || voiceBusy} className="min-h-8 rounded-lg border border-white/15 px-2.5 text-[11px] font-medium text-brand-foreground hover:border-[var(--alice-primary)]/50 disabled:opacity-45" data-testid="dubbing-line-preview">{voiceBusy ? t("studio.cast.loading") : playing ? t("studio.cast.playing") : `▶ ${t("studio.cast.previewShort")}`}</button>
                </div>
              </div>
              <div className="grid gap-2 sm:grid-cols-2">
                <div className="rounded-lg border border-white/10 bg-black/15 p-2">
                  <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-brand-muted">{t("studio.cast.originalLine")}</p>
                  <p className="whitespace-pre-wrap text-xs leading-relaxed text-brand-foreground">{cue.originalText}</p>
                </div>
                <label className="block space-y-1 text-[10px] font-semibold uppercase tracking-wide text-brand-muted">
                  <span>{t("studio.cast.dubbingLine")}</span>
                  <textarea rows={2} value={cue.translatedText} onChange={(event) => updateCue(cue.index, { translatedText: event.target.value })} className="studio-input !py-2 text-xs font-normal normal-case leading-relaxed" data-testid="dubbing-line-text" />
                </label>
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}
