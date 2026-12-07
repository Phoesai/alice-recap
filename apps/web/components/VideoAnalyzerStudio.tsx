"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import type { VideoAnalyzerResult } from "@alice/ai";
import type { Locale } from "@alice/core/i18n";
import { apiFetch } from "@/lib/client-api";
import { dictionary } from "@/lib/i18n";
import { recordRecentTool } from "@/lib/tool-registry";

type VideoAnalyzerProject = VideoAnalyzerResult & {
  id: string;
  sourceName: string;
  sourceUrl?: string;
  createdAt: string;
  updatedAt: string;
  transcriptionProvider: string;
  transcriptStatus: "success" | "failed";
  transcriptError?: string;
};

type RecentProject = {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  durationSeconds: number;
  characterCount: number;
  sceneCount: number;
  provider: string;
};

type SourceMode = "upload" | "link";

type ReplacementPreset = {
  id: string;
  nameKey: string;
  descriptionKey: string;
};

const replacementPresets: ReplacementPreset[] = [
  { id: "young-heroine", nameKey: "analyzer.presetHeroine", descriptionKey: "analyzer.presetHeroineDescription" },
  { id: "young-hero", nameKey: "analyzer.presetHero", descriptionKey: "analyzer.presetHeroDescription" },
  { id: "older-mentor", nameKey: "analyzer.presetMentor", descriptionKey: "analyzer.presetMentorDescription" },
  { id: "animal-companion", nameKey: "analyzer.presetCompanion", descriptionKey: "analyzer.presetCompanionDescription" },
];

const promptBlockKeys = [
  ["videoStyle", "analyzer.block.videoStyle"],
  ["characterDetail", "analyzer.block.characterDetail"],
  ["action", "analyzer.block.action"],
  ["dialogue", "analyzer.block.dialogue"],
  ["camera", "analyzer.block.camera"],
  ["imagePrompt", "analyzer.block.imagePrompt"],
] as const;

function formatTime(seconds: number): string {
  const total = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const minutes = Math.floor(total / 60);
  const remainder = total % 60;
  return `${String(minutes).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`;
}

function formatDate(date: string, locale: Locale): string {
  const parsed = new Date(date);
  return Number.isNaN(parsed.getTime())
    ? date
    : parsed.toLocaleString(locale === "my" ? "my-MM" : "en-US", {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      });
}

