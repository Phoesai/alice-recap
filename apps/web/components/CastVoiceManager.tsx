"use client";

import type { Locale } from "@alice/core/i18n";
import { CAST_VOICE_SLOT_IDS, type CastGender, type CastVoiceSlot } from "@alice/core/look";
import { translate } from "@/lib/i18n";

const VOICE_MODELS = {
  my: {
    male: [{ id: "my-MM-ThihaNeural", label: "Thiha · Burmese Male" }],
    female: [{ id: "my-MM-NilarNeural", label: "Nilar · Burmese Female" }],
    narrator: [
      { id: "my-MM-ThihaNeural", label: "Thiha · Burmese Male" },
      { id: "my-MM-NilarNeural", label: "Nilar · Burmese Female" },
    ],
  },
  en: {
    male: [{ id: "en-US-GuyNeural", label: "Guy · English Male" }],
    female: [{ id: "en-US-JennyNeural", label: "Jenny · English Female" }],
    narrator: [
      { id: "en-US-GuyNeural", label: "Guy · English Male" },
      { id: "en-US-JennyNeural", label: "Jenny · English Female" },
    ],
  },
} as const;

export function CastVoiceManager({
  locale,
  lang,
  slots,
  onChange,
  onPreview,
  previewingId,
  loadingId,
}: {
  locale: Locale;
  lang: "my" | "en";
  slots: CastVoiceSlot[];
  onChange: (next: CastVoiceSlot[]) => void;
  onPreview: (slot: CastVoiceSlot) => void;
  previewingId?: string | null;
  loadingId?: string | null;
}) {
  const t = (key: string, vars?: Record<string, string | number>) => translate(locale, key, vars);
  const enabledCount = slots.filter((slot) => slot.enabled).length;
  const patchSlot = (slot: CastVoiceSlot, patch: Partial<CastVoiceSlot>) =>
    onChange(slots.map((item) => item.id === slot.id ? { ...item, ...patch } : item));
  const modelKey = lang === "en" ? "voiceIdEn" : "voiceIdMy";

  return (
    <section className="studio-subcard space-y-3 p-4" data-testid="cast-voice-manager">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-brand-foreground">{t("studio.cast.title")}</h3>
          <p className="mt-0.5 text-xs text-brand-muted">{t("studio.cast.description")}</p>
        </div>
        <span className="rounded-full border border-white/15 px-2.5 py-1 text-[11px] text-brand-muted" data-testid="cast-enabled-count">
          {t("studio.cast.count", { count: enabledCount, max: CAST_VOICE_SLOT_IDS.length })}
        </span>
      </div>
      <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
        {slots.map((slot) => {
          const options = VOICE_MODELS[lang][slot.gender];
          const voiceValue = slot[modelKey];
          const availableOptions = options.some((option) => option.id === voiceValue)
            ? options
            : [...options, { id: voiceValue, label: voiceValue }];
          const busy = loadingId === slot.id;
          const playing = previewingId === slot.id;
          return (
            <article key={slot.id} className={`rounded-xl border p-3 ${slot.enabled ? "border-[var(--alice-primary)]/40 bg-black/20" : "border-white/10 bg-black/10"}`} data-testid={`cast-slot-${slot.id}`}>
              <div className="flex items-start gap-2">
                <label className="flex min-w-0 flex-1 items-center gap-2 text-xs font-semibold text-brand-foreground">
                  <input type="checkbox" checked={slot.enabled} onChange={(event) => patchSlot(slot, { enabled: event.target.checked })} aria-label={t("studio.cast.enableSlot", { name: slot.label })} />
                  <span className="truncate">{slot.id.toUpperCase().replace("_", " ")}</span>
                </label>
                <button type="button" onClick={() => onPreview(slot)} disabled={busy || !slot.enabled} aria-label={t("studio.cast.preview", { name: slot.label })} className="min-h-8 rounded-lg border border-[var(--alice-primary)]/40 px-2.5 text-xs font-semibold text-[var(--alice-link)] transition hover:bg-[var(--alice-primary)]/15 disabled:opacity-40">
                  {busy ? t("studio.cast.loading") : playing ? t("studio.cast.playing") : t("studio.cast.previewShort")}
                </button>
              </div>
              {slot.enabled ? (
                <div className="mt-2.5 space-y-2">
                  <label className="block space-y-1 text-[11px] text-brand-muted">
                    <span>{t("studio.cast.name")}</span>
                    <input value={slot.label} maxLength={80} onChange={(event) => patchSlot(slot, { label: event.target.value })} className="studio-input !py-1.5 text-xs" />
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="block space-y-1 text-[11px] text-brand-muted">
                      <span>{t("studio.cast.gender")}</span>
                      <select value={slot.gender} onChange={(event) => {
                        const gender = event.target.value as CastGender;
                        const nextModel = VOICE_MODELS[lang][gender][0]?.id ?? voiceValue;
                        patchSlot(slot, { gender, [modelKey]: nextModel });
                      }} className="studio-input !py-1.5 text-xs">
                        <option value="male">👨 {t("studio.cast.male")}</option>
                        <option value="female">👧 {t("studio.cast.female")}</option>
                        <option value="narrator">🎙 {t("studio.cast.narrator")}</option>
                      </select>
                    </label>
                    <label className="block space-y-1 text-[11px] text-brand-muted">
                      <span>{t("studio.cast.voiceModel")}</span>
                      <select value={voiceValue} onChange={(event) => patchSlot(slot, { [modelKey]: event.target.value })} className="studio-input !py-1.5 text-xs">
                        {availableOptions.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
                      </select>
                    </label>
                  </div>
                  <p className="text-[10px] text-brand-muted">{t("studio.cast.characterOffsets", { pitch: slot.pitchOffset > 0 ? `+${slot.pitchOffset}` : slot.pitchOffset, rate: slot.rateOffset > 0 ? `+${slot.rateOffset.toFixed(2)}` : slot.rateOffset.toFixed(2) })}</p>
                </div>
              ) : (
                <p className="mt-1 text-[11px] text-brand-muted">{slot.label}</p>
              )}
            </article>
          );
        })}
      </div>
      <button type="button" disabled={enabledCount >= CAST_VOICE_SLOT_IDS.length} onClick={() => {
        const next = slots.find((slot) => !slot.enabled);
        if (next) patchSlot(next, { enabled: true });
      }} className="studio-btn-secondary !py-1.5 !text-xs disabled:opacity-45" data-testid="cast-add-slot">
        {t("studio.cast.addSlot")}
      </button>
    </section>
  );
}
