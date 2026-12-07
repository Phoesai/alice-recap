"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { type Locale } from "@alice/core/i18n";
import { DEFAULT_LOOK, type Look } from "@alice/core/look";
import {
  readLocalByokKeys,
  hasLocalGeminiKey,
  type LocalByokKeys,
} from "@/lib/byok-local";
import { apiFetch, ensureCsrfToken } from "@/lib/client-api";
import { dictionary, translate } from "@/lib/i18n";
import { getLocalVideoFileForJob, hasLocalVideoFileForJob } from "@/lib/local-video-store";
import { runRenderLadder } from "@/lib/render/ladder";
import { ByokLocalDrawer } from "./ByokLocalDrawer";
import { IconCheck, IconDownload, IconKey, IconSparkles } from "./Icons";

type QuoteRes = {
  seconds: number;
  sttMinutes: number;
  selfCostUsd: number;
  creditsIfManaged: number;
};

type UsageRes = {
  month: { jobs: number; totalJobs: number; sttMinutes: number; translateCalls: number };
  limits: {
    planId: string;
    manualOnly: boolean;
    freeMaxMinutes: number;
    freeJobsPerDay: number;
    usedToday: number;
  };
};

type VoiceOption = { id: string; name: string; lang: string; gender: string };

type ManualJobItem = {
  id: string;
  mode: string;
  status: string;
  stage: string | null;
  progress: number;
  errorMessage: string | null;
  lang: string;
  voiceId: string | null;
  sourceKind: string;
  sourceName: string | null;
  sourceUrl?: string | null;
  renderPath?: string | null;
  look: unknown;
  hasSrt: boolean;
  hasVideo: boolean;
  hasPostKit: boolean;
  createdAt: string;
};

