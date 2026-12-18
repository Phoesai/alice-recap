"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { Locale } from "@alice/core/i18n";
// Import the voiceover module directly instead of the `@alice/core` barrel.
// The barrel re-exports `passwords.ts` (node:crypto / node:util), which webpack
// cannot bundle into this client component.
import {
  MAX_VOICEOVER_CHARACTERS,
  VOICEOVER_VOICES,
  cleanBurmeseScript,
  countVoiceoverCharacters,
  getVoiceoverVoice,
  resolveVoiceoverEngineVoice,
  type VoiceoverLanguage,
  type VoiceoverStyle,
  type VoiceoverVoiceId,
} from "@alice/core/voiceover";
import { apiFetch, ensureCsrfToken } from "@/lib/client-api";
import { dictionary } from "@/lib/i18n";
import { requestVoicePreviewBlob } from "@/lib/voice-preview";
import { recordRecentTool } from "@/lib/tool-registry";
import { IconMic, IconSparkles } from "./Icons";

type MainTab = "voiceover" | "design";
type VoicePanelTab = "voice" | "setting" | "history";

type VoiceoverItem = {
  id: string;
  voiceId: VoiceoverVoiceId;
  voiceName: string;
  language: VoiceoverLanguage;
  style: VoiceoverStyle;
  rate: number;
  scriptPreview: string;
  createdAt: string;
  durationSeconds: number;
  chunkCount: number;
  contentType: "audio/mpeg" | "audio/wav";
  extension: "mp3" | "wav";
  audioUrl: string;
  downloadUrl: string;
  provider?: string;
};

const voiceStyles: VoiceoverStyle[] = ["warm", "dramatic", "comedic", "news"];
const voicePromptPresetKeys = [
  { id: "recap", label: "voiceover.presetMovieRecap", prompt: "voiceover.promptMovieRecap", style: "dramatic" as const },
  { id: "comedy", label: "voiceover.presetComedicStory", prompt: "voiceover.promptComedicStory", style: "comedic" as const },
  { id: "news", label: "voiceover.presetNewsRead", prompt: "voiceover.promptNewsRead", style: "news" as const },
];

