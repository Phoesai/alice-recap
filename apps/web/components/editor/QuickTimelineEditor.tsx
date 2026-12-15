"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DEFAULT_LOOK, lookSchema, type Look } from "@alice/core/look";
import type { Locale } from "@alice/core/i18n";
import { getLocalVideoFileForJob, jobVideoKey, saveLocalVideo } from "@/lib/local-video-store";
import { renderQuickTimelineWithFfmpegWasm } from "@/lib/render/ffmpeg-wasm";
import { renderInBrowserCanvas } from "@/lib/render/browser-hw";
import {
  getTextAnimationCssClass,
  getTextAnimationCssTiming,
  TEXT_ANIMATION_OPTIONS,
  type TextAnimationPreset,
} from "@/lib/editor/text-animations";
import {
  formatCueSeconds,
  parseCueSeconds,
  parseQuickTimelineSrt,
  serializeQuickTimelineSrt,
  shiftQuickTimelineCues,
  updateQuickTimelineCueTime,
  type CueTimeField,
  type QuickTimelineCue,
} from "@/lib/editor/quick-timeline";

type RecentJob = {
  id: string;
  sourceName: string | null;
  mode: string;
  status: string;
  stage?: string | null;
  hasSrt?: boolean;
  hasAudio?: boolean;
  hasVideo?: boolean;
};

type JobSourceBundle = {
  videoUrl: string | null;
  audioUrl: string | null;
  srtUrl?: string | null;
  mode?: string;
  sourceKind?: string;
  lang?: string;
  look?: unknown;
  dimensions?: { width: number; height: number };
  durationSeconds?: number;
  sourceSeconds?: number | null;
  sourceSize?: number | null;
  script?: { narrationSeconds?: number } | null;
};

async function getDownloadUrl(jobId: string, kind: "narration" | "srt"): Promise<string | null> {
  const response = await fetch(`/api/jobs/${encodeURIComponent(jobId)}/download-url?kind=${kind}`, {
    credentials: "same-origin",
    cache: "no-store",
  });
  if (!response.ok) return null;
  const payload = (await response.json()) as { url?: string };
  return payload.url ?? null;
}

async function fetchAsset(url: string, signal?: AbortSignal): Promise<Response> {
  return fetch(url, {
    credentials: url.startsWith("/") ? "same-origin" : "omit",
    cache: "no-store",
    signal,
  });
}