function downloadText(filename: string, content: string, contentType: string): void {
  const blob = new Blob([content], { type: contentType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

function exportableProject(project: VideoAnalyzerProject) {
  return {
    title: project.title,
    durationSeconds: project.durationSeconds,
    transcript: project.transcript,
    transcriptLanguage: project.transcriptLanguage,
    provider: project.provider,
    transcriptionProvider: project.transcriptionProvider,
    transcriptStatus: project.transcriptStatus,
    transcriptError: project.transcriptError,
    sourceName: project.sourceName,
    sourceUrl: project.sourceUrl,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
    characters: project.characters,
    scenes: project.scenes,
  };
}

function projectMarkdown(project: VideoAnalyzerProject, locale: Locale): string {
  const title = project.title || "Untitled video";
  const blocks = [
    `# ${title}`,
    "",
    `- ${locale === "my" ? "ကြာချိန်" : "Duration"}: ${formatTime(project.durationSeconds)}`,
    `- ${locale === "my" ? "ဇာတ်ကောင်" : "Characters"}: ${project.characters.length}`,
    `- ${locale === "my" ? "ဇာတ်ဝင်ခန်း" : "Scenes"}: ${project.scenes.length}`,
    "",
    `## ${locale === "my" ? "ဇာတ်ကောင်များ" : "Characters"}`,
    ...project.characters.map((character) => `- **${character.name}** — ${character.description}`),
    "",
    `## ${locale === "my" ? "ဇာတ်ဝင်ခန်းများ" : "Scenes"}`,
  ];
  for (const scene of project.scenes) {
    blocks.push(
      "",
      `### ${String(scene.sceneNumber).padStart(2, "0")} · ${formatTime(scene.startSec)}–${formatTime(scene.endSec)}`,
      "",
      `**VIDEO STYLE**  \n${scene.videoStyle}`,
      "",
      `**CHARACTER DETAIL**  \n${scene.characterDetail}`,
      "",
      `**ACTION**  \n${scene.action}`,
      "",
      `**DIALOGUE**  \n${scene.dialogue || "—"}`,
      "",
      `**CAMERA**  \n${scene.camera}`,
      "",
      `**IMAGE PROMPT**  \n${scene.imagePrompt}`,
    );
  }
  if (project.transcript.trim()) {
    blocks.push("", `## ${locale === "my" ? "အသံစာသား" : "Transcript"}`, "", project.transcript);
  }
  return `${blocks.join("\n")}\n`;
}

export function VideoAnalyzerStudio({ locale }: { locale: Locale }) {
  const t: Record<string, any> = dictionary(locale) as unknown as Record<string, any>;
  const [sourceMode, setSourceMode] = useState<SourceMode>("upload");
  const [file, setFile] = useState<File | null>(null);
  const [videoUrl, setVideoUrl] = useState("");
  const [title, setTitle] = useState("");
  const [project, setProject] = useState<VideoAnalyzerProject | null>(null);
  const [recentProjects, setRecentProjects] = useState<RecentProject[]>([]);
  const [loadingRecent, setLoadingRecent] = useState(true);
  const [busy, setBusy] = useState(false);
  const [loadingProjectId, setLoadingProjectId] = useState<string | null>(null);
  const [replaceBusy, setReplaceBusy] = useState(false);
  const [replaceTarget, setReplaceTarget] = useState<VideoAnalyzerProject["characters"][number] | null>(null);
  const [replacementName, setReplacementName] = useState("");
  const [replacementDescription, setReplacementDescription] = useState("");
  const [selectedPresetId, setSelectedPresetId] = useState("");
  const [openSceneIds, setOpenSceneIds] = useState<Set<string>>(() => new Set());
  const [copiedBlockId, setCopiedBlockId] = useState<string | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [noticeText, setNoticeText] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    recordRecentTool("analyzer");
    let active = true;
    void apiFetch<{ recentProjects: RecentProject[] }>("/api/tools/video-analyzer").then((result) => {
      if (!active) return;
      if (result.ok && Array.isArray(result.data.recentProjects)) {
        setRecentProjects(result.data.recentProjects);
      }
      setLoadingRecent(false);
    });
    return () => {
      active = false;
    };
  }, []);

  function openProject(next: VideoAnalyzerProject) {
    setProject(next);
    setFile(null);
    if (next.sourceUrl) {
      setSourceMode("link");
      setVideoUrl(next.sourceUrl);
    } else {
      setSourceMode("upload");
      setVideoUrl("");
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
    setOpenSceneIds(new Set(next.scenes[0] ? [next.scenes[0].id] : []));
    setErrorText(null);
    setNoticeText(null);
  }

  async function refreshRecentProjects() {
    const result = await apiFetch<{ recentProjects: RecentProject[] }>("/api/tools/video-analyzer");
    if (result.ok && Array.isArray(result.data.recentProjects)) {
      setRecentProjects(result.data.recentProjects);
    }
  }

  async function analyzeVideo(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrorText(null);
    setNoticeText(null);
    if (sourceMode === "upload" && !file) {
      setErrorText(t["analyzer.fileRequired"]);
      return;
    }
    if (sourceMode === "link" && !videoUrl.trim()) {
      setErrorText(t["analyzer.linkRequired"]);
      return;
    }

    setBusy(true);
    let body: BodyInit;
    if (sourceMode === "upload") {
      const formData = new FormData();
      if (file) formData.append("file", file);
      if (title.trim()) formData.append("title", title.trim());
      body = formData;
    } else {
      body = JSON.stringify({ url: videoUrl.trim(), ...(title.trim() ? { title: title.trim() } : {}) });
    }
    const result = await apiFetch<{ project: VideoAnalyzerProject }>("/api/tools/video-analyzer", {
      method: "POST",
      body,
    });
    setBusy(false);
    if (!result.ok) {
      setErrorText(result.error.error || t["analyzer.analysisFailed"]);
      return;
    }
    openProject(result.data.project);
    setNoticeText(t["analyzer.analysisComplete"]);
    await refreshRecentProjects();
  }

  async function loadRecentProject(projectId: string) {
    setLoadingProjectId(projectId);
    setErrorText(null);
    setNoticeText(null);
    const result = await apiFetch<{ project: VideoAnalyzerProject }>(
      `/api/tools/video-analyzer?id=${encodeURIComponent(projectId)}`,
    );
    setLoadingProjectId(null);
    if (!result.ok) {
      setErrorText(result.error.error || t["analyzer.projectLoadFailed"]);
      return;
    }
    openProject(result.data.project);
  }

  function startNewAnalysis() {
    setProject(null);
    setFile(null);
    setVideoUrl("");
    setTitle("");
    setErrorText(null);
    setNoticeText(null);
    setOpenSceneIds(new Set());
    if (fileInputRef.current) fileInputRef.current.value = "";
  }

  function toggleScene(sceneId: string) {
    setOpenSceneIds((current) => {
      const next = new Set(current);
      if (next.has(sceneId)) next.delete(sceneId);
      else next.add(sceneId);
      return next;
    });
  }

  async function copyBlock(blockId: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedBlockId(blockId);
      setNoticeText(t["analyzer.copied"]);
      setErrorText(null);
      window.setTimeout(() => setCopiedBlockId((current) => current === blockId ? null : current), 1_500);
    } catch {
      setErrorText(t["analyzer.copyFailed"]);
    }
  }

  function beginReplace(character: VideoAnalyzerProject["characters"][number]) {
    setReplaceTarget(character);
    setReplacementName("");
    setReplacementDescription("");
    setSelectedPresetId("");
    setErrorText(null);
    setNoticeText(null);
  }

  function chooseReplacementPreset(preset: ReplacementPreset) {
    setSelectedPresetId(preset.id);
    setReplacementName(t[preset.nameKey]);
    setReplacementDescription(t[preset.descriptionKey]);
    setErrorText(null);
  }

  function chooseCustomReplacement() {
    setSelectedPresetId("custom");
    setReplacementName("");
    setReplacementDescription("");
    setErrorText(null);
  }

  async function applyReplacement() {
    if (!project || !replaceTarget || !replacementDescription.trim()) return;
    setReplaceBusy(true);
    setErrorText(null);
    const result = await apiFetch<{ project: VideoAnalyzerProject }>("/api/tools/video-analyzer/replace", {
      method: "POST",
      body: JSON.stringify({
        projectId: project.id,
        characterId: replaceTarget.id,
        replacementName: replacementName.trim(),
        replacementDescription: replacementDescription.trim(),
      }),
    });
    setReplaceBusy(false);
    if (!result.ok) {
      setErrorText(result.error.error || t["analyzer.replaceFailed"]);
      return;
    }
    openProject(result.data.project);
    setReplaceTarget(null);
    setNoticeText(t["analyzer.replaceApplied"]);
    await refreshRecentProjects();
  }

  function exportJson() {
    if (!project) return;
    const filename = `${project.title || "video-analysis"}.json`.replace(/[\\/:*?"<>|]+/g, "-");
    downloadText(filename, `${JSON.stringify(exportableProject(project), null, 2)}\n`, "application/json;charset=utf-8");
  }

  function exportMarkdown() {
    if (!project) return;
    const filename = `${project.title || "video-analysis"}.md`.replace(/[\\/:*?"<>|]+/g, "-");
    downloadText(filename, projectMarkdown(project, locale), "text/markdown;charset=utf-8");
  }

  const pageHeader = (
    <header className="studio-card flex flex-wrap items-start justify-between gap-3 p-4">
      <div className="flex min-w-0 items-start gap-3">
        <span className="hub-icon-tile flex h-10 w-10 shrink-0 items-center justify-center rounded-xl" aria-hidden="true">
          <span className="text-sm font-bold leading-relaxed">AI</span>
        </span>
        <div className="min-w-0 space-y-1">
          <h1 className="text-lg font-bold leading-relaxed text-[var(--alice-fg)]">{t["analyzer.title"]}</h1>
          <p className="max-w-2xl text-xs leading-relaxed text-[var(--alice-muted)]">{t["analyzer.subtitle"]}</p>
        </div>
      </div>
      {project ? (
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={exportJson} className="studio-btn-secondary !px-3 !py-1.5 text-xs whitespace-nowrap leading-relaxed">{t["analyzer.exportJson"]}</button>
          <button type="button" onClick={exportMarkdown} className="studio-btn-secondary !px-3 !py-1.5 text-xs whitespace-nowrap leading-relaxed">{t["analyzer.exportMarkdown"]}</button>
          <button type="button" onClick={() => setOpenSceneIds(new Set())} className="studio-btn-secondary !px-3 !py-1.5 text-xs whitespace-nowrap leading-relaxed">{t["analyzer.collapseAll"]}</button>
          <button type="button" onClick={startNewAnalysis} className="studio-btn-secondary !px-3 !py-1.5 text-xs whitespace-nowrap leading-relaxed">{t["analyzer.newAnalysis"]}</button>
        </div>
      ) : null}
    </header>
  );

  return (
    <div className="mx-auto max-w-6xl space-y-4 pb-8">
      {pageHeader}
      {errorText && !replaceTarget ? (
        <p role="alert" className="studio-subcard px-3 py-2.5 text-xs leading-relaxed">{errorText}</p>
      ) : null}
      {noticeText && !replaceTarget ? (
        <p role="status" className="studio-subcard px-3 py-2.5 text-xs leading-relaxed">{noticeText}</p>
      ) : null}

      {!project ? (
        <>
          <form id="analyzer-form" onSubmit={(event) => void analyzeVideo(event)} className="studio-card space-y-4 p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <h2 className="text-sm font-semibold leading-relaxed text-[var(--alice-fg)]">{t["analyzer.sourceTitle"]}</h2>
                <p className="mt-1 text-xs leading-relaxed text-[var(--alice-muted)]">{t["analyzer.sourceHint"]}</p>
              </div>
              <div className="flex flex-wrap gap-2" role="tablist" aria-label={t["analyzer.sourceTitle"]}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={sourceMode === "upload"}
                  onClick={() => setSourceMode("upload")}
                  className={`studio-btn-secondary !px-3 !py-1.5 text-xs whitespace-nowrap leading-relaxed ${sourceMode === "upload" ? "!border-[var(--alice-primary)] !text-[var(--alice-primary)]" : ""}`}
                >
                  {t["analyzer.uploadTab"]}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={sourceMode === "link"}
                  onClick={() => setSourceMode("link")}
                  className={`studio-btn-secondary !px-3 !py-1.5 text-xs whitespace-nowrap leading-relaxed ${sourceMode === "link" ? "!border-[var(--alice-primary)] !text-[var(--alice-primary)]" : ""}`}
                >
                  {t["analyzer.linkTab"]}
                </button>
              </div>
            </div>

            {sourceMode === "upload" ? (
              <div className="studio-subcard flex flex-wrap items-center gap-3 p-3">
                <label htmlFor="analyzer-video-file" className="studio-btn-secondary cursor-pointer !px-3 !py-1.5 text-xs whitespace-nowrap leading-relaxed">
                  {t["analyzer.chooseFile"]}
                </label>
                <input
                  ref={fileInputRef}
                  id="analyzer-video-file"
                  type="file"
                  accept="video/mp4,video/quicktime,video/webm,video/x-matroska,video/x-msvideo,video/x-flv,.mp4,.mov,.webm,.mkv,.avi,.flv"
                  className="sr-only"
                  onChange={(event) => setFile(event.target.files?.[0] ?? null)}
                />
                <span className="min-w-0 flex-1 truncate text-xs leading-relaxed text-[var(--alice-fg)]">
                  {file?.name ?? t["analyzer.noFile"]}
                </span>
                <span className="text-[10px] leading-relaxed text-[var(--alice-muted)]">{t["analyzer.maxFileHint"]}</span>
              </div>
            ) : (
              <label className="block space-y-1.5 text-xs leading-relaxed">
                <span className="font-medium text-[var(--alice-fg)]">{t["analyzer.videoLinkLabel"]}</span>
                <input
                  type="url"
                  value={videoUrl}
                  onChange={(event) => setVideoUrl(event.target.value)}
                  placeholder={t["analyzer.videoLinkPlaceholder"]}
                  className="studio-input whitespace-nowrap leading-relaxed"
                  autoComplete="url"
                />
              </label>
            )}

            <div className="flex flex-wrap items-end gap-3">
              <label className="min-w-[220px] flex-1 space-y-1.5 text-xs leading-relaxed">
                <span className="font-medium text-[var(--alice-fg)]">{t["analyzer.titleLabel"]}</span>
                <input
                  type="text"
                  value={title}
                  onChange={(event) => setTitle(event.target.value.slice(0, 160))}
                  maxLength={160}
                  placeholder={t["analyzer.titlePlaceholder"]}
                  className="studio-input whitespace-nowrap leading-relaxed"
                />
              </label>
              <button type="submit" disabled={busy} className="studio-btn-primary whitespace-nowrap leading-relaxed disabled:opacity-50">
                {busy ? t["analyzer.analyzing"] : t["analyzer.analyzeButton"]}
              </button>
            </div>
          </form>

          <details className="studio-card p-4">
            <summary className="cursor-pointer list-none whitespace-nowrap text-sm font-semibold leading-relaxed text-[var(--alice-fg)]">
              {t["analyzer.recentProjects"]} · {loadingRecent ? "…" : recentProjects.length}
            </summary>
            <div className="mt-3 space-y-2">
              {recentProjects.length === 0 ? (
                <p className="text-xs leading-relaxed text-[var(--alice-muted)]">
                  {loadingRecent ? t["common.loading"] : t["analyzer.noRecentProjects"]}
                </p>
              ) : recentProjects.map((recent) => (
                <button
                  key={recent.id}
                  type="button"
                  onClick={() => void loadRecentProject(recent.id)}
                  disabled={loadingProjectId !== null}
                  className="studio-subcard flex w-full flex-wrap items-center justify-between gap-x-3 gap-y-1 p-3 text-left whitespace-nowrap leading-relaxed disabled:opacity-50"
                >
                  <span className="min-w-0 flex-1 truncate text-xs font-semibold text-[var(--alice-fg)]">{recent.title}</span>
                  <span className="text-[10px] text-[var(--alice-muted)]">{formatTime(recent.durationSeconds)} · {recent.sceneCount} {t["analyzer.sceneCount"]}</span>
                  <span className="text-[10px] text-[var(--alice-muted)]">{loadingProjectId === recent.id ? t["common.loading"] : formatDate(recent.updatedAt, locale)}</span>
                </button>
              ))}
            </div>
          </details>
        </>
      ) : (
        <>
          <section className="studio-card flex flex-wrap items-center justify-between gap-3 p-4">
            <div className="min-w-0 flex-1 space-y-1">
              <h2 className="truncate text-base font-bold leading-relaxed text-[var(--alice-fg)]">{project.title}</h2>
              <p className="truncate text-xs leading-relaxed text-[var(--alice-muted)]">{project.sourceName}</p>
              <div className="flex flex-wrap gap-x-3 gap-y-1 text-[10px] leading-relaxed text-[var(--alice-muted)]">
                <span>{formatTime(project.durationSeconds)}</span>
                <span>{project.characters.length} {t["analyzer.characterCount"]}</span>
                <span>{project.scenes.length} {t["analyzer.sceneCount"]}</span>
                <span>{t["analyzer.provider"]}: {project.provider}</span>
              </div>
            </div>
            <button type="button" onClick={() => setOpenSceneIds(new Set(project.scenes.map((scene) => scene.id)))} className="studio-btn-secondary !px-3 !py-1.5 text-xs whitespace-nowrap leading-relaxed">
              {t["analyzer.expandAll"]}
            </button>
          </section>

          <section className="studio-card space-y-3 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold leading-relaxed text-[var(--alice-fg)]">{t["analyzer.detectedCharacters"]}</h2>
                <p className="mt-0.5 text-xs leading-relaxed text-[var(--alice-muted)]">{t["analyzer.characterHint"]}</p>
              </div>
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              {project.characters.map((character) => (
                <article key={character.id} className="studio-subcard flex flex-wrap items-start justify-between gap-3 p-3">
                  <div className="min-w-0 flex-1 space-y-1">
                    <h3 className="truncate text-xs font-semibold leading-relaxed text-[var(--alice-fg)]">{character.name}</h3>
                    <p className="line-clamp-3 text-[11px] leading-relaxed text-[var(--alice-muted)]">{character.description}</p>
                    <p className="text-[10px] leading-relaxed text-[var(--alice-muted)]">{character.sceneCount} {t["analyzer.sceneCount"]}</p>
                  </div>
                  <button type="button" onClick={() => beginReplace(character)} className="studio-btn-secondary !px-3 !py-1.5 text-xs whitespace-nowrap leading-relaxed">
                    {t["analyzer.replaceButton"]}
                  </button>
                </article>
              ))}
            </div>
          </section>

          {project.transcriptStatus === "failed" ? (
            <div role="alert" className="studio-card space-y-2 border-amber-400/40 p-4">
              <p className="text-xs font-semibold text-brand-foreground">{project.transcriptError ?? "Transcript unavailable; analysis completed without a transcript."}</p>
              <p className="text-xs text-brand-muted">Retry using the selected upload or link above. If the source is no longer selected, choose it again first.</p>
              <button type="button" disabled={busy} onClick={() => (document.getElementById("analyzer-form") as HTMLFormElement | null)?.requestSubmit()} className="studio-btn-secondary !text-xs">
                {busy ? "Retrying transcription…" : "Retry analysis and transcription"}
              </button>
            </div>
          ) : null}
          {project.transcript.trim() ? (
            <details className="studio-card p-4">
              <summary className="cursor-pointer list-none whitespace-nowrap text-xs font-semibold leading-relaxed text-[var(--alice-fg)]">
                {t["analyzer.transcript"]} · {project.transcriptLanguage}
              </summary>
              <p className="mt-3 max-h-60 overflow-y-auto whitespace-pre-wrap text-xs leading-relaxed text-[var(--alice-muted)]">{project.transcript}</p>
            </details>
          ) : null}

          <section className="space-y-2" aria-label={t["analyzer.scenesTitle"]}>
            <div className="flex flex-wrap items-center justify-between gap-2 px-1">
              <h2 className="text-sm font-semibold leading-relaxed text-[var(--alice-fg)]">{t["analyzer.scenesTitle"]}</h2>
              <span className="text-xs leading-relaxed text-[var(--alice-muted)]">{project.scenes.length} {t["analyzer.sceneCount"]}</span>
            </div>
            {project.scenes.map((scene) => {
              const open = openSceneIds.has(scene.id);
              const sceneCharacters = project.characters
                .filter((character) => scene.characterIds.includes(character.id))
                .map((character) => character.name);
              const values: Record<(typeof promptBlockKeys)[number][0], string> = {
                videoStyle: scene.videoStyle,
                characterDetail: scene.characterDetail,
                action: scene.action,
                dialogue: scene.dialogue,
                camera: scene.camera,
                imagePrompt: scene.imagePrompt,
              };
              return (
                <article key={scene.id} className="studio-card overflow-hidden">
                  <button
                    type="button"
                    aria-expanded={open}
                    onClick={() => toggleScene(scene.id)}
                    className="flex w-full flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-2.5 text-left whitespace-nowrap leading-relaxed"
                  >
                    <span className="flex min-w-0 flex-1 items-center gap-2">
                      <span className="rounded-lg border border-[var(--alice-border)] px-2 py-0.5 text-[10px] font-semibold leading-relaxed text-[var(--alice-primary)]">{String(scene.sceneNumber).padStart(2, "0")}</span>
                      <span className="text-xs font-semibold leading-relaxed text-[var(--alice-fg)]">{t["analyzer.sceneLabel"]} {scene.sceneNumber}</span>
                      <span className="text-[10px] leading-relaxed text-[var(--alice-muted)]">{formatTime(scene.startSec)}–{formatTime(scene.endSec)}</span>
                    </span>
                    <span className="max-w-full truncate text-[10px] leading-relaxed text-[var(--alice-muted)]">
                      {sceneCharacters.join(" · ") || t["analyzer.noCharacter"]}
                    </span>
                    <span aria-hidden="true" className="text-xs leading-relaxed text-[var(--alice-muted)]">{open ? "−" : "+"}</span>
                  </button>
                  {open ? (
                    <div className="grid gap-2 border-t border-[var(--alice-border)] p-3 sm:grid-cols-2">
                      {promptBlockKeys.map(([field, labelKey]) => {
                        const value = values[field];
                        const copyId = `${scene.id}:${field}`;
                        return (
                          <section key={field} className="studio-subcard min-w-0 space-y-1.5 p-2.5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <h3 className="text-[10px] font-bold leading-relaxed tracking-wide text-[var(--alice-muted)]">{t[labelKey]}</h3>
                              <button
                                type="button"
                                onClick={() => void copyBlock(copyId, value)}
                                className="studio-btn-secondary !px-2 !py-1 text-[10px] whitespace-nowrap leading-relaxed"
                                aria-label={`${t["common.copy"]} ${t[labelKey]}`}
                              >
                                {copiedBlockId === copyId ? t["common.copied"] : t["common.copy"]}
                              </button>
                            </div>
                            <p className="whitespace-pre-wrap break-words text-xs leading-relaxed text-[var(--alice-fg)]">{value || "—"}</p>
                          </section>
                        );
                      })}
                    </div>
                  ) : null}
                </article>
              );
            })}
          </section>
        </>
      )}

      {replaceTarget && project ? (
        <div
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !replaceBusy) setReplaceTarget(null);
          }}
          className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-[var(--alice-bg)]/90 p-4 backdrop-blur-sm"
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="analyzer-replace-title"
            className="studio-card my-auto w-full max-w-2xl space-y-4 p-4 sm:p-5"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 space-y-1">
                <h2 id="analyzer-replace-title" className="text-base font-bold leading-relaxed text-[var(--alice-fg)]">{t["analyzer.replaceTitle"]}</h2>
                <p className="text-xs leading-relaxed text-[var(--alice-muted)]">{t["analyzer.replaceSubtitle"]}</p>
              </div>
              <button type="button" onClick={() => setReplaceTarget(null)} disabled={replaceBusy} className="studio-btn-secondary !px-3 !py-1.5 text-xs whitespace-nowrap leading-relaxed disabled:opacity-50">
                {t["common.close"]}
              </button>
            </div>

            <div className="studio-subcard space-y-1 p-3">
              <p className="text-xs font-semibold leading-relaxed text-[var(--alice-fg)]">{t["analyzer.replacing"]}: {replaceTarget.name}</p>
              <p className="line-clamp-2 text-[11px] leading-relaxed text-[var(--alice-muted)]">{replaceTarget.description}</p>
            </div>
            {errorText ? <p role="alert" className="studio-subcard px-3 py-2.5 text-xs leading-relaxed">{errorText}</p> : null}

            <div className="space-y-2">
              <h3 className="text-xs font-semibold leading-relaxed text-[var(--alice-fg)]">{t["analyzer.replacePresets"]}</h3>
              <div className="flex flex-wrap gap-2">
                {replacementPresets.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    aria-pressed={selectedPresetId === preset.id}
                    onClick={() => chooseReplacementPreset(preset)}
                    className={`studio-btn-secondary !px-3 !py-1.5 text-xs whitespace-nowrap leading-relaxed ${selectedPresetId === preset.id ? "!border-[var(--alice-primary)] !text-[var(--alice-primary)]" : ""}`}
                  >
                    {t[preset.nameKey]}
                  </button>
                ))}
                <button
                  type="button"
                  aria-pressed={selectedPresetId === "custom"}
                  onClick={chooseCustomReplacement}
                  className={`studio-btn-secondary !px-3 !py-1.5 text-xs whitespace-nowrap leading-relaxed ${selectedPresetId === "custom" ? "!border-[var(--alice-primary)] !text-[var(--alice-primary)]" : ""}`}
                >
                  {t["analyzer.customPreset"]}
                </button>
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <label className="space-y-1.5 text-xs leading-relaxed">
                <span className="font-medium text-[var(--alice-fg)]">{t["analyzer.replacementName"]}</span>
                <input
                  value={replacementName}
                  onChange={(event) => setReplacementName(event.target.value.slice(0, 120))}
                  maxLength={120}
                  placeholder={t["analyzer.replacementNamePlaceholder"]}
                  className="studio-input whitespace-nowrap leading-relaxed"
                />
              </label>
              <p className="self-end text-[11px] leading-relaxed text-[var(--alice-muted)]">{t["analyzer.replaceFieldsHint"]}</p>
            </div>
            <label className="block space-y-1.5 text-xs leading-relaxed">
              <span className="font-medium text-[var(--alice-fg)]">{t["analyzer.replacementDescription"]}</span>
              <textarea
                value={replacementDescription}
                onChange={(event) => setReplacementDescription(event.target.value.slice(0, 1_200))}
                maxLength={1_200}
                placeholder={t["analyzer.replacementDescriptionPlaceholder"]}
                className="studio-input min-h-28 resize-y leading-relaxed"
              />
            </label>
            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[var(--alice-border)] pt-3">
              <button type="button" onClick={() => setReplaceTarget(null)} disabled={replaceBusy} className="studio-btn-secondary whitespace-nowrap leading-relaxed disabled:opacity-50">
                {t["common.cancel"]}
              </button>
              <button type="button" onClick={() => void applyReplacement()} disabled={replaceBusy || !replacementDescription.trim()} className="studio-btn-primary whitespace-nowrap leading-relaxed disabled:opacity-50">
                {replaceBusy ? t["analyzer.applyingChanges"] : t["analyzer.applyChanges"]}
              </button>
            </div>
          </section>
        </div>
      ) : null}
    </div>
  );
}