export function VoiceoverStudio({ locale }: { locale: Locale }) {
  const t: Record<string, any> = dictionary(locale) as unknown as Record<string, any>;
  const [mainTab, setMainTab] = useState<MainTab>("voiceover");
  const [panelTab, setPanelTab] = useState<VoicePanelTab>("voice");
  const [script, setScript] = useState("");
  const [selectedVoiceId, setSelectedVoiceId] = useState<VoiceoverVoiceId>("my-yay-yint");
  const [voiceName, setVoiceName] = useState("ရဲရင့်");
  const [gender, setGender] = useState<"male" | "female">("male");
  const [language, setLanguage] = useState<VoiceoverLanguage>("my");
  const [style, setStyle] = useState<VoiceoverStyle>("warm");
  const [voicePrompt, setVoicePrompt] = useState("");
  const [rate, setRate] = useState(1);
  const [history, setHistory] = useState<VoiceoverItem[]>([]);
  const [generated, setGenerated] = useState<VoiceoverItem | null>(null);
  const [busy, setBusy] = useState(false);
  const [previewingId, setPreviewingId] = useState<VoiceoverVoiceId | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [noticeText, setNoticeText] = useState<string | null>(null);
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);
  const previewUrlRef = useRef<string | null>(null);

  const scriptCount = countVoiceoverCharacters(script);
  const selectedVoice = useMemo(() => getVoiceoverVoice(selectedVoiceId), [selectedVoiceId]);
  const maleVoices = VOICEOVER_VOICES.filter((voice) => voice.gender === "male");
  const femaleVoices = VOICEOVER_VOICES.filter((voice) => voice.gender === "female");

  useEffect(() => {
    recordRecentTool("voices");
    void apiFetch<{ history: VoiceoverItem[] }>("/api/tools/voiceover").then((result) => {
      if (result.ok && Array.isArray(result.data.history)) setHistory(result.data.history);
    });
    return () => {
      previewAudioRef.current?.pause();
      previewAudioRef.current = null;
      if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
    };
  }, []);

  function stopPreview() {
    previewAudioRef.current?.pause();
    previewAudioRef.current = null;
    setPreviewingId(null);
  }

  function chooseVoice(id: VoiceoverVoiceId) {
    const voice = getVoiceoverVoice(id);
    setSelectedVoiceId(id);
    setVoiceName(voice.name);
    setGender(voice.gender);
  }

  function setSafeScript(value: string) {
    const clipped = Array.from(value).slice(0, MAX_VOICEOVER_CHARACTERS).join("");
    setScript(clipped);
  }

  async function pasteScript() {
    setErrorText(null);
    setNoticeText(null);
    try {
      const pasted = await navigator.clipboard.readText();
      setSafeScript([script, pasted].filter(Boolean).join(script ? "\n" : ""));
      setNoticeText(t["voiceover.pasted"]);
    } catch {
      setErrorText(t["voiceover.pasteFailed"]);
    }
  }

  function cleanScript() {
    setSafeScript(cleanBurmeseScript(script));
    setNoticeText(t["voiceover.cleaned"]);
    setErrorText(null);
  }

  function autoDetectVoiceAndMood() {
    const raw = script.trim();
    if (!raw) {
      setErrorText(
        locale === "my"
          ? "အသံနှင့် Mood အလိုအလျောက်ရွေးရန် Script စာသား အရင်ထည့်ပေးပါ။"
          : "Enter a script first to auto-detect voice and mood.",
      );
      return;
    }
    const lower = raw.toLowerCase();
    const isBurmese = /[\u1000-\u109F]/.test(raw);
    const nextLang: VoiceoverLanguage = isBurmese ? "my" : "en";

    let nextStyle: VoiceoverStyle = "warm";
    let nextRate = 0.95;
    let nextVoice: VoiceoverVoiceId = nextLang === "my" ? "my-yay-yint" : "my-yay-yint";
    let moodLabel = locale === "my" ? "နွေးထွေး/ဇာတ်လမ်း (Warm)" : "Warm Storytelling";

    if (/သရဲ|ကြောက်|လျှို့ဝှက်|ညသန်းခေါင်|လူသတ်|အန္တရာယ်|သွေး|horror|ghost|murder|dark|mystery|secret|killer|dead/.test(lower)) {
      nextStyle = "dramatic";
      nextRate = 0.9;
      moodLabel = locale === "my" ? "ဒရာမာ/လျှို့ဝှက် (Dramatic)" : "Dramatic / Mystery";
    } else if (/ရယ်စရာ|ဟာသ|ပြုံး|ပျော်|funny|comedy|laugh|joke|hilarious/.test(lower)) {
      nextStyle = "comedic";
      nextRate = 1.1;
      moodLabel = locale === "my" ? "ဟာသ/ပျော်ရွှင် (Comedic)" : "Comedic / Upbeat";
    } else if (/သတင်း|အစီရင်ခံ|ကြေညာ|အချက်အလက်|news|report|update|breaking|analysis/.test(lower)) {
      nextStyle = "news";
      nextRate = 1.0;
      moodLabel = locale === "my" ? "သတင်း/တိကျ (News)" : "News / Informative";
    }

    if (/မိန်းကလေး|အမျိုးသမီး|အမေ|ညီမ|ချစ်သူမိန်းကလေး|she |her |girl |woman |mother /.test(lower) && femaleVoices.length > 0) {
      nextVoice = femaleVoices[0]!.id;
    } else if (maleVoices.length > 0) {
      nextVoice = maleVoices[0]!.id;
    }

    setLanguage(nextLang);
    setStyle(nextStyle);
    setRate(nextRate);
    chooseVoice(nextVoice);
    setErrorText(null);
    setNoticeText(
      locale === "my"
        ? `✨ Script ပေါ်မူတည်ပြီး Mood: ${moodLabel} · Speed: ${nextRate.toFixed(2)}x · Voice: ${getVoiceoverVoice(nextVoice).name} ရွေးပေးပြီးပါပြီ။`
        : `✨ Auto-selected Mood: ${moodLabel} · Speed: ${nextRate.toFixed(2)}x · Voice: ${getVoiceoverVoice(nextVoice).name}.`,
    );
  }

  function newScript() {
    stopPreview();
    setScript("");
    setGenerated(null);
    setErrorText(null);
    setNoticeText(null);
    setPanelTab("voice");
    setMainTab("voiceover");
  }

  async function previewVoice(id: VoiceoverVoiceId) {
    if (previewingId === id) {
      stopPreview();
      return;
    }
    stopPreview();
    setErrorText(null);
    setNoticeText(null);
    setPreviewingId(id);
    try {
      const csrfToken = await ensureCsrfToken();
      const engineVoice = resolveVoiceoverEngineVoice(id, language);
      const result = await requestVoicePreviewBlob({
        csrfToken,
        payload: {
          voiceId: engineVoice,
          lang: language,
          text: language === "my"
            ? "မင်္ဂလာပါ၊ ဇာတ်လမ်းရဲ့ အရေးကြီးတဲ့ အခိုက်အတန့်တွေကို အတူနားထောင်ကြရအောင်။"
            : "Welcome back. Let us listen to the key moments in this story.",
          speechRate: rate,
          voiceGenre: "auto",
        },
      });
      if (!result.ok) {
        setErrorText(result.error || t["voiceover.previewFailed"]);
        setPreviewingId(null);
        return;
      }
      if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
      const url = URL.createObjectURL(result.blob);
      previewUrlRef.current = url;
      const audio = new Audio(url);
      audio.onended = () => setPreviewingId(null);
      audio.onerror = () => {
        setPreviewingId(null);
        setErrorText(t["voiceover.previewFailed"]);
      };
      previewAudioRef.current = audio;
      await audio.play();
    } catch {
      setPreviewingId(null);
      setErrorText(t["voiceover.previewFailed"]);
    }
  }

  async function generateVoice() {
    setErrorText(null);
    setNoticeText(null);
    if (!script.trim()) {
      setErrorText(t["voiceover.scriptRequired"]);
      return;
    }
    if (scriptCount > MAX_VOICEOVER_CHARACTERS) {
      setErrorText(t["voiceover.characterLimit"]);
      return;
    }
    setBusy(true);
    const result = await apiFetch<{ voiceover: VoiceoverItem }>("/api/tools/voiceover", {
      method: "POST",
      body: JSON.stringify({
        script,
        voiceId: selectedVoiceId,
        language,
        rate,
        style,
      }),
    });
    setBusy(false);
    if (!result.ok) {
      setErrorText(result.error.error || t["voiceover.generateFailed"]);
      return;
    }
    setGenerated(result.data.voiceover);
    setHistory((current) => [result.data.voiceover, ...current.filter((item) => item.id !== result.data.voiceover.id)].slice(0, 20));
    setNoticeText(t["voiceover.generated"]);
  }

  async function copyPrompt(prompt: string) {
    try {
      await navigator.clipboard.writeText(prompt);
      setNoticeText(t["voiceover.copied"]);
      setErrorText(null);
    } catch {
      setErrorText(t["voiceover.copyFailed"]);
    }
  }

  function applyPromptPreset(prompt: string, presetStyle: VoiceoverStyle) {
    setVoicePrompt(prompt);
    setStyle(presetStyle);
    setNoticeText(t["voiceover.presetApplied"]);
    setErrorText(null);
  }

  function renderVoiceGroup(
    label: string,
    voices: typeof VOICEOVER_VOICES[number][],
  ) {
    return (
      <section className="space-y-2" aria-label={label}>
        <h3 className="text-xs font-semibold leading-relaxed text-[var(--alice-fg)]">{label}</h3>
        <div className="flex flex-wrap gap-2">
          {voices.map((voice) => {
            const active = selectedVoiceId === voice.id;
            return (
              <div
                key={voice.id}
                className={`inline-flex items-center gap-1 rounded-full border p-1 ${
                  active
                    ? "border-[var(--alice-primary)] bg-[var(--alice-primary)]/15"
                    : "border-[var(--alice-border)] bg-[var(--alice-card)]"
                }`}
              >
                <button
                  type="button"
                  aria-pressed={active}
                  onClick={() => chooseVoice(voice.id)}
                  className={`whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-medium leading-relaxed ${
                    active ? "text-[var(--alice-fg)] font-semibold" : "text-[var(--alice-fg)]"
                  }`}
                >
                  {voice.name}
                </button>
                <button
                  type="button"
                  aria-label={`${t["voiceover.preview"]} ${voice.name}`}
                  title={`${t["voiceover.preview"]} ${voice.name}`}
                  onClick={() => void previewVoice(voice.id)}
                  disabled={busy}
                  className="studio-btn-secondary !min-h-8 !min-w-8 !px-2 !py-1 text-xs whitespace-nowrap leading-relaxed disabled:opacity-50"
                >
                  {previewingId === voice.id ? "Ⅱ" : "▶"}
                </button>
              </div>
            );
          })}
        </div>
      </section>
    );
  }

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <header className="studio-card space-y-3 p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 items-start gap-3">
            <span className="hub-icon-tile flex h-10 w-10 shrink-0 items-center justify-center rounded-xl">
              <IconMic className="h-5 w-5" />
            </span>
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-lg font-bold leading-relaxed text-[var(--alice-fg)]">{t["voiceover.title"]}</h1>
                <span className="rounded-full border border-[var(--alice-border)] px-2.5 py-1 text-[10px] font-semibold leading-relaxed text-[var(--alice-muted)]">
                  {t["voiceover.badge"]}
                </span>
              </div>
              <p className="max-w-2xl text-xs leading-relaxed text-[var(--alice-muted)]">{t["voiceover.subtitle"]}</p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setMainTab("voiceover")}
              aria-pressed={mainTab === "voiceover"}
              className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl border px-3.5 py-2 text-xs font-semibold leading-relaxed transition ${
                mainTab === "voiceover"
                  ? "border-[var(--alice-primary)] bg-[var(--alice-primary)] text-white shadow-sm"
                  : "border-[var(--alice-border)] bg-[var(--alice-surface)] text-[var(--alice-fg)] hover:border-[var(--alice-primary)]/50"
              }`}
            >
              {t["voiceover.voiceoverTab"]}
            </button>
            <button
              type="button"
              onClick={() => setMainTab("design")}
              aria-pressed={mainTab === "design"}
              className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl border px-3.5 py-2 text-xs font-semibold leading-relaxed transition ${
                mainTab === "design"
                  ? "border-[var(--alice-primary)] bg-[var(--alice-primary)] text-white shadow-sm"
                  : "border-[var(--alice-border)] bg-[var(--alice-surface)] text-[var(--alice-fg)] hover:border-[var(--alice-primary)]/50"
              }`}
            >
              <IconSparkles className="h-3.5 w-3.5" />
              {t["voiceover.designTab"]}
            </button>
          </div>
        </div>
        {errorText ? <p role="alert" className="rounded-xl border border-[var(--alice-border)] p-3 text-xs leading-relaxed text-[var(--alice-fg)]">{errorText}</p> : null}
        {noticeText ? <p role="status" className="studio-subcard p-3 text-xs leading-relaxed">{noticeText}</p> : null}
      </header>

      {mainTab === "voiceover" ? (
        <>
          <section className="studio-card space-y-3 p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-sm font-semibold leading-relaxed text-[var(--alice-fg)]">{t["voiceover.scriptLabel"]}</h2>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={autoDetectVoiceAndMood}
                  className="studio-btn-primary !px-3 !py-1.5 text-xs whitespace-nowrap leading-relaxed"
                >
                  <IconSparkles className="h-3.5 w-3.5" />
                  <span>{locale === "my" ? "Auto Voice & Mood" : "Auto Voice & Mood"}</span>
                </button>
                <button type="button" onClick={() => void pasteScript()} className="studio-btn-secondary !px-3 !py-1.5 text-xs whitespace-nowrap leading-relaxed">{t["voiceover.paste"]}</button>
                <button type="button" onClick={cleanScript} className="studio-btn-secondary !px-3 !py-1.5 text-xs whitespace-nowrap leading-relaxed">{t["voiceover.clean"]}</button>
                <button type="button" onClick={newScript} className="studio-btn-secondary !px-3 !py-1.5 text-xs whitespace-nowrap leading-relaxed">{t["voiceover.new"]}</button>
              </div>
            </div>
            <textarea
              value={script}
              onChange={(event) => setSafeScript(event.target.value)}
              maxLength={MAX_VOICEOVER_CHARACTERS}
              placeholder={t["voiceover.scriptPlaceholder"]}
              aria-label={t["voiceover.scriptLabel"]}
              className="studio-input min-h-40 resize-y leading-relaxed"
            />
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs leading-relaxed text-[var(--alice-muted)]">
              <span>{t["voiceover.scriptHint"]}</span>
              <span aria-live="polite" className={scriptCount > MAX_VOICEOVER_CHARACTERS ? "text-[var(--alice-primary)]" : ""}>
                {scriptCount.toLocaleString(locale === "my" ? "my-MM" : "en-US")} / {MAX_VOICEOVER_CHARACTERS.toLocaleString(locale === "my" ? "my-MM" : "en-US")}
              </span>
            </div>
          </section>

          <section className="studio-card space-y-4 p-4">
            <div className="flex flex-wrap gap-2 border-b border-[var(--alice-border)] pb-2">
              {(["voice", "setting", "history"] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  aria-pressed={panelTab === tab}
                  onClick={() => setPanelTab(tab)}
                  className={`whitespace-nowrap border-b-2 px-3 py-1.5 text-xs font-semibold leading-relaxed transition ${panelTab === tab ? "border-[var(--alice-primary)] text-[var(--alice-primary)]" : "border-transparent text-[var(--alice-muted)]"}`}
                >
                  {t[`voiceover.subtab.${tab}`]}
                </button>
              ))}
            </div>

            {panelTab === "voice" ? (
              <div className="space-y-4">
                {renderVoiceGroup(t["voiceover.maleVoices"], maleVoices)}
                {renderVoiceGroup(t["voiceover.femaleVoices"], femaleVoices)}
              </div>
            ) : null}

            {panelTab === "setting" ? (
              <div className="grid gap-4 sm:grid-cols-2">
                <label className="space-y-2 text-xs leading-relaxed">
                  <span className="font-medium text-[var(--alice-fg)]">{t["voiceover.languageLabel"]}</span>
                  <select
                    value={language}
                    onChange={(event) => setLanguage(event.target.value as VoiceoverLanguage)}
                    className="studio-input whitespace-nowrap leading-relaxed"
                  >
                    <option value="my">{t["voiceover.languageMyanmar"]}</option>
                    <option value="en">{t["voiceover.languageEnglish"]}</option>
                  </select>
                </label>
                <label className="space-y-2 text-xs leading-relaxed">
                  <span className="font-medium text-[var(--alice-fg)]">{t["voiceover.styleLabel"]}</span>
                  <select
                    value={style}
                    onChange={(event) => setStyle(event.target.value as VoiceoverStyle)}
                    className="studio-input whitespace-nowrap leading-relaxed"
                  >
                    {voiceStyles.map((item) => <option key={item} value={item}>{t[`voiceover.style.${item}`]}</option>)}
                  </select>
                </label>
                <div className="space-y-2 sm:col-span-2">
                  <div className="flex items-center justify-between gap-3 text-xs leading-relaxed">
                    <label htmlFor="voiceover-rate" className="font-medium text-[var(--alice-fg)]">{t["voiceover.speedLabel"]}</label>
                    <span className="tabular-nums text-[var(--alice-primary)]">{rate.toFixed(1)}x</span>
                  </div>
                  <input
                    id="voiceover-rate"
                    type="range"
                    min="0.5"
                    max="2"
                    step="0.1"
                    value={rate}
                    onChange={(event) => setRate(Number(event.target.value))}
                    className="w-full leading-relaxed"
                    style={{ accentColor: "var(--alice-primary)" }}
                  />
                  <div className="flex justify-between gap-2 text-[10px] leading-relaxed text-[var(--alice-muted)]">
                    <span>0.5x · {t["voiceover.speedSlow"]}</span>
                    <span>1.0x · {t["voiceover.speedNormal"]}</span>
                    <span>2.0x · {t["voiceover.speedFast"]}</span>
                  </div>
                </div>
              </div>
            ) : null}

            {panelTab === "history" ? (
              <details className="studio-subcard p-3">
                <summary className="cursor-pointer list-none whitespace-nowrap text-xs font-semibold leading-relaxed text-[var(--alice-fg)]">
                  {t["voiceover.historyTitle"]} · {history.length}
                </summary>
                <div className="mt-3 max-h-72 space-y-2 overflow-y-auto">
                  {history.length === 0 ? (
                    <p className="text-xs leading-relaxed text-[var(--alice-muted)]">{t["voiceover.historyEmpty"]}</p>
                  ) : history.map((item) => (
                    <div key={item.id} className="studio-subcard flex flex-wrap items-center justify-between gap-3 p-3">
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <p className="truncate text-xs font-medium leading-relaxed text-[var(--alice-fg)]">{item.scriptPreview || t["voiceover.historyItem"]}</p>
                        <p className="text-[10px] leading-relaxed text-[var(--alice-muted)]">{item.voiceName} · {item.durationSeconds.toFixed(0)}s · {new Date(item.createdAt).toLocaleString(locale === "my" ? "my-MM" : "en-US")}</p>
                      </div>
                      <a href={item.audioUrl} target="_blank" rel="noreferrer" className="studio-btn-secondary !px-3 !py-1.5 text-xs whitespace-nowrap leading-relaxed">{t["voiceover.play"]}</a>
                    </div>
                  ))}
                </div>
              </details>
            ) : null}
          </section>

          {generated ? (
            <section className="studio-card flex flex-wrap items-center gap-3 p-4">
              <div className="hub-icon-tile flex h-9 w-9 shrink-0 items-center justify-center rounded-xl"><IconMic className="h-4 w-4" /></div>
              <div className="min-w-0 flex-1 space-y-1">
                <h2 className="text-sm font-semibold leading-relaxed text-[var(--alice-fg)]">{t["voiceover.outputTitle"]}</h2>
                <p className="text-xs leading-relaxed text-[var(--alice-muted)]">{generated.voiceName} · {generated.durationSeconds.toFixed(0)}s · {generated.provider || generated.extension.toUpperCase()}</p>
              </div>
              <audio controls preload="metadata" src={generated.audioUrl} className="w-full min-w-0 sm:max-w-sm" aria-label={t["voiceover.audioPlayer"]} />
              <a href={generated.downloadUrl} className="studio-btn-secondary whitespace-nowrap leading-relaxed" download>
                {t["voiceover.download"]} · {generated.extension.toUpperCase()}
              </a>
            </section>
          ) : null}

          <div className="sticky bottom-0 z-20 -mx-4 border-t border-[var(--alice-border)] bg-[var(--alice-bg)]/95 px-4 py-3 backdrop-blur sm:mx-0 sm:rounded-xl sm:border sm:p-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0 flex-1 text-xs leading-relaxed text-[var(--alice-muted)]">
                {generated ? `${t["voiceover.ready"]} · ${generated.voiceName}` : t["voiceover.footerHint"]}
              </div>
              <button
                type="button"
                onClick={() => void generateVoice()}
                disabled={busy || scriptCount === 0}
                className="studio-btn-primary whitespace-nowrap leading-relaxed disabled:opacity-50"
              >
                {busy ? t["voiceover.generating"] : t["voiceover.generate"]}
              </button>
            </div>
          </div>
        </>
      ) : (
        <section className="studio-card space-y-4 p-4">
          <div className="flex items-start gap-3">
            <span className="hub-icon-tile flex h-10 w-10 shrink-0 items-center justify-center rounded-xl"><IconSparkles className="h-5 w-5" /></span>
            <div className="space-y-1">
              <h2 className="text-base font-bold leading-relaxed text-[var(--alice-fg)]">{t["voiceover.designTitle"]}</h2>
              <p className="text-xs leading-relaxed text-[var(--alice-muted)]">{t["voiceover.designSubtitle"]}</p>
            </div>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1.5 text-xs leading-relaxed">
              <span className="font-medium text-[var(--alice-fg)]">{t["voiceover.nameLabel"]}</span>
              <input value={voiceName} onChange={(event) => setVoiceName(event.target.value.slice(0, 80))} maxLength={80} className="studio-input whitespace-nowrap leading-relaxed" />
            </label>
            <label className="space-y-1.5 text-xs leading-relaxed">
              <span className="font-medium text-[var(--alice-fg)]">{t["voiceover.genderLabel"]}</span>
              <select value={gender} onChange={(event) => setGender(event.target.value as "male" | "female")} className="studio-input whitespace-nowrap leading-relaxed">
                <option value="male">{t["voiceover.genderMale"]}</option>
                <option value="female">{t["voiceover.genderFemale"]}</option>
              </select>
            </label>
            <label className="space-y-1.5 text-xs leading-relaxed">
              <span className="font-medium text-[var(--alice-fg)]">{t["voiceover.languageLabel"]}</span>
              <select value={language} onChange={(event) => setLanguage(event.target.value as VoiceoverLanguage)} className="studio-input whitespace-nowrap leading-relaxed">
                <option value="my">{t["voiceover.languageMyanmar"]}</option>
                <option value="en">{t["voiceover.languageEnglish"]}</option>
              </select>
            </label>
            <label className="space-y-1.5 text-xs leading-relaxed">
              <span className="font-medium text-[var(--alice-fg)]">{t["voiceover.styleLabel"]}</span>
              <select value={style} onChange={(event) => setStyle(event.target.value as VoiceoverStyle)} className="studio-input whitespace-nowrap leading-relaxed">
                {voiceStyles.map((item) => <option key={item} value={item}>{t[`voiceover.style.${item}`]}</option>)}
              </select>
            </label>
          </div>
          <label className="block space-y-1.5 text-xs leading-relaxed">
            <span className="font-medium text-[var(--alice-fg)]">{t["voiceover.promptLabel"]}</span>
            <textarea value={voicePrompt} onChange={(event) => setVoicePrompt(event.target.value.slice(0, 2_000))} maxLength={2_000} placeholder={t["voiceover.promptPlaceholder"]} className="studio-input min-h-24 resize-y leading-relaxed" />
          </label>
          <details className="studio-subcard p-3">
            <summary className="cursor-pointer list-none whitespace-nowrap text-xs font-semibold leading-relaxed text-[var(--alice-fg)]">{t["voiceover.samplePresets"]}</summary>
            <div className="mt-3 grid gap-3 sm:grid-cols-3">
              {voicePromptPresetKeys.map((preset) => {
                const prompt = t[preset.prompt];
                return (
                  <article key={preset.id} className="studio-subcard space-y-2 p-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <h3 className="text-xs font-semibold leading-relaxed text-[var(--alice-fg)]">{t[preset.label]}</h3>
                        <p className="mt-1 line-clamp-3 text-[10px] leading-relaxed text-[var(--alice-muted)]">{prompt}</p>
                      </div>
                      <span className="hub-icon-tile flex h-8 w-8 shrink-0 items-center justify-center rounded-lg"><IconSparkles className="h-3.5 w-3.5" /></span>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button type="button" onClick={() => void copyPrompt(prompt)} className="studio-btn-secondary !px-2.5 !py-1.5 text-[10px] whitespace-nowrap leading-relaxed">{t["voiceover.copy"]}</button>
                      <button type="button" onClick={() => applyPromptPreset(prompt, preset.style)} className="studio-btn-primary !px-2.5 !py-1.5 text-[10px] whitespace-nowrap leading-relaxed">{t["voiceover.use"]}</button>
                    </div>
                  </article>
                );
              })}
            </div>
          </details>
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--alice-border)] pt-3">
            <p className="text-xs leading-relaxed text-[var(--alice-muted)]">{t["voiceover.designCurrentVoice"]}: {selectedVoice.name}</p>
            <button type="button" onClick={() => setMainTab("voiceover")} className="studio-btn-primary whitespace-nowrap leading-relaxed">{t["voiceover.useVoice"]}</button>
          </div>
        </section>
      )}
    </div>
  );
}
