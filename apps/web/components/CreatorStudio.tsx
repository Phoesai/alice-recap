"use client";

import { useEffect, useMemo, useState } from "react";
import { type Locale } from "@alice/core/i18n";
import {
  hasLocalGeminiKey,
  maskApiKeyPreview,
  readLocalByokKeys,
  writeLocalByokKeys,
} from "@/lib/byok-local";
import { apiFetch } from "@/lib/client-api";
import {
  buildThumbnailHandoffUrl,
  CONTENT_GOALS,
  CREATOR_ASPECT_RATIOS,
  extractNarrationForStudio,
  formatCreatorMarkdown,
  SOCIAL_STYLE_PRESETS,
  STORY_STYLE_PRESETS,
  type ContentGoal,
  type CreatorAspectRatio,
  type CreatorGenerateApiResponse,
  type CreatorLanguage,
  type CreatorMode,
  type SocialCreatorOutput,
  type StoryCreatorOutput,
  type StoryDurationPreset,
} from "@/lib/creator-prompts";
import { dictionary } from "@/lib/i18n";
import { FallbackAttributionPill } from "./FallbackAttributionPill";
import {
  IconAlert,
  IconCheck,
  IconDownload,
  IconExternalLink,
  IconKey,
  IconSparkles,
} from "./Icons";

function CopyButton({
  text,
  label,
  copiedLabel,
  testId,
  onCopied,
}: {
  text: string;
  label: string;
  copiedLabel: string;
  testId?: string;
  onCopied?: () => void;
}) {
  const [copied, setCopied] = useState(false);

  async function handleCopy() {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      onCopied?.();
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Ignore clipboard denials in non-secure test contexts
    }
  }

  return (
    <button
      type="button"
      data-testid={testId}
      onClick={() => void handleCopy()}
      className="studio-btn-secondary shrink-0 !px-2.5 !py-1 !text-[11px]"
    >
      {copied ? (
        <>
          <IconCheck className="h-3 w-3 text-[var(--alice-link)]" />
          <span className="text-[var(--alice-link)]">{copiedLabel}</span>
        </>
      ) : (
        <span>{label}</span>
      )}
    </button>
  );
}