export function QuickTimelineEditor({
  locale,
  initialJobId = null,
}: {
  locale: Locale;
  initialJobId?: string | null;
}) {
  const [recentJobs, setRecentJobs] = useState<RecentJob[]>([]);
  const [jobId, setJobId] = useState(initialJobId ?? "");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [videoRemoteUrl, setVideoRemoteUrl] = useState<string | null>(null);
  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [videoSrc, setVideoSrc] = useState("");
  const [narrationUrl, setNarrationUrl] = useState<string | null>(null);
  const [bgmPreset, setBgmPreset] = useState<Look["bgm"]["preset"]>("none");
  const [bgmPreviewUrl, setBgmPreviewUrl] = useState<string | null>(null);
  const [bgmFile, setBgmFile] = useState<File | null>(null);
  const [bgmObjectUrl, setBgmObjectUrl] = useState<string | null>(null);
  const [look, setLook] = useState<Look>(DEFAULT_LOOK);
  const [cues, setCues] = useState<QuickTimelineCue[]>([]);
  const [durationSeconds, setDurationSeconds] = useState(0);
  const [dimensions, setDimensions] = useState({ width: 720, height: 1280 });
  const [originalAudioPercent, setOriginalAudioPercent] = useState(0);
  const [ttsPercent, setTtsPercent] = useState(100);
  const [bgmPercent, setBgmPercent] = useState(25);
  const [exporting, setExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState(0);
  const [exportStatus, setExportStatus] = useState("");
  const loadControllerRef = useRef<AbortController | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const narrationRef = useRef<HTMLAudioElement | null>(null);
  const bgmRef = useRef<HTMLAudioElement | null>(null);
  const [playheadSeconds, setPlayheadSeconds] = useState(0);
  const [captionMotion, setCaptionMotion] = useState<TextAnimationPreset>("none");

  useEffect(() => {
    let active = true;
    void fetch("/api/jobs?limit=30", { credentials: "same-origin", cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) return;
        const payload = (await response.json()) as { items?: RecentJob[] };
        if (active) setRecentJobs(payload.items ?? []);
      })
      .catch(() => {});
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (initialJobId) setJobId(initialJobId);
  }, [initialJobId]);

  useEffect(() => {
    if (!videoFile) {
      setVideoSrc(videoRemoteUrl ?? "");
      return;
    }
    const localUrl = URL.createObjectURL(videoFile);
    setVideoSrc(localUrl);
    return () => URL.revokeObjectURL(localUrl);
  }, [videoFile, videoRemoteUrl]);

  useEffect(() => {
    if (!bgmFile) {
      setBgmObjectUrl(null);
      return;
    }
    const localUrl = URL.createObjectURL(bgmFile);
    setBgmObjectUrl(localUrl);
    return () => URL.revokeObjectURL(localUrl);
  }, [bgmFile]);

  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.volume = originalAudioPercent / 100;
      videoRef.current.muted = originalAudioPercent === 0;
    }
  }, [originalAudioPercent, videoSrc]);
  useEffect(() => {
    if (narrationRef.current) narrationRef.current.volume = ttsPercent / 100;
  }, [ttsPercent, narrationUrl]);
  useEffect(() => {
    if (bgmRef.current) {
      bgmRef.current.volume = bgmPercent / 100;
      bgmRef.current.loop = true;
    }
  }, [bgmPercent, bgmObjectUrl, bgmPreviewUrl]);

  const loadJob = useCallback(async (selectedId: string) => {
    if (!selectedId) return;
    setLoading(true);
    setError("");
    setNotice("");
    setVideoFile(null);
    setVideoRemoteUrl(null);
    setNarrationUrl(null);
    setBgmFile(null);
    setBgmPreviewUrl(null);
    setOriginalAudioPercent(0);
    setTtsPercent(100);
    setBgmPercent(25);
    setCues([]);
    setLook(DEFAULT_LOOK);
    setDurationSeconds(0);
    loadControllerRef.current?.abort();
    const controller = new AbortController();
    loadControllerRef.current = controller;
    try {
      const response = await fetch(`/api/jobs/${encodeURIComponent(selectedId)}/source-url`, {
        credentials: "same-origin",
        cache: "no-store",
        signal: controller.signal,
      });
      if (!response.ok) {
        const data = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error ?? `Could not open job assets (HTTP ${response.status}).`);
      }
      const bundle = (await response.json()) as JobSourceBundle;
      const parsedLook = lookSchema.parse(bundle.look ?? DEFAULT_LOOK);
      setLook({ ...parsedLook, originalAudio: "mute" });
      setCaptionMotion(parsedLook.textAnimation);
      setBgmPreset(parsedLook.bgm.preset);
      setBgmPercent(parsedLook.bgm.preset !== "none" ? 25 : 0);
      if (parsedLook.bgm.preset !== "none") {
        setBgmPreviewUrl(`/api/bgm/preview?preset=${encodeURIComponent(parsedLook.bgm.preset)}`);
      }
      setDimensions(bundle.dimensions ?? { width: 720, height: 1280 });
      setDurationSeconds(bundle.script?.narrationSeconds ?? bundle.sourceSeconds ?? bundle.durationSeconds ?? 30);
      setVideoRemoteUrl(bundle.videoUrl);

      const localVideo = await getLocalVideoFileForJob(selectedId).catch(() => null);
      if (localVideo) setVideoFile(localVideo);

      let srtText = "";
      const srtUrl = bundle.srtUrl ?? await getDownloadUrl(selectedId, "srt");
      if (srtUrl) {
        const srtResponse = await fetchAsset(srtUrl, controller.signal);
        if (srtResponse.ok) srtText = await srtResponse.text();
      }
      if (!srtText.trim()) throw new Error("No generated .srt subtitles were found for this job.");
      setCues(parseQuickTimelineSrt(srtText));

      let narration = bundle.audioUrl;
      if (!narration) narration = await getDownloadUrl(selectedId, "narration");
      setNarrationUrl(narration);
      if (!localVideo && !bundle.videoUrl) {
        setNotice("This job has no server video source attached. Re-attach the original video file to preview and export.");
      } else if (parsedLook.bgm.preset !== "none") {
        setNotice("Assets loaded. Original video audio is muted; TTS and BGM remain separate mixer tracks.");
      } else {
        setNotice("Assets loaded. Original video audio is muted by default; add a BGM file if desired.");
      }
    } catch (cause) {
      if (cause instanceof DOMException && cause.name === "AbortError") return;
      setError(cause instanceof Error ? cause.message : "Could not load the selected job.");
    } finally {
      if (loadControllerRef.current === controller) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!jobId) return;
    void loadJob(jobId);
    return () => loadControllerRef.current?.abort();
  }, [jobId, loadJob]);

  const activeCue = useMemo(
    () => cues.find((cue) => playheadSeconds >= cue.startMs / 1000 && playheadSeconds <= cue.endMs / 1000) ?? null,
    [cues, playheadSeconds],
  );
  const bgmSource = bgmObjectUrl ?? bgmPreviewUrl ?? "";
  const hasBgmTrack = Boolean(bgmFile || bgmPreset !== "none");
  const canExport = Boolean(jobId && videoSrc && !loading && !exporting);

  function updateCueText(index: number, text: string) {
    setCues((previous) => previous.map((cue, cueIndex) => cueIndex === index ? { ...cue, text } : cue));
  }

  function updateCueTime(index: number, field: CueTimeField, value: string) {
    const parsed = parseCueSeconds(value);
    if (parsed === null) return;
    setCues((previous) => updateQuickTimelineCueTime(previous, index, field, parsed));
  }

  function downloadEditedSrt() {
    if (cues.length === 0) return;
    const file = new Blob([serializeQuickTimelineSrt(cues)], { type: "application/x-subrip;charset=utf-8" });
    const objectUrl = URL.createObjectURL(file);
    const anchor = document.createElement("a");
    anchor.href = objectUrl;
    anchor.download = `${jobId || "alice-recap"}-edited.srt`;
    anchor.click();
    URL.revokeObjectURL(objectUrl);
  }

  async function exportMp4() {
    if (!jobId || !videoSrc) return;
    setExporting(true);
    setExportProgress(0);
    setExportStatus("Preparing browser export...");
    setError("");
    const temporaryUrls: string[] = [];
    try {
      const videoBlob = videoFile ?? await (await fetchAsset(videoSrc)).blob();
      const narrationBlob = narrationUrl ? await (await fetchAsset(narrationUrl)).blob() : null;
      let bgmBlob: Blob | null = bgmFile;
      if (!bgmBlob && bgmPreset !== "none") {
        const response = await fetchAsset(`/api/bgm/preview?preset=${encodeURIComponent(bgmPreset)}`);
        if (response.ok) bgmBlob = await response.blob();
      }
      const currentLook = {
        ...look,
        textAnimation: captionMotion,
        subtitleLang: "my" as const,
        originalAudio: originalAudioPercent === 0 ? "mute" as const : look.originalAudio,
        bgm: { ...look.bgm, preset: bgmFile ? "none" as const : bgmPreset, volume: bgmPercent / 100 },
      };
      const duration = durationSeconds || videoRef.current?.duration || 30;
      const onProgress = (pct: number, detail: string) => { setExportProgress(pct); setExportStatus(detail); };
      let outputBlob: Blob;
      if (captionMotion === "none") {
        outputBlob = await renderQuickTimelineWithFfmpegWasm({
          video: videoBlob,
          narration: narrationBlob,
          bgm: bgmBlob,
          look: currentLook,
          cues,
          lang: "my",
          width: dimensions.width,
          height: dimensions.height,
          durationSeconds: duration,
          sourceAudioGain: originalAudioPercent / 100,
          narrationGain: ttsPercent / 100,
          bgmGain: bgmPercent / 100,
          onProgress,
        });
      } else {
        const videoObjectUrl = URL.createObjectURL(videoBlob);
        temporaryUrls.push(videoObjectUrl);
        const narrationObjectUrl = narrationBlob ? URL.createObjectURL(narrationBlob) : null;
        if (narrationObjectUrl) temporaryUrls.push(narrationObjectUrl);
        const bgmObjectUrl = bgmBlob && bgmPercent > 0 ? URL.createObjectURL(bgmBlob) : null;
        if (bgmObjectUrl) temporaryUrls.push(bgmObjectUrl);
        const result = await renderInBrowserCanvas({
          videoUrl: videoObjectUrl,
          audioUrl: narrationObjectUrl,
          bgmUrl: bgmObjectUrl,
          audioGains: {
            source: originalAudioPercent / 100,
            narration: ttsPercent / 100,
            bgm: bgmPercent / 100,
          },
          mode: "SUBTITLE",
          lang: "my",
          segments: cues.map((cue) => ({
            start: cue.startMs / 1000,
            end: cue.endMs / 1000,
            text: cue.text,
            translated: cue.text,
          })),
          look: currentLook,
          width: dimensions.width,
          height: dimensions.height,
          durationSeconds: duration,
          sourceVideoSeconds: duration,
          sourceSize: videoBlob.size,
          onProgress,
        });
        outputBlob = result.blob;
      }
      const outputUrl = URL.createObjectURL(outputBlob);
      const anchor = document.createElement("a");
      anchor.href = outputUrl;
      anchor.download = `${jobId}-edited.mp4`;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(outputUrl), 60_000);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Browser MP4 export failed.");
    } finally {
      temporaryUrls.forEach((url) => URL.revokeObjectURL(url));
      setExporting(false);
    }
  }

  function handleReattachVideo(file: File | null) {
    if (!file) return;
    setVideoFile(file);
    setVideoRemoteUrl(null);
    if (jobId) void saveLocalVideo(jobVideoKey(jobId), file).then((saved) => {
      if (!saved) setNotice("Video attached for this session. Browser storage was unavailable, so it was not saved for later.");
    });
    setNotice("Original video re-attached. Preview and local MP4 export are available.");
  }

  async function syncAudioToVideo() {
    const video = videoRef.current;
    if (!video) return;
    const narration = narrationRef.current;
    const bgm = bgmRef.current;
    if (narration && narrationUrl) {
      narration.volume = ttsPercent / 100;
      narration.currentTime = Math.min(video.currentTime, Number.isFinite(narration.duration) ? narration.duration : video.currentTime);
      await narration.play().catch(() => {});
    }
    if (bgm && bgmSource) {
      bgm.volume = bgmPercent / 100;
      const bgmDuration = bgm.duration;
      if (Number.isFinite(bgmDuration) && bgmDuration > 0) bgm.currentTime = video.currentTime % bgmDuration;
      await bgm.play().catch(() => {});
    }
  }

  function pauseSyncedAudio() {
    narrationRef.current?.pause();
    bgmRef.current?.pause();
  }

  return (
    <main lang={locale} className="mx-auto w-full max-w-7xl space-y-5 px-4 py-6 sm:px-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[var(--alice-link)]">ALICE Recap · Built-in editor</p>
          <h1 className="mt-1 text-2xl font-bold text-brand-foreground">Quick Timeline Editor</h1>
          <p className="mt-1 max-w-3xl text-sm text-brand-muted">Adjust Burmese subtitle timing, balance TTS and background music, then export an MP4 in your browser.</p>
        </div>
        <nav className="flex gap-2 text-xs">
          <a href="/studio" className="rounded-lg border border-white/15 px-3 py-2 text-brand-muted hover:text-brand-foreground">Studio</a>
          <a href="/library" className="rounded-lg border border-white/15 px-3 py-2 text-brand-muted hover:text-brand-foreground">Library</a>
        </nav>
      </header>

      <section className="studio-subcard flex flex-wrap items-end gap-3 p-4">
        <label className="min-w-[min(100%,22rem)] flex-1 space-y-1 text-xs">
          <span className="text-brand-muted">Recent generated jobs</span>
          <select value={jobId} onChange={(event) => setJobId(event.target.value)} className="studio-input w-full">
            <option value="">Choose a recent job…</option>
            {recentJobs.map((job) => <option key={job.id} value={job.id}>{job.sourceName || job.id} · {job.mode} · {job.status}</option>)}
          </select>
        </label>
        {jobId ? <span className="text-[11px] text-brand-muted">Job {jobId}</span> : null}
        {loading ? <span role="status" className="text-xs text-brand-muted">Loading tracks…</span> : null}
      </section>

      {error ? <div role="alert" className="rounded-xl border border-rose-400/40 bg-rose-500/10 p-3 text-sm text-rose-200">{error}</div> : null}
      {notice ? <p role="status" className="rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2 text-xs text-brand-muted">{notice}</p> : null}

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1.4fr)_minmax(22rem,0.9fr)]">
        <section className="studio-subcard space-y-3 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-semibold text-brand-foreground">Timeline Preview</h2>
            {videoSrc ? <span className="text-[11px] tabular-nums text-brand-muted">{playheadSeconds.toFixed(2)}s / {(videoRef.current?.duration || durationSeconds).toFixed(2)}s</span> : null}
          </div>
          <div className="relative mx-auto aspect-video w-full max-w-4xl overflow-hidden rounded-xl bg-black">
            {videoSrc ? (
              <video
                ref={videoRef}
                src={videoSrc}
                controls
                playsInline
                onPlay={() => { void syncAudioToVideo(); }}
                onPause={pauseSyncedAudio}
                onSeeked={() => { void syncAudioToVideo(); }}
                onTimeUpdate={(event) => setPlayheadSeconds(event.currentTarget.currentTime)}
                onLoadedMetadata={(event) => { if (!durationSeconds) setDurationSeconds(event.currentTarget.duration); }}
                onError={() => setNotice("Could not load the source video. Re-attach the original file to continue editing.")}
                className="h-full w-full object-contain"
              />
            ) : <div className="flex h-full min-h-56 items-center justify-center p-6 text-center text-sm text-brand-muted">Choose a job with a video source or re-attach the original video below.</div>}
            {activeCue ? <div className={`pointer-events-none absolute inset-x-3 bottom-[12%] mx-auto max-w-[90%] rounded-md bg-black/75 px-3 py-2 text-center text-base font-semibold text-white [text-shadow:0_1px_3px_#000] ${getTextAnimationCssClass(captionMotion)}`} style={getTextAnimationCssTiming(captionMotion, Math.max(0, playheadSeconds - activeCue.startMs / 1000))}>{activeCue.text}</div> : null}
          </div>
          {jobId ? <label className="inline-flex cursor-pointer items-center rounded-lg border border-white/15 bg-white/5 px-3 py-2 text-xs font-medium text-brand-foreground">{videoSrc ? "Replace / re-attach video" : "Re-attach original video"}<input type="file" accept="video/*,.mp4,.mov,.webm,.mkv" className="sr-only" onChange={(event) => handleReattachVideo(event.target.files?.[0] ?? null)} /></label> : null}
          <audio ref={narrationRef} src={narrationUrl ?? undefined} preload="metadata" className="hidden" />
          <audio ref={bgmRef} src={bgmSource || undefined} preload="metadata" className="hidden" />
          {!narrationUrl && jobId ? <p className="text-xs text-amber-200">No generated TTS narration was found for this job.</p> : null}
        </section>

        <aside className="space-y-4">
          <section className="studio-subcard space-y-3 p-4">
            <h2 className="font-semibold text-brand-foreground">Audio Mixer</h2>
            <MixerSlider label="Original video audio" value={originalAudioPercent} onChange={setOriginalAudioPercent} mutedHint={originalAudioPercent === 0 ? "Muted · 0%" : undefined} />
            <MixerSlider label="Burmese TTS voiceover" value={ttsPercent} onChange={setTtsPercent} />
            <MixerSlider label="Background music" value={bgmPercent} onChange={setBgmPercent} disabled={!hasBgmTrack} hint={hasBgmTrack ? `${bgmFile?.name ?? bgmPreset} · stays independent from original audio` : "Add a BGM audio file to enable this track."} />
            <label className="inline-flex cursor-pointer items-center rounded-lg border border-white/15 bg-white/5 px-3 py-2 text-xs font-medium text-brand-foreground">Choose BGM audio<input type="file" accept="audio/*,.mp3,.wav,.m4a,.ogg" className="sr-only" onChange={(event) => { const file = event.target.files?.[0] ?? null; setBgmFile(file); if (file) { setBgmPercent((current) => current || 25); setNotice(`Added ${file.name} as a separate BGM track.`); } }} /></label>
          </section>

          <section className="studio-subcard space-y-3 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="font-semibold text-brand-foreground">Subtitle Track · Burmese SRT</h2>
                <p className="text-[11px] text-brand-muted">{cues.length} cues · edit text and per-cue timing</p>
              </div>
              <button type="button" disabled={!cues.length} onClick={downloadEditedSrt} className="rounded-lg border border-white/15 bg-white/5 px-3 py-2 text-xs font-semibold text-brand-foreground disabled:opacity-45">Download Edited .srt</button>
            </div>
            <label className="block max-w-md space-y-1 text-xs">
              <span className="text-brand-muted">Caption Motion Style</span>
              <select
                value={captionMotion}
                onChange={(event) => {
                  const preset = event.target.value as TextAnimationPreset;
                  setCaptionMotion(preset);
                  setLook((current) => ({ ...current, textAnimation: preset }));
                }}
                className="studio-input w-full"
              >
                {TEXT_ANIMATION_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select>
            </label>
            <div className="flex flex-wrap items-center gap-1.5" aria-label="Global subtitle timing offset">
              <span className="mr-1 text-xs text-brand-muted">Shift all cues</span>
              {([-500, -100, 100, 500] as const).map((offset) => <button key={offset} type="button" disabled={!cues.length} onClick={() => setCues((current) => shiftQuickTimelineCues(current, offset))} className="rounded-md border border-white/15 px-2 py-1 text-[11px] text-brand-foreground disabled:opacity-40">{offset > 0 ? "+" : ""}{(offset / 1000).toFixed(1)}s</button>)}
            </div>
            <div className="max-h-[26rem] space-y-2 overflow-y-auto pr-1">
              {cues.map((cue, index) => <CueEditorRow key={`${index}-${cue.startMs}`} cue={cue} index={index} onText={(text) => updateCueText(index, text)} onTime={(field, value) => updateCueTime(index, field, value)} />)}
              {!cues.length ? <p className="rounded-lg border border-dashed border-white/15 p-4 text-center text-xs text-brand-muted">Load a job with generated SRT captions to edit cues.</p> : null}
            </div>
          </section>
        </aside>
      </div>

      <section className="studio-subcard flex flex-wrap items-center justify-between gap-3 p-4">
        <div className="min-w-0">
          <h2 className="font-semibold text-brand-foreground">Export</h2>
          <p className="text-xs text-brand-muted">Local browser export burns in the current styled subtitles and mixes TTS + BGM. Original audio starts at 0%.</p>
          {exportStatus ? <p role="status" className="mt-1 text-xs text-brand-muted">{exportStatus}{exporting ? ` · ${Math.round(exportProgress)}%` : ""}</p> : null}
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={!cues.length} onClick={downloadEditedSrt} className="rounded-lg border border-white/15 bg-white/5 px-4 py-2.5 text-xs font-semibold text-brand-foreground disabled:opacity-45">Download Edited .srt</button>
          <button type="button" disabled={!canExport} onClick={() => void exportMp4()} className="rounded-lg bg-[var(--alice-primary)] px-4 py-2.5 text-xs font-bold text-[var(--alice-primary-contrast)] disabled:cursor-not-allowed disabled:opacity-45">{exporting ? "Exporting MP4…" : "Export MP4 Video"}</button>
        </div>
      </section>
    </main>
  );
}

