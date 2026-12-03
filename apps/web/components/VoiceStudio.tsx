"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type { Locale } from "@alice/core/i18n";
import { VOICE_GENRES, type VoiceGenre } from "@alice/core/look";
import {
  SPEECH_SPEED_PRESETS,
  VOICES_CATALOG,
  type VoiceItem,
} from "@alice/core/render";
import { apiFetch, ensureCsrfToken } from "@/lib/client-api";
import { dictionary } from "@/lib/i18n";
import { getToolById, recordRecentTool } from "@/lib/tool-registry";
import {
  buildVoicePreviewPayload,
  clampCuePreviewText,
  requestVoicePreviewBlob,
  VOICE_CUE_MAX_CHARS,
} from "@/lib/voice-preview";
import {
  IconAlert,
  IconCheck,
  IconExternalLink,
  IconMic,
  IconPlay,
  IconSparkles,
} from "./Icons";

export { VOICE_CUE_MAX_CHARS, clampCuePreviewText, buildVoicePreviewPayload };

export interface VoiceProfileEntry {
  id: string;
  name: string;
  gender: "MALE" | "FEMALE" | "NEUTRAL";
  provider: "edge" | "elevenlabs" | "fish-audio" | "custom";
  externalVoiceId: string;
  sampleAudioUrl?: string | null;
}

export interface VoiceAuditionCue {
  id: string;
  text: string;
}

export const DEFAULT_VOICE_AUDITION_CUES: Record<"my" | "en", VoiceAuditionCue[]> = {
  my: [
    { id: "cue-1", text: "မင်္ဂလာပါ — Yangon ညရဲ့ ဇာတ်လမ်းကို အတူကြည့်ရအောင်။" },
    { id: "cue-2", text: "Mg Mg က တံခါးဖွင့်လိုက်တဲ့အခါ အားလုံး ငြိမ်သက်သွားတယ်။" },
  ],
  en: [
    { id: "cue-1", text: "Tonight in Yangon, Mg Mg opens the hidden studio door." },
    { id: "cue-2", text: "Check pacing and tone on one crisp line before rendering." },
  ],
};