export function CreatorStudio({
  locale,
  initialMode = "story",
  initialTopic = "",
  initialResult = null,
}: {
  locale: Locale;
  initialMode?: CreatorMode;
  initialTopic?: string;
  initialResult?: {
    mode: CreatorMode;
    result: StoryCreatorOutput | SocialCreatorOutput;
    keySource?: "byok" | "server" | "mock";
    provider?: string;
    failoverUsed?: boolean;
  } | null;
}) {
  const t = dictionary(locale);

  const [mode, setMode] = useState<CreatorMode>(initialMode);
  const [topic, setTopic] = useState(initialTopic);
  const [language, setLanguage] = useState<CreatorLanguage>(locale === "en" ? "en" : "my");
  const [storyStyle, setStoryStyle] = useState<string>(STORY_STYLE_PRESETS[0]);
  const [socialStyle, setSocialStyle] = useState<string>(SOCIAL_STYLE_PRESETS[0]);
  const [durationPreset, setDurationPreset] = useState<StoryDurationPreset>("1m_6");
  const [aspectRatio, setAspectRatio] = useState<CreatorAspectRatio>("9:16");
  const [contentGoal, setContentGoal] = useState<ContentGoal>("engagement");

  // Browser-local BYOK Gemini key state (alice_byok_keys_v1)
  const [localGeminiKey, setLocalGeminiKey] = useState("");
  const [byokInput, setByokInput] = useState("");
  const [byokOpen, setByokOpen] = useState(false);

  const [generating, setGenerating] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [needsAuth, setNeedsAuth] = useState(false);
  const [rateLimited, setRateLimited] = useState(false);
  const [narrationCopied, setNarrationCopied] = useState(false);
  const [outputState, setOutputState] = useState<{
    mode: CreatorMode;
    result: StoryCreatorOutput | SocialCreatorOutput;
    keySource: "byok" | "server" | "mock";
    provider?: string;
    failoverUsed?: boolean;
  } | null>(
    initialResult
      ? {
          mode: initialResult.mode,
          result: initialResult.result,
          keySource: initialResult.keySource ?? "mock",
          provider: initialResult.provider,
          failoverUsed: initialResult.failoverUsed,
        }
      : null,
  );

  useEffect(() => {
    const keys = readLocalByokKeys();
    setLocalGeminiKey(keys.geminiApiKey);
    setByokInput(keys.geminiApiKey);
  }, []);

  const hasByok = useMemo(
    () => hasLocalGeminiKey({ geminiApiKey: localGeminiKey, sttProvider: "groq", sttApiKey: "" }),
    [localGeminiKey],
  );

  const activeStyle = mode === "story" ? storyStyle : socialStyle;
  const styleOptions = mode === "story" ? STORY_STYLE_PRESETS : SOCIAL_STYLE_PRESETS;

  function handleSaveLocalByok() {
    const updated = writeLocalByokKeys({ geminiApiKey: byokInput });
    setLocalGeminiKey(updated.geminiApiKey);
    setByokInput(updated.geminiApiKey);
    setByokOpen(false);
    setRateLimited(false);
    setErrorText(null);
  }

  function handleClearLocalByok() {
    const updated = writeLocalByokKeys({ geminiApiKey: "" });
    setLocalGeminiKey(updated.geminiApiKey);
    setByokInput("");
  }

  async function handleGenerate() {
    const trimmed = topic.trim();
    if (trimmed.length < 2) {
      setErrorText(t.errors.VALIDATION_FAILED);
      return;
    }

    setGenerating(true);
    setErrorText(null);
    setNeedsAuth(false);
    setRateLimited(false);

    const localAllKeys = readLocalByokKeys();
    const endpoint = mode === "story" ? "/api/tools/story/generate" : "/api/tools/content/generate";
    const res = await apiFetch<CreatorGenerateApiResponse>(endpoint, {
      method: "POST",
      body: JSON.stringify({
        mode,
        topic: trimmed,
        language,
        stylePreset: activeStyle,
        durationPreset,
        aspectRatio,
        goal: contentGoal,
        ...(localGeminiKey.trim() ? { byokGeminiKey: localGeminiKey.trim() } : {}),
        localByokKeys: localAllKeys,
      }),
    });

    setGenerating(false);

    if (!res.ok) {
      if (res.status === 401) {
        setNeedsAuth(true);
        setErrorText(t["creator.authNotice"]);
        return;
      }
      if (res.status === 429) {
        setRateLimited(true);
        setByokOpen(true);
        setErrorText(t["creator.rateLimitAdvice"]);
        return;
      }
      setErrorText(res.error.error || t.errors.INTERNAL);
      return;
    }

    setOutputState({
      mode: res.data.mode,
      result: res.data.result,
      keySource: res.data.keySource,
      provider: res.data.provider,
      failoverUsed: res.data.failoverUsed,
    });
  }

  function handleDownloadFile(content: string, ext: "md" | "json", mime: string) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `alice-creator-${outputState?.mode ?? mode}.${ext}`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const thumbnailHandoffHref = useMemo(() => {
    if (!outputState) {
      return buildThumbnailHandoffUrl({
        title: topic.trim() || "MOVIE RECAP",
        badge: "EP-01",
        ratio: aspectRatio,
      });
    }
    if (outputState.mode === "story") {
      const st = outputState.result as StoryCreatorOutput;
      return buildThumbnailHandoffUrl({
        title: st.titles[0] ?? topic,
        badge: st.badgeSuggestion,
        ratio: aspectRatio,
      });
    }
    const soc = outputState.result as SocialCreatorOutput;
    return buildThumbnailHandoffUrl({
      title: soc.thumbnailTitle,
      badge: "FULL RECAP",
      ratio: aspectRatio,
    });
  }, [aspectRatio, outputState, topic]);

  const narrationForStudio = useMemo(() => {
    if (!outputState) return "";
    return extractNarrationForStudio(outputState.mode, outputState.result);
  }, [outputState]);

  async function handleCopyNarrationForStudio() {
    if (!narrationForStudio) return;
    try {
      await navigator.clipboard.writeText(narrationForStudio);
      setNarrationCopied(true);
      setTimeout(() => setNarrationCopied(false), 2500);
    } catch {
      // Ignore clipboard denials in non-HTTPS test environments
    }
  }

  return (
    <div className="space-y-5 overflow-x-hidden pb-10">
      {/* Header + Local BYOK Status Pill */}
      <div className="studio-card space-y-3 p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-[var(--alice-primary)]/15 text-[var(--alice-link)]">
                <IconSparkles className="h-4 w-4" />
              </span>
              <h1 className="text-lg font-bold tracking-tight text-brand-foreground sm:text-xl">
                {t["creator.title"]}
              </h1>
              <span className="rounded-full border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-2.5 py-0.5 text-[11px] font-semibold text-[var(--alice-link)]">
                {t["creator.zeroComputeBadge"]}
              </span>
            </div>
            <p className="text-xs leading-relaxed text-brand-muted sm:text-sm">
              {t["creator.subtitle"]}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span
              data-testid="creator-byok-pill"
              className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[11px] font-semibold ${
                hasByok
                  ? "border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 text-[var(--alice-link)]"
                  : "border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 text-[var(--alice-link)]"
              }`}
            >
              <IconKey className="h-3 w-3" />
              <span>
                {hasByok
                  ? `${t["creator.byokActiveBadge"]} (${maskApiKeyPreview(localGeminiKey)})`
                  : t["creator.serverFreeBadge"]}
              </span>
            </span>
            <button
              type="button"
              data-testid="creator-byok-toggle"
              onClick={() => setByokOpen((v) => !v)}
              className="studio-btn-secondary !px-3 !py-1.5 !text-xs"
            >
              <IconKey className="h-3.5 w-3.5 text-[var(--alice-link)]" />
              {t["creator.byokConfigureBtn"]}
            </button>
          </div>
        </div>

        {/* Inline Local BYOK Quick Key Drawer */}
        {byokOpen ? (
          <div
            data-testid="creator-byok-drawer"
            className="studio-subcard space-y-2.5 border-[var(--alice-accent)]/55 bg-[var(--alice-accent)]/20/[0.06] p-3.5 text-xs"
          >
            <p className="text-brand-muted">{t["creator.byokHint"]}</p>
            <div className="flex flex-col gap-2 sm:flex-row">
              <input
                type="password"
                value={byokInput}
                onChange={(e) => setByokInput(e.target.value)}
                placeholder={t["creator.byokPlaceholder"]}
                className="studio-input flex-1"
              />
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleSaveLocalByok}
                  className="studio-btn-primary !px-3.5 !py-2 !text-xs"
                >
                  {t["creator.byokSaveBtn"]}
                </button>
                {hasByok ? (
                  <button
                    type="button"
                    onClick={handleClearLocalByok}
                    className="studio-btn-secondary !px-3 !py-2 !text-xs"
                  >
                    {t["creator.byokClearBtn"]}
                  </button>
                ) : null}
              </div>
            </div>
          </div>
        ) : null}
      </div>

      {/* 2-Tab Mode Switcher + Prompt Builder Form */}
      <div className="studio-card space-y-4 p-4 sm:p-5">
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <button
            type="button"
            data-testid="creator-tab-story"
            onClick={() => setMode("story")}
            className={`rounded-xl border px-3.5 py-2.5 text-left text-xs font-semibold whitespace-nowrap leading-relaxed transition ${
              mode === "story"
                ? "border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 text-brand-foreground shadow-sm"
                : "border-white/10 bg-white/[0.03] text-brand-muted hover:border-white/25 hover:text-brand-foreground"
            }`}
          >
            {t["creator.tabStory"]}
          </button>
          <button
            type="button"
            data-testid="creator-tab-social"
            onClick={() => setMode("social")}
            className={`rounded-xl border px-3.5 py-2.5 text-left text-xs font-semibold whitespace-nowrap leading-relaxed transition ${
              mode === "social"
                ? "border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 text-brand-foreground shadow-sm"
                : "border-white/10 bg-white/[0.03] text-brand-muted hover:border-white/25 hover:text-brand-foreground"
            }`}
          >
            {t["creator.tabSocial"]}
          </button>
        </div>

        <label className="block space-y-1.5 text-xs">
          <span className="font-semibold text-brand-muted">{t["creator.topicLabel"]}</span>
          <textarea
            lang="my"
            rows={3}
            value={topic}
            onChange={(e) => setTopic(e.target.value)}
            placeholder={
              mode === "story"
                ? t["creator.topicStoryPlaceholder"]
                : t["creator.topicSocialPlaceholder"]
            }
            className="studio-input leading-relaxed"
          />
        </label>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
          {/* Style Preset */}
          <label className="block space-y-1 text-xs">
            <span className="font-medium text-brand-muted">{t["creator.styleLabel"]}</span>
            <select
              value={activeStyle}
              onChange={(e) => {
                if (mode === "story") setStoryStyle(e.target.value);
                else setSocialStyle(e.target.value);
              }}
              className="studio-input"
            >
              {styleOptions.map((opt) => (
                <option key={opt} value={opt}>
                  {opt}
                </option>
              ))}
            </select>
          </label>

          {/* Story Duration */}
          <label className="block space-y-1 text-xs">
            <span className="font-medium text-brand-muted">{t["creator.durationLabel"]}</span>
            <select
              value={durationPreset}
              onChange={(e) => setDurationPreset(e.target.value as StoryDurationPreset)}
              className="studio-input"
            >
              <option value="1m_6">{t["creator.duration1m"]}</option>
              <option value="3m_12">{t["creator.duration3m"]}</option>
            </select>
          </label>

          {/* Language Toggle */}
          <div className="space-y-1 text-xs">
            <span className="block font-medium text-brand-muted">{t["creator.languageLabel"]}</span>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => setLanguage("my")}
                className={`rounded-lg border px-2 py-2 text-center font-medium whitespace-nowrap leading-relaxed transition ${
                  language === "my"
                    ? "border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 text-brand-foreground"
                    : "border-white/12 bg-white/[0.03] text-brand-muted"
                }`}
              >
                {t["creator.langMy"]}
              </button>
              <button
                type="button"
                onClick={() => setLanguage("en")}
                className={`rounded-lg border px-2 py-2 text-center font-medium whitespace-nowrap leading-relaxed transition ${
                  language === "en"
                    ? "border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 text-brand-foreground"
                    : "border-white/12 bg-white/[0.03] text-brand-muted"
                }`}
              >
                {t["creator.langEn"]}
              </button>
            </div>
          </div>

          {/* Aspect Ratio */}
          <div className="space-y-1 text-xs">
            <span className="block font-medium text-brand-muted">{t["creator.aspectRatioLabel"]}</span>
            <div className="grid grid-cols-4 gap-1.5">
              {CREATOR_ASPECT_RATIOS.map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => setAspectRatio(r)}
                  className={`rounded-lg border px-2 py-2 text-center font-bold whitespace-nowrap leading-relaxed transition ${
                    aspectRatio === r
                      ? "border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 text-brand-foreground"
                      : "border-white/12 bg-white/[0.03] text-brand-muted"
                  }`}
                >
                  {r}
                </button>
              ))}
            </div>
          </div>

          {mode === "social" ? (
            <label className="block space-y-1 text-xs">
              <span className="font-medium text-[var(--alice-fg)]">{t["creator.goalLabel"]}</span>
              <select value={contentGoal} onChange={(event) => setContentGoal(event.target.value as ContentGoal)} className="studio-input whitespace-nowrap leading-relaxed">
                {CONTENT_GOALS.map((goal) => (
                  <option key={goal} value={goal}>{t[`creator.goal.${goal}`]}</option>
                ))}
              </select>
            </label>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <button
            type="button"
            data-testid="creator-generate-btn"
            disabled={generating || topic.trim().length < 2}
            onClick={() => void handleGenerate()}
            className="studio-btn-primary w-full sm:w-auto"
          >
            <IconSparkles className="h-4 w-4" />
            {generating ? t["creator.generatingBtn"] : t["creator.generateBtn"]}
          </button>

          <a
            href={thumbnailHandoffHref}
            className="studio-btn-secondary text-xs"
          >
            <span>{t["creator.sendToThumbnail"]}</span>
            <IconExternalLink className="h-3.5 w-3.5" />
          </a>
        </div>

        {errorText ? (
          <div
            role="alert"
            className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 text-xs ${
              rateLimited
                ? "border-[var(--alice-accent)]/55 bg-[var(--alice-accent)]/20 text-[var(--alice-link)]"
                : "border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 text-[var(--alice-link)]"
            }`}
          >
            <span className="flex items-center gap-2">
              <IconAlert className="h-4 w-4 shrink-0" />
              <span>{errorText}</span>
            </span>
            {needsAuth ? (
              <a href="/login" className="studio-btn-secondary !px-2.5 !py-1 !text-[11px]">
                {t["auth.signin"]}
              </a>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* Generated Output Cards */}
      {outputState ? (
        <div className="space-y-4">
          <FallbackAttributionPill keySource={outputState.keySource} provider={outputState.provider} fallbackUsed={outputState.failoverUsed} />
          {/* Cross-Tool Handoff & Export Strip */}
          <div className="studio-card flex flex-wrap items-center justify-between gap-2.5 p-4 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <a
                href={thumbnailHandoffHref}
                data-testid="handoff-thumbnail-link"
                className="studio-btn-primary !px-3.5 !py-2 !text-xs"
              >
                <span>{t["creator.sendToThumbnail"]}</span>
                <IconExternalLink className="h-3.5 w-3.5" />
              </a>

              <button
                type="button"
                data-testid="copy-narration-btn"
                onClick={() => void handleCopyNarrationForStudio()}
                className="studio-btn-secondary !border-[var(--alice-primary)]/40 !px-3 !py-2 !text-xs !text-[var(--alice-link)]"
              >
                {narrationCopied ? (
                  <>
                    <IconCheck className="h-3.5 w-3.5 text-[var(--alice-link)]" />
                    <span>{t["common.copied"]}</span>
                  </>
                ) : (
                  <span>{t["creator.copyForStudio"]}</span>
                )}
              </button>

              <a
                href="/studio"
                className="studio-btn-secondary !px-3 !py-2 !text-xs"
              >
                <span>{t["creator.openStudio"]}</span>
                <IconExternalLink className="h-3.5 w-3.5" />
              </a>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  handleDownloadFile(
                    formatCreatorMarkdown(outputState.mode, outputState.result, {
                      topic: topic || "Story",
                      stylePreset: activeStyle,
                      aspectRatio,
                    }),
                    "md",
                    "text/markdown;charset=utf-8",
                  )
                }
                className="studio-btn-secondary !px-3 !py-1.5 !text-xs"
              >
                <IconDownload className="h-3.5 w-3.5" />
                {t["creator.exportMarkdown"]}
              </button>
              <button
                type="button"
                onClick={() =>
                  handleDownloadFile(
                    JSON.stringify(outputState.result, null, 2),
                    "json",
                    "application/json;charset=utf-8",
                  )
                }
                className="studio-btn-secondary !px-3 !py-1.5 !text-xs"
              >
                <IconDownload className="h-3.5 w-3.5" />
                {t["creator.exportJson"]}
              </button>
            </div>
          </div>

          {outputState.mode === "story" ? (
            (() => {
              const story = outputState.result as StoryCreatorOutput;
              const bibleText = story.characterBible
                .map(
                  (c) =>
                    `${c.name} (${c.role})\n- Visual Traits: ${c.visualTraits}\n- Clothing: ${c.clothing}`,
                )
                .join("\n\n");

              return (
                <div className="space-y-4">
                  {/* Titles & Badge */}
                  <div className="studio-card space-y-3 p-4 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <h2 className="text-sm font-bold text-brand-foreground">{t["creator.titlesLabel"]}</h2>
                      <span className="rounded-full border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-2.5 py-0.5 font-bold text-[var(--alice-link)]">
                        {story.badgeSuggestion}
                      </span>
                    </div>
                    <div className="space-y-2">
                      {story.titles.map((titleItem, i) => (
                        <div
                          key={i}
                          className="studio-subcard flex items-center justify-between gap-2 p-2.5"
                        >
                          <span lang="my" className="font-medium text-brand-muted">
                            {titleItem}
                          </span>
                          <CopyButton
                            text={titleItem}
                            label={t["common.copy"]}
                            copiedLabel={t["common.copied"]}
                          />
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Character Bible */}
                  <div className="studio-card space-y-3 p-4 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h2 className="text-sm font-bold text-brand-foreground">
                        {t["creator.characterBibleLabel"]}
                      </h2>
                      <CopyButton
                        text={bibleText}
                        label={t["creator.copyBible"]}
                        copiedLabel={t["common.copied"]}
                      />
                    </div>
                    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                      {story.characterBible.map((c, idx) => (
                        <div key={idx} className="studio-subcard space-y-1.5 p-3">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-bold text-[var(--alice-link)]">{c.name}</span>
                            <span className="rounded bg-white/10 px-2 py-0.5 text-[10px] text-brand-muted">
                              {c.role}
                            </span>
                          </div>
                          <p className="leading-relaxed text-brand-muted">{c.visualTraits}</p>
                          <p className="text-brand-muted">Outfit: {c.clothing}</p>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Scene-by-Scene Storyboard */}
                  <div className="studio-card space-y-3 p-4 text-xs">
                    <h2 className="text-sm font-bold text-brand-foreground">{t["creator.scenesLabel"]}</h2>
                    <div className="grid grid-cols-1 gap-3">
                      {story.scenes.map((sc) => (
                        <div key={sc.sceneNumber} className="studio-subcard space-y-2.5 p-3.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="rounded-lg bg-[var(--alice-primary)]/15 px-2.5 py-1 font-bold text-[var(--alice-link)]">
                              Scene {sc.sceneNumber} · {sc.durationSec}s
                            </span>
                          </div>

                          <div className="space-y-1">
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-semibold text-brand-muted">
                                {t["creator.narrationLabel"]}
                              </span>
                              <CopyButton
                                text={sc.narration}
                                label={t["common.copy"]}
                                copiedLabel={t["common.copied"]}
                              />
                            </div>
                            <p lang="my" className="rounded-lg bg-black/40 p-2.5 leading-relaxed text-white/95">
                              {sc.narration}
                            </p>
                          </div>

                          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
                            <div className="space-y-1">
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-semibold text-[var(--alice-link)]">
                                  {t["creator.imagePromptLabel"]}
                                </span>
                                <CopyButton
                                  text={sc.imagePrompt}
                                  label={t["common.copy"]}
                                  copiedLabel={t["common.copied"]}
                                />
                              </div>
                              <p className="rounded-lg bg-black/40 p-2.5 font-mono text-[11px] leading-relaxed text-brand-muted">
                                {sc.imagePrompt}
                              </p>
                            </div>

                            <div className="space-y-1">
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-semibold text-[var(--alice-link)]">
                                  {t["creator.motionPromptLabel"]}
                                </span>
                                <CopyButton
                                  text={sc.motionPrompt}
                                  label={t["common.copy"]}
                                  copiedLabel={t["common.copied"]}
                                />
                              </div>
                              <p className="rounded-lg bg-black/40 p-2.5 font-mono text-[11px] leading-relaxed text-brand-muted">
                                {sc.motionPrompt}
                              </p>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Poster Prompt */}
                  <div className="studio-card space-y-2 p-4 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <h2 className="text-sm font-bold text-brand-foreground">
                        {t["creator.posterPromptLabel"]}
                      </h2>
                      <CopyButton
                        text={story.posterPrompt}
                        label={t["common.copy"]}
                        copiedLabel={t["common.copied"]}
                      />
                    </div>
                    <p className="rounded-lg bg-black/40 p-3 font-mono text-[11px] leading-relaxed text-brand-muted">
                      {story.posterPrompt}
                    </p>
                  </div>
                </div>
              );
            })()
          ) : (
            (() => {
              const soc = outputState.result as SocialCreatorOutput;
              const tagsText = soc.hashtags.join(" ");

              return (
                <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                  <div className="studio-card space-y-2 p-4 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <h2 className="text-sm font-bold text-[var(--alice-link)]">
                        {t["creator.socialHookLabel"]}
                      </h2>
                      <CopyButton
                        text={soc.hook}
                        label={t["common.copy"]}
                        copiedLabel={t["common.copied"]}
                      />
                    </div>
                    <p lang="my" className="rounded-lg bg-black/40 p-3 text-sm leading-relaxed text-white">
                      {soc.hook}
                    </p>
                  </div>

                  <div className="studio-card space-y-2 p-4 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <h2 className="text-sm font-bold text-[var(--alice-link)]">
                        {t["creator.thumbnailTitleLabel"]}
                      </h2>
                      <CopyButton
                        text={soc.thumbnailTitle}
                        label={t["common.copy"]}
                        copiedLabel={t["common.copied"]}
                      />
                    </div>
                    <p lang="my" className="rounded-lg bg-black/40 p-3 text-sm font-bold text-white">
                      {soc.thumbnailTitle}
                    </p>
                  </div>

                  <div className="studio-card space-y-2 p-4 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <h2 className="text-sm font-bold text-brand-foreground">
                        {t["creator.socialPostLabel"]}
                      </h2>
                      <CopyButton
                        text={soc.postBody}
                        label={t["common.copy"]}
                        copiedLabel={t["common.copied"]}
                      />
                    </div>
                    <p lang="my" className="whitespace-pre-line rounded-lg bg-black/40 p-3 leading-relaxed text-brand-muted">
                      {soc.postBody}
                    </p>
                  </div>

                  <div className="studio-card space-y-2 p-4 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <h2 className="text-sm font-bold text-[var(--alice-link)]">
                        {t["creator.socialScriptLabel"]}
                      </h2>
                      <CopyButton
                        text={soc.narrationScript}
                        label={t["common.copy"]}
                        copiedLabel={t["common.copied"]}
                      />
                    </div>
                    <p lang="my" className="whitespace-pre-line rounded-lg bg-black/40 p-3 leading-relaxed text-brand-muted">
                      {soc.narrationScript}
                    </p>
                  </div>

                  <div className="studio-card space-y-2 p-4 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <h2 className="text-sm font-bold text-[var(--alice-link)]">
                        {t["creator.hashtagsLabel"]}
                      </h2>
                      <CopyButton
                        text={tagsText}
                        label={t["common.copy"]}
                        copiedLabel={t["common.copied"]}
                      />
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {soc.hashtags.map((tag) => (
                        <span
                          key={tag}
                          className="rounded-lg border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-2.5 py-1 text-[var(--alice-link)]"
                        >
                          {tag}
                        </span>
                      ))}
                    </div>
                  </div>

                  <div className="studio-card space-y-2 p-4 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <h2 className="text-sm font-bold text-[var(--alice-link)]">
                        {t["creator.companionImageLabel"]}
                      </h2>
                      <CopyButton
                        text={soc.companionImagePrompt}
                        label={t["common.copy"]}
                        copiedLabel={t["common.copied"]}
                      />
                    </div>
                    <p className="rounded-lg bg-black/40 p-3 font-mono text-[11px] leading-relaxed text-brand-muted">
                      {soc.companionImagePrompt}
                    </p>
                  </div>
                </div>
              );
            })()
          )}
        </div>
      ) : null}
    </div>
  );
}