function MixerSlider({
  label,
  value,
  onChange,
  mutedHint,
  hint,
  disabled = false,
}: {
  label: string;
  value: number;
  onChange: (value: number) => void;
  mutedHint?: string;
  hint?: string;
  disabled?: boolean;
}) {
  return (
    <label className="block space-y-1.5 text-xs">
      <span className="flex items-center justify-between gap-2 text-brand-muted"><span>{label}</span><span className="tabular-nums text-brand-foreground">{mutedHint ?? `${value}%`}</span></span>
      <input type="range" min={0} max={100} step={1} value={value} disabled={disabled} onChange={(event) => onChange(Number(event.target.value))} className="w-full accent-rose-500 disabled:opacity-40" />
      {hint ? <span className="block text-[10px] text-brand-muted">{hint}</span> : null}
    </label>
  );
}

function CueEditorRow({
  cue,
  index,
  onText,
  onTime,
}: {
  cue: QuickTimelineCue;
  index: number;
  onText: (text: string) => void;
  onTime: (field: CueTimeField, value: string) => void;
}) {
  return (
    <div className="rounded-lg border border-white/10 bg-black/20 p-2.5">
      <div className="mb-1.5 flex items-center justify-between text-[10px] text-brand-muted"><span>Cue {index + 1}</span><span>{formatCueSeconds(cue.startMs)}s – {formatCueSeconds(cue.endMs)}s</span></div>
      <input type="text" value={cue.text} onChange={(event) => onText(event.target.value)} aria-label={`Subtitle cue ${index + 1} text`} className="studio-input w-full text-xs" />
      <div className="mt-2 grid grid-cols-2 gap-2">
        <label className="space-y-1 text-[10px] text-brand-muted">Start (seconds)<input type="number" min="0" step="0.1" value={formatCueSeconds(cue.startMs)} onChange={(event) => onTime("startMs", event.target.value)} className="studio-input w-full text-xs" /></label>
        <label className="space-y-1 text-[10px] text-brand-muted">End (seconds)<input type="number" min="0" step="0.1" value={formatCueSeconds(cue.endMs)} onChange={(event) => onTime("endMs", event.target.value)} className="studio-input w-full text-xs" /></label>
      </div>
    </div>
  );
}