export function VoiceStudio({ locale }: { locale: Locale }) {
  const t = dictionary(locale);
  const voicesTool = useMemo(() => getToolById("voices"), []);

  const [lang, setLang] = useState<"my" | "en">(locale === "en" ? "en" : "my");
  const [builtinVoices, setBuiltinVoices] = useState<readonly VoiceItem[]>(VOICES_CATALOG);
  const [voiceProfiles, setVoiceProfiles] = useState<VoiceProfileEntry[]>([]);
  const [selectedVoiceId, setSelectedVoiceId] = useState<string>(
    locale === "en" ? "en-jenny" : "my-nilar",
  );
  const [voiceGenre, setVoiceGenre] = useState<VoiceGenre>("auto");
  const [speechRate, setSpeechRate] = useState<number>(1);

  const [sampleText, setSampleText] = useState<string>(
    locale === "en"
      ? DEFAULT_VOICE_AUDITION_CUES.en[0]!.text
      : DEFAULT_VOICE_AUDITION_CUES.my[0]!.text,
  );
  const [cues, setCues] = useState<VoiceAuditionCue[]>(() =>
    locale === "en"
      ? [...DEFAULT_VOICE_AUDITION_CUES.en]
      : [...DEFAULT_VOICE_AUDITION_CUES.my],
  );

  const [playingId, setPlayingId] = useState<string | null>(null);
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [infoText, setInfoText] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioUrlRef = useRef<string | null>(null);

  const [cloneName, setCloneName] = useState("");
  const [cloneGender, setCloneGender] = useState<"MALE" | "FEMALE" | "NEUTRAL">("FEMALE");
  const [cloneProvider, setCloneProvider] = useState<"edge" | "elevenlabs" | "fish-audio" | "custom">("edge");
  const [cloneExternalId, setCloneExternalId] = useState("");
  const [cloneSaving, setCloneSaving] = useState(false);

  const filteredBuiltinVoices = useMemo(
    () => builtinVoices.filter((v) => v.lang === lang),
    [builtinVoices, lang],
  );

  useEffect(() => {
    recordRecentTool("voices");
    void apiFetch<{
      voices: VoiceItem[];
      voiceProfiles: VoiceProfileEntry[];
    }>("/api/voices").then((res) => {
      if (!res.ok) return;
      if (Array.isArray(res.data.voices) && res.data.voices.length > 0) {
        setBuiltinVoices(res.data.voices);
      }
      if (Array.isArray(res.data.voiceProfiles)) {
        setVoiceProfiles(res.data.voiceProfiles);
      }
    });

    return () => {
      audioRef.current?.pause();
      audioRef.current = null;
      if (audioUrlRef.current) {
        URL.revokeObjectURL(audioUrlRef.current);
        audioUrlRef.current = null;
      }
    };
  }, []);

  function stopPlayback() {
    audioRef.current?.pause();
    audioRef.current = null;
    setPlayingId(null);
  }

  function handleLanguageSwitch(nextLang: "my" | "en") {
    stopPlayback();
    setLang(nextLang);
    const matchingBuiltin = builtinVoices.find((v) => v.lang === nextLang);
    if (matchingBuiltin) {
      setSelectedVoiceId(matchingBuiltin.id);
    }
    setSampleText(DEFAULT_VOICE_AUDITION_CUES[nextLang][0]!.text);
  }

  async function auditionSingleLine(targetId: string, rawLine: string) {
    if (playingId === targetId) {
      stopPlayback();
      return;
    }
    const clamped = clampCuePreviewText(rawLine, VOICE_CUE_MAX_CHARS);
    if (!clamped) return;

    stopPlayback();
    setErrorText(null);
    setInfoText(null);
    setLoadingId(targetId);

    try {
      const csrf = await ensureCsrfToken();
      const result = await requestVoicePreviewBlob({
        csrfToken: csrf,
        payload: {
          voiceId: selectedVoiceId,
          lang,
          text: clamped,
          speechRate,
          voiceGenre,
        },
      });

      if (!result.ok) {
        if (result.code === "AUTH_REQUIRED") {
          setErrorText(t["voices.authHint"]);
        } else {
          setErrorText(result.error || t["studio.voicePreviewError"]);
        }
        return;
      }

      if (audioUrlRef.current) {
        URL.revokeObjectURL(audioUrlRef.current);
      }
      const nextUrl = URL.createObjectURL(result.blob);
      audioUrlRef.current = nextUrl;
      setAudioUrl(nextUrl);

      const audio = new Audio(nextUrl);
      audio.onended = () => setPlayingId(null);
      audio.onerror = () => {
        setPlayingId(null);
        setErrorText(t["studio.voicePreviewError"]);
      };
      audioRef.current = audio;
      setPlayingId(targetId);
      await audio.play().catch(() => {
        setPlayingId(null);
        setErrorText(t["studio.voicePreviewError"]);
      });
    } catch {
      setErrorText(t["studio.voicePreviewError"]);
    } finally {
      setLoadingId(null);
    }
  }

  async function handleSaveVoiceProfile(e: FormEvent) {
    e.preventDefault();
    const name = cloneName.trim();
    const externalVoiceId = cloneExternalId.trim();
    if (!name || !externalVoiceId) return;

    setCloneSaving(true);
    setErrorText(null);
    setInfoText(null);
    const res = await apiFetch<{ voiceProfile: VoiceProfileEntry }>("/api/voices/profiles", {
      method: "POST",
      body: JSON.stringify({
        name,
        gender: cloneGender,
        provider: cloneProvider,
        externalVoiceId,
      }),
    });
    setCloneSaving(false);

    if (!res.ok) {
      setErrorText(
        res.status === 401 ? t["voices.authHint"] : res.error.error || t.errors.INTERNAL,
      );
      return;
    }

    setVoiceProfiles((prev) => [res.data.voiceProfile, ...prev]);
    setSelectedVoiceId(res.data.voiceProfile.id);
    setCloneName("");
    setCloneExternalId("");
    setInfoText(t["voices.cloneSavedMsg"]);
  }

  const clampedSampleLength = clampCuePreviewText(sampleText, VOICE_CUE_MAX_CHARS).length;

  return (
    <div className="space-y-6">
      {/* Header */}
      <header className="studio-card flex flex-wrap items-start justify-between gap-4 p-6">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-[var(--alice-primary)]/15 text-[var(--alice-link)]">
              <IconMic className="h-4 w-4" />
            </span>
            <h1 className="text-xl font-bold text-brand-foreground">{t["voices.title"]}</h1>
            <span className="rounded-full border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-2.5 py-0.5 text-[11px] font-semibold text-[var(--alice-link)]">
              $0 · ~1s Audition
            </span>
          </div>
          <p className="max-w-2xl text-xs text-brand-muted">{t["voices.subtitle"]}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {(voicesTool?.nextSteps ?? []).map((stepLink) => (
            <Link
              key={stepLink.toolId}
              href={stepLink.href}
              className="studio-btn-secondary inline-flex items-center gap-1.5 !text-xs"
            >
              <span>{t[stepLink.i18nTitleKey as keyof typeof t] as string}</span>
              <IconExternalLink className="h-3.5 w-3.5" />
            </Link>
          ))}
        </div>
      </header>

      {errorText ? (
        <div className="flex items-center gap-2 rounded-xl border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-4 py-2.5 text-xs text-[var(--alice-link)]">
          <IconAlert className="h-4 w-4 shrink-0 text-[var(--alice-link)]" />
          <span>{errorText}</span>
        </div>
      ) : null}

      {infoText ? (
        <div className="flex items-center gap-2 rounded-xl border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-4 py-2.5 text-xs text-[var(--alice-link)]">
          <IconCheck className="h-4 w-4 shrink-0 text-[var(--alice-link)]" />
          <span>{infoText}</span>
        </div>
      ) : null}

      {/* Voice Calibration Bar */}
      <section className="studio-card grid gap-4 p-5 sm:grid-cols-2 lg:grid-cols-4">
        <label className="block space-y-1.5 text-xs">
          <span className="font-medium text-brand-muted">{t["voices.langLabel"]}</span>
          <select
            value={lang}
            onChange={(e) => handleLanguageSwitch(e.target.value as "my" | "en")}
            className="studio-input"
          >
            <option value="my">Burmese (my)</option>
            <option value="en">English (en)</option>
          </select>
        </label>

        <label className="block space-y-1.5 text-xs">
          <span className="font-medium text-brand-muted">{t["voices.voiceSelectLabel"]}</span>
          <select
            data-testid="voice-studio-select"
            value={selectedVoiceId}
            onChange={(e) => setSelectedVoiceId(e.target.value)}
            className="studio-input"
          >
            {voiceProfiles.length > 0 ? (
              <optgroup label={t["studio.voiceProfiles.savedGroup"]}>
                {voiceProfiles.map((vp) => (
                  <option key={vp.id} value={vp.id}>
                    ★ {vp.name} ({vp.gender} · {vp.provider})
                  </option>
                ))}
              </optgroup>
            ) : null}
            <optgroup label={t["studio.voiceProfiles.builtinGroup"]}>
              {(filteredBuiltinVoices.length > 0 ? filteredBuiltinVoices : builtinVoices).map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name} ({v.gender})
                </option>
              ))}
            </optgroup>
          </select>
        </label>

        <label className="block space-y-1.5 text-xs">
          <span className="font-medium text-brand-muted">{t["voices.genreLabel"]}</span>
          <select
            value={voiceGenre}
            onChange={(e) => setVoiceGenre(e.target.value as VoiceGenre)}
            className="studio-input"
          >
            {VOICE_GENRES.map((vg) => (
              <option key={vg} value={vg}>
                {vg === "horror"
                  ? t["studio.voiceGenreHorror"]
                  : vg === "romance"
                    ? t["studio.voiceGenreRomance"]
                    : vg === "action"
                      ? t["studio.voiceGenreAction"]
                      : vg === "mystery"
                        ? t["studio.voiceGenreMystery"]
                        : t["studio.voiceGenreAuto"]}
              </option>
            ))}
          </select>
        </label>

        <div className="space-y-1.5 text-xs">
          <div className="flex items-center justify-between">
            <span className="font-medium text-brand-muted">{t["voices.speedLabel"]}</span>
            <span className="font-mono text-[11px] tabular-nums text-[var(--alice-link)]">
              {speechRate.toFixed(2)}x
            </span>
          </div>
          <div className="flex flex-wrap gap-1">
            {SPEECH_SPEED_PRESETS.map((sp) => (
              <button
                key={sp.id}
                type="button"
                onClick={() => setSpeechRate(sp.rate)}
                className={`rounded-lg border px-2 py-1 text-[11px] font-medium transition ${
                  Math.abs(speechRate - sp.rate) < 0.03
                    ? "border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 text-brand-foreground"
                    : "border-white/15 bg-black/40 text-brand-muted hover:text-white"
                }`}
              >
                {sp.label}
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* Single-Line Sample Audition */}
      <section className="studio-card space-y-4 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-brand-foreground">{t["voices.sampleCardTitle"]}</h2>
            <p className="mt-0.5 text-xs text-brand-muted">{t["voices.sampleCardHint"]}</p>
          </div>
          <span
            className={`font-mono text-[11px] tabular-nums ${
              clampedSampleLength >= VOICE_CUE_MAX_CHARS ? "text-[var(--alice-link)]" : "text-brand-muted"
            }`}
          >
            {clampedSampleLength} / {VOICE_CUE_MAX_CHARS}
          </span>
        </div>

        <label className="block space-y-1.5 text-xs">
          <span className="font-medium text-brand-muted">{t["voices.sampleInputLabel"]}</span>
          <textarea
            rows={2}
            data-testid="voice-sample-input"
            maxLength={VOICE_CUE_MAX_CHARS}
            value={sampleText}
            onChange={(e) => setSampleText(e.target.value.slice(0, VOICE_CUE_MAX_CHARS))}
            placeholder={t["voices.sampleInputPlaceholder"]}
            className="studio-input text-sm leading-relaxed"
          />
        </label>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            data-testid="voice-play-sample-btn"
            disabled={!clampedSampleLength || Boolean(loadingId)}
            onClick={() => void auditionSingleLine("sample-main", sampleText)}
            className={`studio-btn-primary !text-xs disabled:opacity-45 ${
              playingId === "sample-main" ? "!bg-[var(--alice-primary)]/15" : ""
            }`}
          >
            <IconPlay className="h-3.5 w-3.5" />
            {loadingId === "sample-main"
              ? t["studio.cueAudioLoading"]
              : playingId === "sample-main"
                ? t["voices.stopSampleBtn"]
                : t["voices.playSampleBtn"]}
          </button>

          {audioUrl && !playingId ? (
            <audio controls src={audioUrl} className="h-8 max-w-xs" />
          ) : null}
        </div>
      </section>

      {/* Multi-Cue Script Quick Audition */}
      <section className="studio-card space-y-4 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-brand-foreground">{t["voices.cueListTitle"]}</h2>
            <p className="mt-0.5 text-xs text-brand-muted">{t["voices.cueListHint"]}</p>
          </div>
          <button
            type="button"
            onClick={() =>
              setCues((prev) => [
                ...prev,
                { id: `cue-${Date.now()}`, text: "" },
              ])
            }
            className="studio-btn-secondary !text-xs"
          >
            {t["voices.addCueBtn"]}
          </button>
        </div>

        <div className="space-y-2.5">
          {cues.map((cue, idx) => {
            const isPlaying = playingId === cue.id;
            const isLoading = loadingId === cue.id;
            return (
              <div key={cue.id} className="studio-subcard space-y-1.5 p-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2 text-brand-muted">
                  <span>
                    #{idx + 1} · {clampCuePreviewText(cue.text, VOICE_CUE_MAX_CHARS).length}/
                    {VOICE_CUE_MAX_CHARS}
                  </span>
                  <button
                    type="button"
                    data-testid="voice-cue-play-btn"
                    disabled={!cue.text.trim() || Boolean(loadingId)}
                    onClick={() => void auditionSingleLine(cue.id, cue.text)}
                    className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition disabled:opacity-45 ${
                      isPlaying
                        ? "border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 text-[var(--alice-link)]"
                        : "border-white/15 bg-black/40 text-brand-muted hover:border-[var(--alice-primary)]/40 hover:text-white"
                    }`}
                  >
                    <IconPlay className="h-3 w-3 text-[var(--alice-link)]" />
                    {isLoading
                      ? t["studio.cueAudioLoading"]
                      : isPlaying
                        ? t["studio.playingCueAudio"]
                        : t["studio.playCueAudio"]}
                  </button>
                </div>
                <textarea
                  rows={2}
                  maxLength={VOICE_CUE_MAX_CHARS}
                  value={cue.text}
                  onChange={(e) => {
                    const nextVal = e.target.value.slice(0, VOICE_CUE_MAX_CHARS);
                    setCues((prev) =>
                      prev.map((c) => (c.id === cue.id ? { ...c, text: nextVal } : c)),
                    );
                  }}
                  className="studio-input !py-1.5 text-xs leading-relaxed"
                />
              </div>
            );
          })}
        </div>
      </section>

      {/* Save Calibrated / Cloned Voice Profile */}
      <section className="studio-card space-y-4 p-5">
        <div className="flex items-center gap-2">
          <IconSparkles className="h-4 w-4 text-[var(--alice-link)]" />
          <h2 className="text-sm font-semibold text-brand-foreground">{t["voices.cloneSectionTitle"]}</h2>
        </div>

        <form onSubmit={handleSaveVoiceProfile} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="block space-y-1 text-xs">
            <span className="font-medium text-brand-muted">{t["voices.cloneNameLabel"]}</span>
            <input
              type="text"
              value={cloneName}
              onChange={(e) => setCloneName(e.target.value)}
              placeholder="My Recap Narrator"
              className="studio-input !py-1.5 text-xs"
            />
          </label>

          <label className="block space-y-1 text-xs">
            <span className="font-medium text-brand-muted">{t["voices.cloneGenderLabel"]}</span>
            <select
              value={cloneGender}
              onChange={(e) => setCloneGender(e.target.value as typeof cloneGender)}
              className="studio-input !py-1.5 text-xs"
            >
              <option value="FEMALE">FEMALE</option>
              <option value="MALE">MALE</option>
              <option value="NEUTRAL">NEUTRAL</option>
            </select>
          </label>

          <label className="block space-y-1 text-xs">
            <span className="font-medium text-brand-muted">{t["voices.cloneProviderLabel"]}</span>
            <select
              value={cloneProvider}
              onChange={(e) => setCloneProvider(e.target.value as typeof cloneProvider)}
              className="studio-input !py-1.5 text-xs"
            >
              <option value="edge">Edge TTS ($0)</option>
              <option value="elevenlabs">ElevenLabs</option>
              <option value="fish-audio">Fish Audio</option>
              <option value="custom">Custom</option>
            </select>
          </label>

          <label className="block space-y-1 text-xs">
            <span className="font-medium text-brand-muted">{t["voices.cloneExternalIdLabel"]}</span>
            <input
              type="text"
              value={cloneExternalId}
              onChange={(e) => setCloneExternalId(e.target.value)}
              placeholder="my-MM-NilarNeural"
              className="studio-input font-mono !py-1.5 text-xs"
            />
          </label>

          <div className="sm:col-span-2 lg:col-span-4">
            <button
              type="submit"
              disabled={cloneSaving || !cloneName.trim() || !cloneExternalId.trim()}
              className="studio-btn-secondary !text-xs disabled:opacity-45"
            >
              {cloneSaving ? t["common.loading"] : t["voices.cloneSaveBtn"]}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