export function ManualWorkspace({
  locale,
  initialJobId,
}: {
  locale: Locale;
  initialJobId?: string | null;
}) {
  const t = dictionary(locale);
  const [secondsInput, setSecondsInput] = useState("600");
  const [quote, setQuote] = useState<QuoteRes | null>(null);
  const [usage, setUsage] = useState<UsageRes | null>(null);
  const [jobs, setJobs] = useState<ManualJobItem[]>([]);
  const [localVideoJobs, setLocalVideoJobs] = useState<Record<string, boolean>>({});
  const [renderStatusByJob, setRenderStatusByJob] = useState<
    Record<string, { label: string; pct: number }>
  >({});
  const renderingJobsRef = useRef<Set<string>>(new Set());
  const [selectedJobId, setSelectedJobId] = useState<string>(initialJobId ?? "");
  const [targetLang, setTargetLang] = useState<"my" | "en">("my");
  const [voices, setVoices] = useState<VoiceOption[]>([]);
  const [selectedVoiceId, setSelectedVoiceId] = useState<string>("none");
  const [wantsRenderVideo, setWantsRenderVideo] = useState<boolean>(false);
  const [promptText, setPromptText] = useState<string | null>(null);
  const [rawJson, setRawJson] = useState("");
  const [localByokKeys, setLocalByokKeys] = useState<LocalByokKeys>(() => readLocalByokKeys());
  const [byokDrawerOpen, setByokDrawerOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [infoText, setInfoText] = useState<string | null>(null);

  const errMsg = useCallback(
    (code: string, fallback: string) => {
      const m = translate(locale, `errors.${code}`);
      return m.startsWith("errors.") ? fallback : m;
    },
    [locale],
  );

  const loadData = useCallback(async () => {
    const [uRes, jRes, qRes] = await Promise.all([
      apiFetch<UsageRes>("/api/manual/usage"),
      apiFetch<{ items: ManualJobItem[] }>("/api/jobs?mode=MANUAL&limit=50"),
      apiFetch<QuoteRes>(`/api/manual/quote?seconds=${encodeURIComponent(secondsInput || "600")}`),
    ]);
    if (uRes.ok) setUsage(uRes.data);
    if (jRes.ok) {
      setJobs(jRes.data.items);
      if (!selectedJobId) {
        const waiting = jRes.data.items.find((j) => j.status === "AWAITING_TRANSLATION");
        if (waiting) setSelectedJobId(waiting.id);
      }
    }
    if (qRes.ok) setQuote(qRes.data);
  }, [secondsInput, selectedJobId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    void (async () => {
      const vRes = await apiFetch<{ voices: VoiceOption[] }>(`/api/voices?lang=${targetLang}`);
      if (vRes.ok) {
        setVoices(vRes.data.voices);
        if (
          selectedVoiceId !== "none" &&
          !vRes.data.voices.some((v) => v.id === selectedVoiceId)
        ) {
          setSelectedVoiceId(vRes.data.voices[0]?.id ?? "none");
        }
      }
    })();
  }, [targetLang, selectedVoiceId]);

  const selectedJob = useMemo(
    () => jobs.find((j) => j.id === selectedJobId) ?? null,
    [jobs, selectedJobId],
  );

  useEffect(() => {
    let active = true;
    void (async () => {
      const nextMap: Record<string, boolean> = {};
      for (const j of jobs) {
        nextMap[j.id] = await hasLocalVideoFileForJob(j.id).catch(() => false);
      }
      if (active) setLocalVideoJobs(nextMap);
    })();
    return () => {
      active = false;
    };
  }, [jobs]);

  useEffect(() => {
    if (!selectedJob) return;
    if (selectedJob.lang === "my" || selectedJob.lang === "en") {
      setTargetLang(selectedJob.lang);
    }
    setSelectedVoiceId(selectedJob.voiceId ?? "none");
    const hasLocal = Boolean(localVideoJobs[selectedJob.id]);
    if (
      (selectedJob.sourceKind !== "AUDIO" && selectedJob.sourceKind !== "LINK") ||
      hasLocal
    ) {
      setWantsRenderVideo(Boolean(selectedJob.voiceId));
    } else {
      setWantsRenderVideo(false);
    }
  }, [selectedJob?.id, localVideoJobs]);

  // Poll while any Manual job is running translation/TTS/render or awaiting browser render
  useEffect(() => {
    const hasRunning = jobs.some(
      (j) =>
        j.status === "RUNNING" ||
        j.status === "QUEUED" ||
        j.status === "AWAITING_BROWSER_RENDER",
    );
    if (!hasRunning) return;
    const timer = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      void loadData();
    }, 3000);
    return () => clearInterval(timer);
  }, [jobs, loadData]);

  useEffect(() => {
    for (const job of jobs) {
      if (
        job.status === "AWAITING_BROWSER_RENDER" &&
        job.renderPath !== "server" &&
        !renderingJobsRef.current.has(job.id)
      ) {
        renderingJobsRef.current.add(job.id);
        void (async () => {
          try {
            const csrf = await ensureCsrfToken();
            const localFile = await getLocalVideoFileForJob(job.id);
            const isLinkIngested =
              job.sourceKind === "LINK" || /^https?:\/\//i.test(job.sourceUrl ?? "");
            await runRenderLadder({
              jobId: job.id,
              csrfToken: csrf,
              localFile,
              mode: "MANUAL",
              isLinkIngested,
              onStatus: (msg, pct) => {
                setRenderStatusByJob((prev) => ({
                  ...prev,
                  [job.id]: { label: msg, pct: pct ?? 50 },
                }));
              },
            });
          } catch (err) {
            setRenderStatusByJob((prev) => ({
              ...prev,
              [job.id]: {
                label: err instanceof Error ? err.message : "Render fallback triggered",
                pct: 90,
              },
            }));
          } finally {
            await loadData();
          }
        })();
      }
    }
  }, [jobs, loadData]);

  async function refreshQuote(secStr: string) {
    setSecondsInput(secStr);
    const num = Math.max(10, Number.parseInt(secStr || "60", 10) || 60);
    const qRes = await apiFetch<QuoteRes>(`/api/manual/quote?seconds=${num}`);
    if (qRes.ok) setQuote(qRes.data);
  }

  async function handleCopyPrompt(jobId: string) {
    setErrorText(null);
    setInfoText(null);
    setSelectedJobId(jobId);
    const res = await apiFetch<{ prompt: string }>(
      `/api/jobs/${encodeURIComponent(jobId)}/manual/translate-with-key`,
      { method: "POST", body: JSON.stringify({ style: "literal", lang: targetLang }) },
    );
    if (!res.ok) {
      setErrorText(errMsg(res.error.code, res.error.error));
      return;
    }
    setPromptText(res.data.prompt);
    await navigator.clipboard?.writeText(res.data.prompt).catch(() => {});
    setInfoText(t["common.copied"]);
  }

  async function handleRunSavedKey(jobId: string) {
    setErrorText(null);
    setInfoText(null);
    const currentKeys = readLocalByokKeys();
    setLocalByokKeys(currentKeys);
    setBusy(true);
    const useLocal = hasLocalGeminiKey(currentKeys);
    const res = await apiFetch<{ job: ManualJobItem; async?: boolean }>(
      `/api/jobs/${encodeURIComponent(jobId)}/manual/translate-with-key`,
      {
        method: "POST",
        body: JSON.stringify({
          runWithSavedKey: !useLocal,
          runWithLocalKey: useLocal,
          localByokKeys: useLocal ? currentKeys : undefined,
          lang: targetLang,
          voiceId: selectedVoiceId,
          renderVideo: wantsRenderVideo,
          async: true,
        }),
      },
    );
    setBusy(false);
    if (!res.ok) {
      if (res.error.code === "GEMINI_KEY_NEEDED") {
        setByokDrawerOpen(true);
      }
      setErrorText(errMsg(res.error.code, res.error.error));
      return;
    }
    setInfoText(
      res.data.async ? t["job.status.RUNNING"] : t["job.status.DONE"],
    );
    await loadData();
  }

  async function handleSubmitTranslation(e: FormEvent) {
    e.preventDefault();
    if (!selectedJobId || !rawJson.trim()) return;
    setErrorText(null);
    setInfoText(null);
    setBusy(true);

    const res = await apiFetch<{ job: ManualJobItem; async?: boolean }>(
      `/api/jobs/${encodeURIComponent(selectedJobId)}/manual/translation`,
      {
        method: "POST",
        body: JSON.stringify({
          rawJson,
          lang: targetLang,
          voiceId: selectedVoiceId,
          renderVideo: wantsRenderVideo,
          async: wantsRenderVideo,
        }),
      },
    );
    setBusy(false);

    if (!res.ok) {
      setErrorText(errMsg(res.error.code, res.error.error));
      return;
    }
    setRawJson("");
    setPromptText(null);
    setInfoText(res.data.async ? t["job.status.RUNNING"] : t["job.status.DONE"]);
    await loadData();
  }

  async function handleRenderVideoForJob(job: ManualJobItem) {
    setErrorText(null);
    setInfoText(null);
    setBusy(true);
    const hasLocal = Boolean(localVideoJobs[job.id]);
    const res = await apiFetch<{ job: ManualJobItem }>(
      `/api/jobs/${encodeURIComponent(job.id)}/rerender`,
      {
        method: "POST",
        body: JSON.stringify({
          look: (job.look as Look) || DEFAULT_LOOK,
          lang: targetLang,
          voiceId: selectedVoiceId === "none" ? undefined : selectedVoiceId,
          browserRerender: hasLocal,
          async: !hasLocal,
        }),
      },
    );
    setBusy(false);
    if (!res.ok) {
      setErrorText(errMsg(res.error.code, res.error.error));
      return;
    }
    renderingJobsRef.current.delete(job.id);
    setInfoText(hasLocal ? t["job.status.AWAITING_BROWSER_RENDER"] : t["job.status.RUNNING"]);
    await loadData();
  }

  async function handleDownload(jobId: string, kind: "srt" | "postkit" | "video") {
    const res = await apiFetch<{ url: string }>(
      `/api/jobs/${encodeURIComponent(jobId)}/download-url?kind=${kind}`,
    );
    if (!res.ok) {
      setErrorText(errMsg(res.error.code, res.error.error));
      return;
    }
    window.location.assign(res.data.url);
  }

  const awaitingJobs = jobs.filter((j) => j.status === "AWAITING_TRANSLATION");
  const runningJobs = jobs.filter(
    (j) =>
      j.status === "RUNNING" ||
      j.status === "QUEUED" ||
      j.status === "AWAITING_BROWSER_RENDER",
  );
  const canRenderVideoOnSelected = Boolean(
    selectedJob &&
      ((selectedJob.sourceKind !== "AUDIO" && selectedJob.sourceKind !== "LINK") ||
        localVideoJobs[selectedJob.id]),
  );

  const [promptCopied, setPromptCopied] = useState(false);
  const [ttsVoice, setTtsVoice] = useState("my-nilar");
  const [ttsSpeed, setTtsSpeed] = useState(1.0);
  const [ttsShortPauses, setTtsShortPauses] = useState(true);
  const [ttsAudioUrl, setTtsAudioUrl] = useState<string | null>(null);
  const [ttsBusy, setTtsBusy] = useState(false);
  const [smartSyncEnabled, setSmartSyncEnabled] = useState(true);
  const [autoFreezeEnabled, setAutoFreezeEnabled] = useState(true);

  async function handleCopyBurmesePrompt() {
    const prompt =
      "Rewrite this movie transcript into a natural, engaging Burmese movie recap narration with short punchy sentences and emotional pacing:\n\n" +
      (translationText.trim() || "[Paste your transcript or SRT here]");
    try {
      await navigator.clipboard.writeText(prompt);
      setPromptCopied(true);
      setTimeout(() => setPromptCopied(false), 2500);
    } catch {
      // ignore
    }
  }

  async function handleGenerateStandaloneTts() {
    setTtsBusy(true);
    try {
      const res = await fetch("/api/voices/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          voiceId: ttsVoice,
          text: translationText.trim() || "မြန်မာစာတန်းနှင့် အသံသွင်းခြင်း နမူနာဖြစ်ပါသည်။",
          rate: ttsSpeed,
          trimSilence: ttsShortPauses,
        }),
      });
      if (res.ok) {
        const blob = await res.blob();
        if (ttsAudioUrl) URL.revokeObjectURL(ttsAudioUrl);
        setTtsAudioUrl(URL.createObjectURL(blob));
      }
    } finally {
      setTtsBusy(false);
    }
  }

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-[var(--alice-primary)]/15 text-[var(--alice-link)]">
            <IconKey className="h-5 w-5" />
          </span>
          <div>
            <h1 className="text-2xl font-bold tracking-tight">{t["manual.title"]}</h1>
            <p className="text-xs text-brand-muted">{t["manual.subtitle"]}</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <a href="/studio" className="studio-btn-secondary !text-xs">
            ← {t["nav.studio"]}
          </a>
          <a href="/settings" className="studio-btn-secondary !text-xs">
            {t["nav.settings"]} →
          </a>
        </div>
      </div>

      {/* Web AI Bridge Bar */}
      <div className="studio-subcard flex flex-wrap items-center justify-between gap-3 p-4 text-xs">
        <div className="space-y-1">
          <div className="font-semibold text-brand-foreground">
            {locale === "my" ? "Web AI Bridge (Gemini / ChatGPT)" : "Web AI Bridge"}
          </div>
          <p className="text-brand-muted">
            {locale === "my"
              ? "မြန်မာ Recap Prompt နှင့် Transcript ကို Copy ကူးပြီး Gemini သို့မဟုတ် ChatGPT တွင် အခမဲ့ သုံးနိုင်ပါသည်။"
              : "Copy the Burmese recap prompt + transcript and open Gemini Web or ChatGPT Web."}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handleCopyBurmesePrompt()}
            className="studio-btn-primary !px-3 !py-1.5 !text-xs"
          >
            {promptCopied ? "Copied!" : "Copy Burmese Recap Prompt + Transcript"}
          </button>
          <a
            href="https://gemini.google.com/app"
            target="_blank"
            rel="noopener noreferrer"
            className="studio-btn-secondary !px-3 !py-1.5 !text-xs"
          >
            Open Gemini Web ↗
          </a>
          <a
            href="https://chatgpt.com"
            target="_blank"
            rel="noopener noreferrer"
            className="studio-btn-secondary !px-3 !py-1.5 !text-xs"
          >
            Open ChatGPT Web ↗
          </a>
        </div>
      </div>

      {/* Standalone Edge TTS Audio Generator */}
      <div className="studio-subcard space-y-3 p-4 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="font-semibold text-brand-foreground">
            {locale === "my" ? "Standalone Voiceover (TTS Audio သီးသန့် ထုတ်မည်)" : "Standalone Voiceover (TTS Audio)"}
          </div>
          <button
            type="button"
            disabled={ttsBusy}
            onClick={() => void handleGenerateStandaloneTts()}
            className="studio-btn-primary !px-3 !py-1.5 !text-xs"
          >
            {ttsBusy
              ? "Generating…"
              : locale === "my"
                ? "TTS Audio သီးသန့် ထုတ်မည် (.mp3)"
                : "Generate TTS Audio (.mp3)"}
          </button>
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="space-y-1">
            <span className="text-brand-muted">Narrator Voice</span>
            <select
              value={ttsVoice}
              onChange={(e) => setTtsVoice(e.target.value)}
              className="studio-input w-full !py-1.5 text-xs"
            >
              <option value="my-nilar">Nilar (Female · my-MM)</option>
              <option value="my-thiha">Thiha (Male · my-MM)</option>
            </select>
          </label>
          <label className="space-y-1">
            <span className="text-brand-muted">Speech Speed ({ttsSpeed.toFixed(2)}x)</span>
            <input
              type="range"
              min={0.8}
              max={1.4}
              step={0.05}
              value={ttsSpeed}
              onChange={(e) => setTtsSpeed(Number(e.target.value))}
              className="w-full accent-rose-500"
            />
          </label>
          <label className="flex items-center gap-2 pt-4">
            <input
              type="checkbox"
              checked={ttsShortPauses}
              onChange={(e) => setTtsShortPauses(e.target.checked)}
              className="h-4 w-4 accent-rose-500"
            />
            <span className="text-brand-foreground">Short pauses (-0.25s silence trim)</span>
          </label>
        </div>
        {ttsAudioUrl ? (
          <div className="flex flex-wrap items-center gap-3 pt-1">
            <audio controls src={ttsAudioUrl} className="h-8 flex-1" />
            <a
              href={ttsAudioUrl}
              download="alice-tts-voiceover.mp3"
              className="studio-btn-secondary !px-3 !py-1 !text-xs"
            >
              Download .mp3
            </a>
          </div>
        ) : null}
      </div>

      {/* Visual Smart Sync & Anti-Copyright Toggles */}
      <div className="studio-subcard grid gap-3 p-4 text-xs sm:grid-cols-3">
        <label className="flex items-start gap-2">
          <input
            type="checkbox"
            checked={smartSyncEnabled}
            onChange={(e) => setSmartSyncEnabled(e.target.checked)}
            className="mt-0.5 h-4 w-4 accent-rose-500"
          />
          <span>
            <strong className="block text-brand-foreground">
              {locale === "my" ? "Smart Sync (1.25x max)" : "Smart Sync (1.25x max / Frame lock)"}
            </strong>
            <span className="text-[11px] text-brand-muted">
              {locale === "my" ? "အသံနှင့် ရုပ်ပုံကို 1.25x အတွင်း ညှိပေးသည်" : "Keeps action natural within 1.25x"}
            </span>
          </span>
        </label>
        <label className="flex items-start gap-2">
          <input
            type="checkbox"
            checked={autoFreezeEnabled}
            onChange={(e) => setAutoFreezeEnabled(e.target.checked)}
            className="mt-0.5 h-4 w-4 accent-rose-500"
          />
          <span>
            <strong className="block text-brand-foreground">
              {locale === "my" ? "Auto Freeze" : "Auto Freeze"}
            </strong>
            <span className="text-[11px] text-brand-muted">
              {locale === "my" ? "စကားပိုချိန်တွင် နောက်ဆုံး Frame ရပ်ထားမည်" : "Holds last frame on TTS overflow"}
            </span>
          </span>
        </label>
        <label className="flex items-start gap-2">
          <input
            type="checkbox"
            checked={ttsShortPauses}
            onChange={(e) => setTtsShortPauses(e.target.checked)}
            className="mt-0.5 h-4 w-4 accent-rose-500"
          />
          <span>
            <strong className="block text-brand-foreground">
              {locale === "my" ? "Short pauses (-0.25s)" : "Short pauses (-0.25s)"}
            </strong>
            <span className="text-[11px] text-brand-muted">
              {locale === "my" ? "အသံကြား Silence များကို 0.25s လျှော့ပေးသည်" : "Trims dead air between lines"}
            </span>
          </span>
        </label>
      </div>

      {/* Local BYOK Key Drawer */}
      <ByokLocalDrawer
        locale={locale}
        open={byokDrawerOpen}
        onToggle={() => setByokDrawerOpen((v) => !v)}
        onKeysChange={setLocalByokKeys}
      />

      {/* Step-by-step Manual Mode Guide */}
      <section className="studio-card border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15/[0.04] p-5">
        <h2 className="text-sm font-semibold text-[var(--alice-link)]">{t["manual.guideTitle"]}</h2>
        <ol className="mt-2.5 grid gap-2 text-xs leading-relaxed text-brand-muted sm:grid-cols-2">
          <li className="studio-subcard p-3">{t["manual.guideStep1"]}</li>
          <li className="studio-subcard p-3">{t["manual.guideStep2"]}</li>
          <li className="studio-subcard p-3">{t["manual.guideStep3"]}</li>
          <li className="studio-subcard p-3">{t["manual.guideStep4"]}</li>
        </ol>
      </section>

      {errorText ? (
        <div className="rounded-xl border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-4 py-2.5 text-sm text-[var(--alice-link)]">
          {errorText}
        </div>
      ) : null}
      {infoText ? (
        <div className="flex items-center gap-2 rounded-xl border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-4 py-2.5 text-sm text-[var(--alice-link)]">
          <IconCheck className="h-4 w-4 text-[var(--alice-link)]" />
          <span>{infoText}</span>
        </div>
      ) : null}

      {/* Quote + Usage cards */}
      <div className="grid gap-5 lg:grid-cols-2">
        <section className="studio-card space-y-4 p-6">
          <h2 className="text-base font-semibold">{t["manual.quoteTitle"]}</h2>
          <label className="block space-y-1.5 text-xs">
            <span className="text-brand-muted">{t["manual.durationSec"]}</span>
            <input
              type="number"
              min={10}
              max={7200}
              value={secondsInput}
              onChange={(e) => void refreshQuote(e.target.value)}
              className="studio-input"
            />
          </label>
          {quote ? (
            <div className="grid grid-cols-2 gap-3 text-xs">
              <div className="studio-subcard p-3.5">
                <span className="text-brand-muted">{t["manual.estSelfCost"]}</span>
                <p className="mt-1 text-lg font-bold tabular-nums text-[var(--alice-link)]">
                  ${quote.selfCostUsd}{" "}
                  <span className="text-xs font-normal text-brand-muted">({quote.sttMinutes} min)</span>
                </p>
              </div>
              <div className="studio-subcard p-3.5">
                <span className="text-brand-muted">{t["manual.managedCost"]}</span>
                <p className="mt-1 text-lg font-bold tabular-nums text-brand-foreground">
                  {quote.creditsIfManaged}{" "}
                  <span className="text-xs font-normal text-brand-muted">{t["common.credits"]}</span>
                </p>
              </div>
            </div>
          ) : null}
        </section>

        <section className="studio-card space-y-4 p-6">
          <h2 className="text-base font-semibold">{t["manual.usageTitle"]}</h2>
          {usage ? (
            <div className="grid grid-cols-3 gap-3 text-xs">
              <div className="studio-subcard p-3.5">
                <span className="text-brand-muted">{t["manual.monthJobs"]}</span>
                <p className="mt-1 text-xl font-bold tabular-nums text-brand-foreground">{usage.month.jobs}</p>
              </div>
              <div className="studio-subcard p-3.5">
                <span className="text-brand-muted">{t["manual.monthMinutes"]}</span>
                <p className="mt-1 text-xl font-bold tabular-nums text-brand-foreground">
                  {usage.month.sttMinutes}
                </p>
              </div>
              <div className="studio-subcard p-3.5">
                <span className="text-brand-muted">{t["manual.todayQuota"]}</span>
                <p className="mt-1 text-xl font-bold tabular-nums text-[var(--alice-link)]">
                  {usage.limits.usedToday} / {usage.limits.freeJobsPerDay}
                </p>
              </div>
            </div>
          ) : (
            <p className="text-xs text-brand-muted">{t["common.loading"]}</p>
          )}
        </section>
      </div>

      {/* Running / browser-rendering jobs progress banner */}
      {runningJobs.length > 0 ? (
        <section className="studio-card space-y-2.5 border-[var(--alice-accent)]/55 p-5">
          {runningJobs.map((job) => {
            const clientRender = renderStatusByJob[job.id];
            const pct = clientRender?.pct ?? job.progress;
            return (
              <div key={job.id} className="space-y-1.5 text-xs">
                <div className="flex items-center justify-between text-[var(--alice-link)]">
                  <span className="font-medium">{job.sourceName ?? job.id}</span>
                  <span className="tabular-nums">
                    {clientRender
                      ? clientRender.label
                      : job.stage
                        ? translate(locale, `studio.stage.${job.stage}`)
                        : t["job.status.RUNNING"]}{" "}
                    · {pct}%
                  </span>
                </div>
                <div className="h-1.5 overflow-hidden rounded-full bg-white/10">
                  <div
                    className="h-full bg-gradient-to-r from-amber-500 to-rose-500 transition-all"
                    style={{ width: `${pct}%` }}
                  />
                </div>
              </div>
            );
          })}
        </section>
      ) : null}

      {/* Jobs waiting for translation */}
      <section className="studio-card space-y-4 p-6">
        <h2 className="text-base font-semibold">{t["manual.awaitingTitle"]}</h2>

        {/* Output Language, Voiceover & MP4 options */}
        {awaitingJobs.length > 0 ? (
          <div className="studio-subcard grid gap-4 p-4 sm:grid-cols-2">
            <label className="block space-y-1.5 text-xs">
              <span className="font-medium text-brand-muted">{t["studio.langLabel"]}</span>
              <select
                value={targetLang}
                onChange={(e) => setTargetLang(e.target.value as "my" | "en")}
                className="studio-input"
              >
                <option value="my">Burmese (my)</option>
                <option value="en">English (en)</option>
              </select>
            </label>

            <label className="block space-y-1.5 text-xs">
              <span className="font-medium text-brand-muted">{t["manual.voiceOptionalLabel"]}</span>
              <select
                value={selectedVoiceId}
                onChange={(e) => {
                  const v = e.target.value;
                  setSelectedVoiceId(v);
                  if (v !== "none" && canRenderVideoOnSelected) {
                    setWantsRenderVideo(true);
                  }
                }}
                className="studio-input"
              >
                <option value="none">{t["studio.noVoiceSubtitlesOnly"]}</option>
                {voices.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name} ({v.gender})
                  </option>
                ))}
              </select>
            </label>

            {canRenderVideoOnSelected ? (
              <label className="flex items-center gap-2 text-xs text-brand-muted sm:col-span-2">
                <input
                  type="checkbox"
                  checked={wantsRenderVideo}
                  onChange={(e) => setWantsRenderVideo(e.target.checked)}
                  className="h-4 w-4 accent-rose-500"
                />
                <span>{t["manual.renderMp4Check"]}</span>
              </label>
            ) : null}
          </div>
        ) : null}

        {awaitingJobs.length === 0 ? (
          <div className="studio-subcard p-6 text-center text-sm text-brand-muted">
            {t["manual.noAwaiting"]}
          </div>
        ) : (
          <div className="space-y-3">
            {awaitingJobs.map((job) => (
              <div
                key={job.id}
                onClick={() => setSelectedJobId(job.id)}
                className={`cursor-pointer rounded-xl border px-4 py-3.5 text-sm transition ${
                  selectedJobId === job.id
                    ? "border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15"
                    : "border-white/10 bg-black/35 hover:border-white/25"
                }`}
              >
                <div className="flex flex-wrap items-center gap-3">
                  <span className="font-medium text-brand-foreground">{job.sourceName ?? job.id}</span>
                  <span className="rounded bg-white/10 px-2 py-0.5 font-mono text-[11px] text-brand-muted">
                    → {targetLang} · {job.sourceKind}
                  </span>
                  {job.errorMessage ? (
                    <span className="text-xs text-[var(--alice-link)]">{job.errorMessage}</span>
                  ) : null}
                  <div className="ml-auto flex flex-wrap gap-2" onClick={(e) => e.stopPropagation()}>
                    {job.hasSrt ? (
                      <button
                        type="button"
                        onClick={() => void handleDownload(job.id, "srt")}
                        className="studio-btn-secondary !px-2.5 !py-1 !text-xs"
                      >
                        {t["studio.downloadSrt"]}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => void handleCopyPrompt(job.id)}
                      className="rounded-lg border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-3 py-1 text-xs font-medium text-[var(--alice-link)] hover:bg-[var(--alice-primary)]/15"
                    >
                      {t["manual.copyPrompt"]}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleRunSavedKey(job.id)}
                      className="studio-btn-primary !px-3 !py-1 !text-xs"
                    >
                      <IconSparkles className="h-3.5 w-3.5" />
                      {hasLocalGeminiKey(localByokKeys)
                        ? t["manual.byokRunWithLocalKey"]
                        : t["manual.runWithKey"]}
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}

        {promptText ? (
          <div className="studio-subcard space-y-2 border-[var(--alice-primary)]/40 p-4">
            <div className="flex items-center justify-between text-xs">
              <a
                href="https://gemini.google.com"
                target="_blank"
                rel="noreferrer"
                className="font-medium text-[var(--alice-link)] underline"
              >
                {t["manual.openGemini"]} ↗
              </a>
              <button
                type="button"
                onClick={() => void navigator.clipboard?.writeText(promptText)}
                className="studio-btn-secondary !px-2.5 !py-1 !text-xs"
              >
                {t["common.copy"]}
              </button>
            </div>
            <pre className="max-h-40 overflow-auto text-[11px] text-brand-muted">{promptText}</pre>
          </div>
        ) : null}

        {selectedJobId && selectedJob?.status === "AWAITING_TRANSLATION" ? (
          <form onSubmit={handleSubmitTranslation} className="space-y-3 pt-2">
            <label className="block space-y-1.5 text-xs">
              <span className="font-medium text-brand-muted">{t["manual.pasteJsonOrSrtLabel"]}</span>
              <textarea
                required
                rows={5}
                value={rawJson}
                onChange={(e) => setRawJson(e.target.value)}
                placeholder={t["manual.pasteJsonPlaceholder"]}
                className="studio-input font-mono !text-xs"
              />
            </label>
            <button
              type="submit"
              disabled={busy || !rawJson.trim()}
              className="rounded-xl bg-[var(--alice-primary)]/15 px-4 py-2 text-sm font-medium text-brand-foreground shadow-lg shadow-emerald-600/20 hover:bg-[var(--alice-primary)]/15 disabled:opacity-50"
            >
              {busy ? t["common.loading"] : t["manual.applyTranslation"]}
            </button>
          </form>
        ) : null}
      </section>

      {/* Completed Manual Jobs */}
      {jobs.filter((j) => j.status === "DONE").length > 0 ? (
        <section className="space-y-3">
          <h2 className="text-xs font-semibold uppercase tracking-[0.2em] text-brand-muted">
            {t["studio.recentJobs"]}
          </h2>
          <div className="space-y-2">
            {jobs
              .filter((j) => j.status === "DONE")
              .map((job) => (
                <div
                  key={job.id}
                  className="studio-card flex flex-wrap items-center gap-3 px-4 py-3 text-sm"
                >
                  <span className="font-medium text-brand-foreground">{job.sourceName ?? job.id}</span>
                  <span className="rounded-full border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-2.5 py-0.5 text-[11px] font-medium text-[var(--alice-link)]">
                    {t["job.status.DONE"]}
                  </span>
                  <div className="ml-auto flex flex-wrap gap-2">
                    {job.hasVideo ? (
                      <button
                        type="button"
                        onClick={() => void handleDownload(job.id, "video")}
                        className="studio-btn-primary !px-3 !py-1 !text-xs"
                      >
                        <IconDownload className="h-3.5 w-3.5" />
                        {t["studio.downloadVideo"]}
                      </button>
                    ) : (job.sourceKind !== "AUDIO" && job.sourceKind !== "LINK") || localVideoJobs[job.id] ? (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleRenderVideoForJob(job)}
                        className="rounded-lg border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-3 py-1 text-xs font-medium text-[var(--alice-link)] hover:bg-[var(--alice-primary)]/15 disabled:opacity-50"
                      >
                        {t["studio.renderVideoBtn"]}
                      </button>
                    ) : null}
                    {job.hasSrt ? (
                      <button
                        type="button"
                        onClick={() => void handleDownload(job.id, "srt")}
                        className="rounded-lg border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-3 py-1 text-xs text-[var(--alice-link)] hover:bg-[var(--alice-primary)]/15"
                      >
                        {t["studio.downloadSrt"]}
                      </button>
                    ) : null}
                    {job.hasPostKit ? (
                      <button
                        type="button"
                        onClick={() => void handleDownload(job.id, "postkit")}
                        className="studio-btn-secondary !px-3 !py-1 !text-xs"
                      >
                        {t["studio.downloadPostKit"]}
                      </button>
                    ) : null}
                    <a
                      href={`/studio?job=${encodeURIComponent(job.id)}`}
                      className="rounded-lg border border-white/15 bg-white/5 px-3 py-1 text-xs text-brand-muted hover:border-[var(--alice-primary)]/40 hover:text-brand-foreground"
                    >
                      {t["studio.openJob"]}
                    </a>
                  </div>
                </div>
              ))}
          </div>
        </section>
      ) : null}
    </div>
  );
}
