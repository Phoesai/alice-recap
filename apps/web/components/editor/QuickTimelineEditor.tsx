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
  findActiveQuickTimelineCue,
  getQuickTimelineOutputDimensions,
  type QuickTimelineAspectRatio,
  type QuickTimelineCue,
} from "@/lib/editor/quick-timeline";
import type { EditorHookLines } from "@/lib/render/types";
import { useScreenWakeLock } from "@/lib/pwa/use-screen-wake-lock";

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

type EditorBlurBox = {
  id: string;
  xPct: number;
  yPct: number;
  wPct: number;
  hPct: number;
  blurPx: number;
};

const QUICK_RATIO_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: "original", label: "Original" },
  { value: "9:16", label: "9:16" },
  { value: "16:9", label: "16:9" },
  { value: "1:1", label: "1:1" },
  { value: "4:5", label: "4:5" },
];

async function getDownloadUrl(jobId: string, kind: "narration" | "srt", signal?: AbortSignal): Promise<string | null> {
  try {
    const response = await fetch(`/api/jobs/${encodeURIComponent(jobId)}/download-url?kind=${kind}`, {
      credentials: "same-origin",
      cache: "no-store",
      signal,
    });
    if (!response.ok) return null;
    const payload = (await response.json()) as { url?: string };
    return payload.url ?? null;
  } catch (error) {
    if (signal?.aborted) throw error;
    return null;
  }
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
  const narrationObjectUrlRef = useRef<string | null>(null);
  const [narrationStatus, setNarrationStatus] = useState("");
  const [subtitleStatus, setSubtitleStatus] = useState("");
  const [bgmPreset, setBgmPreset] = useState<Look["bgm"]["preset"]>("none");
  const [bgmPreviewUrl, setBgmPreviewUrl] = useState<string | null>(null);
  const [bgmFile, setBgmFile] = useState<File | null>(null);
  const [bgmObjectUrl, setBgmObjectUrl] = useState<string | null>(null);
  const [look, setLook] = useState<Look>(DEFAULT_LOOK);
  const [cues, setCues] = useState<QuickTimelineCue[]>([]);
  const [durationSeconds, setDurationSeconds] = useState(0);
  const [dimensions, setDimensions] = useState({ width: 720, height: 1280 });
  const [aspectRatio, setAspectRatio] = useState<QuickTimelineAspectRatio>(() => { if (typeof window === "undefined") return "original"; const saved = window.localStorage.getItem("alice.editor.aspectRatio.v1"); return (saved === "original" || saved === "9:16" || saved === "16:9" || saved === "1:1" || saved === "4:5") ? (saved as QuickTimelineAspectRatio) : "original"; });
  const outputDimensions = useMemo(() => getQuickTimelineOutputDimensions(dimensions, aspectRatio), [dimensions, aspectRatio]);
  const previewAspectCss = useMemo(() => {
    const r = aspectRatio as string;
    if (r === "9:16") return "9 / 16";
    if (r === "16:9") return "16 / 9";
    if (r === "1:1") return "1 / 1";
    if (r === "4:5") return "4 / 5";
    return `${Math.max(1, dimensions.width)} / ${Math.max(1, dimensions.height)}`;
  }, [aspectRatio, dimensions]);
  const [subtitleSizePreset, setSubtitleSizePreset] = useState<"small" | "medium" | "large">("medium");
  const [hookLine1Enabled, setHookLine1Enabled] = useState(false);
  const [hookLine1, setHookLine1] = useState("");
  const [hookLine2Enabled, setHookLine2Enabled] = useState(false);
  const [hookLine2, setHookLine2] = useState("");
  const [blurBoxes, setBlurBoxes] = useState<EditorBlurBox[]>([]);
  const [videoPlaying, setVideoPlaying] = useState(false);
  const [originalAudioPercent, setOriginalAudioPercent] = useState(0);
  const [noSubtitles, setNoSubtitles] = useState(false);
  const [ttsPercent, setTtsPercent] = useState(100);
  const [bgmPercent, setBgmPercent] = useState(25);
  const [exporting, setExporting] = useState(false);
  const screenWakeLock = useScreenWakeLock(exporting);
  const [exportProgress, setExportProgress] = useState(0);
  const [exportStatus, setExportStatus] = useState("");
  const [exportLog, setExportLog] = useState<string[]>([]);
  const exportControllerRef = useRef<AbortController | null>(null);
  const loadControllerRef = useRef<AbortController | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const narrationRef = useRef<HTMLAudioElement | null>(null);
  const bgmRef = useRef<HTMLAudioElement | null>(null);
  const [playheadSeconds, setPlayheadSeconds] = useState(0);
  const [captionMotion, setCaptionMotion] = useState<TextAnimationPreset>("none");

  function selectAspectRatio(next: string) {
    const casted = next as QuickTimelineAspectRatio;
    setAspectRatio(casted);
    if (typeof window !== "undefined") window.localStorage.setItem("alice.editor.aspectRatio.v1", next);
  }

  function addBlurBox() {
    setBlurBoxes((current) => [
      ...current,
      {
        id: `blur-${Date.now()}-${current.length}`,
        xPct: 72,
        yPct: 4,
        wPct: 22,
        hPct: 10,
        blurPx: 14,
      },
    ]);
  }

  function updateBlurBox(id: string, patch: Partial<EditorBlurBox>) {
    setBlurBoxes((current) => current.map((box) => box.id === id ? { ...box, ...patch } : box));
  }

  function removeBlurBox(id: string) {
    setBlurBoxes((current) => current.filter((box) => box.id !== id));
  }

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

  useEffect(() => () => {
    if (narrationObjectUrlRef.current) URL.revokeObjectURL(narrationObjectUrlRef.current);
  }, []);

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

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !videoPlaying) return;
    let frameId = 0;
    let active = true;
    const updatePlayhead = () => {
      if (!active) return;
      const time = video.currentTime;
      setPlayheadSeconds((previous) => Math.abs(previous - time) > 0.01 ? time : previous);
      if (!video.paused && !video.ended) frameId = window.requestAnimationFrame(updatePlayhead);
    };
    frameId = window.requestAnimationFrame(updatePlayhead);
    return () => {
      active = false;
      window.cancelAnimationFrame(frameId);
    };
  }, [videoPlaying, videoSrc]);

  const loadJob = useCallback(async (selectedId: string) => {
    if (!selectedId) return;
    setLoading(true);
    setError("");
    setNotice("");
    setVideoFile(null);
    setVideoRemoteUrl(null);
    if (narrationObjectUrlRef.current) URL.revokeObjectURL(narrationObjectUrlRef.current);
    narrationObjectUrlRef.current = null;
    setNarrationUrl(null);
    setNarrationStatus("");
    setSubtitleStatus("");
    setBgmFile(null);
    setBgmPreviewUrl(null);
    setOriginalAudioPercent(0);
    setTtsPercent(100);
    setBgmPercent(25);
    setCues([]);
    setPlayheadSeconds(0);
    setVideoPlaying(false);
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
      setSubtitleSizePreset(parsedLook.captionStyle.size < 85 ? "small" : parsedLook.captionStyle.size > 115 ? "large" : "medium");
      setHookLine1(parsedLook.fbPoster.hookLine1);
      setHookLine1Enabled(false);
      setHookLine2(parsedLook.fbPoster.hookLine2);
      setHookLine2Enabled(false);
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
      const srtUrl = bundle.srtUrl ?? await getDownloadUrl(selectedId, "srt", controller.signal);
      if (srtUrl) {
        const srtResponse = await fetchAsset(srtUrl, controller.signal);
        if (srtResponse.ok) srtText = await srtResponse.text();
      }
      setCues(srtText.trim() ? parseQuickTimelineSrt(srtText) : []);
      setSubtitleStatus(srtText.trim()
        ? (locale === "my" ? "အလုပ်၏ စာတန်းထိုး SRT ကို ဖွင့်ပြီးပါပြီ။" : "Loaded this job's generated .srt subtitles.")
        : (locale === "my" ? "ဤအလုပ်အတွက် SRT စာတန်းထိုး မတွေ့ပါ။ ကိုယ်ပိုင် .srt ဖိုင် တင်နိုင်ပါသည်။" : "No generated .srt subtitles were found. You can upload an .srt file."));

      let narration = bundle.audioUrl;
      if (!narration) narration = await getDownloadUrl(selectedId, "narration", controller.signal);
      setNarrationUrl(narration);
      setNarrationStatus(narration
        ? (locale === "my" ? "အလုပ်၏ TTS အသံဖိုင်ကို ဖွင့်ပြီးပါပြီ။" : "Loaded this job's generated TTS audio.")
        : (locale === "my" ? "ဤအလုပ်အတွက် TTS အသံဖိုင် မတွေ့ပါ။ WAV သို့မဟုတ် MP3 တင်နိုင်ပါသည်။" : "No generated TTS audio was found. You can upload a WAV or MP3 file."));
      if (!localVideo && !bundle.videoUrl) {
        setNotice(locale === "my"
          ? "ဤအလုပ်တွင် ဆာဗာဗီဒီယို မရှိပါ။ ကြည့်ရှုရန်နှင့် တင်ပို့ရန် မူရင်းဗီဒီယိုကို ပြန်တွဲပါ။"
          : "This job has no server video source attached. Re-attach the original video to preview and export.");
      } else {
        setNotice(locale === "my"
          ? "မီဒီယာများ တင်ပြီးပါပြီ။ မူရင်းဗီဒီယိုအသံကို မူလအားဖြင့် ပိတ်ထားပြီး TTS နှင့် BGM သီးခြားဖြစ်သည်။"
          : "Media loaded. Original video audio is muted by default; TTS and BGM remain separate mixer tracks.");
      }
    } catch (cause) {
      if (cause instanceof DOMException && cause.name === "AbortError") return;
      setError(cause instanceof Error ? cause.message : "Could not load the selected job.");
    } finally {
      if (loadControllerRef.current === controller) setLoading(false);
    }
  }, [locale]);

  useEffect(() => {
    if (!jobId) return;
    void loadJob(jobId);
    return () => loadControllerRef.current?.abort();
  }, [jobId, loadJob]);

  const activeCue = useMemo(
    () => findActiveQuickTimelineCue(cues, playheadSeconds),
    [cues, playheadSeconds],
  );
  const bgmSource = bgmObjectUrl ?? bgmPreviewUrl ?? "";
  const hasBgmTrack = Boolean(bgmFile || bgmPreset !== "none");
  const canExport = Boolean(jobId && videoSrc && !loading && !exporting);
  const editorHookLines: EditorHookLines = {
    line1: { text: hookLine1, enabled: hookLine1Enabled, color: look.fbPoster.hookLine1Color, size: look.fbPoster.hookLine1Size, yPercent: look.fbPoster.hookLine1YPercent, backdrop: look.fbPoster.hookLine1Backdrop },
    line2: { text: hookLine2, enabled: hookLine2Enabled, color: look.fbPoster.hookLine2Color, size: look.fbPoster.hookLine2Size, yPercent: look.fbPoster.hookLine2YPercent, backdrop: look.fbPoster.hookLine2Backdrop },
  };

  function appendExportLog(line: string) {
    setExportLog((current) => current[current.length - 1] === line ? current : [...current.slice(-119), line]);
  }

  function reportExportProgress(percent: number, detail: string) {
    setExportProgress(percent);
    setExportStatus(detail);
    const tag = /ready|complete/i.test(detail) ? "done" : /mix|audio track/i.test(detail) ? "mix" : /load|fetch|core/i.test(detail) ? "load" : "render";
    appendExportLog(`[${tag}] ${detail}`);
  }

  function updateSubtitleSizePreset(preset: "small" | "medium" | "large") {
    setSubtitleSizePreset(preset);
    const size = preset === "small" ? 75 : preset === "large" ? 135 : 100;
    setLook((current) => ({ ...current, captionStyle: { ...current.captionStyle, size } }));
  }

  function updateSubtitlePosition(position: "bottom" | "middle" | "top") {
    const verticalPct = position === "top" ? 14 : position === "middle" ? 50 : 86;
    setLook((current) => ({
      ...current,
      captionStyle: { ...current.captionStyle, position, verticalPct },
    }));
  }

  function seekToCue(cue: QuickTimelineCue) {
    const video = videoRef.current;
    if (!video) return;
    video.currentTime = cue.startMs / 1000;
    setPlayheadSeconds(cue.startMs / 1000);
  }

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
    if (!jobId || !videoSrc || exporting) return;
    const controller = new AbortController();
    exportControllerRef.current = controller;
    setExporting(true);
    setExportProgress(0);
    setExportStatus("Starting browser export...");
    setExportLog([]);
    setError("");
    const temporaryUrls: string[] = [];
    const checkCancelled = () => {
      if (controller.signal.aborted) throw new DOMException("Export canceled by user.", "AbortError");
    };
    try {
      appendExportLog("[load] Loading video & audio tracks...");
      let videoBlob: Blob;
      if (videoFile) videoBlob = videoFile;
      else {
        const response = await fetchAsset(videoSrc, controller.signal);
        if (!response.ok) throw new Error(`Could not load video track (HTTP ${response.status}).`);
        videoBlob = await response.blob();
      }
      checkCancelled();
      const narrationBlob = narrationUrl
        ? await (async () => {
            const response = await fetchAsset(narrationUrl, controller.signal);
            if (!response.ok) throw new Error(`Could not load TTS track (HTTP ${response.status}).`);
            return response.blob();
          })()
        : null;
      let bgmBlob: Blob | null = bgmFile;
      if (!bgmBlob && bgmPreset !== "none") {
        const response = await fetchAsset(`/api/bgm/preview?preset=${encodeURIComponent(bgmPreset)}`, controller.signal);
        if (response.ok) bgmBlob = await response.blob();
        else throw new Error(`Could not load background music track (HTTP ${response.status}).`);
      }
      checkCancelled();
      reportExportProgress(18, "Mixing TTS + BGM; original audio gain is " + originalAudioPercent + "%...");

      const currentLook = {
        ...look,
        textAnimation: captionMotion,
        subtitleLang: noSubtitles ? ("none" as const) : ("my" as const),
        originalAudio: originalAudioPercent === 0 ? "mute" as const : look.originalAudio,
        bgm: { ...look.bgm, preset: bgmFile ? "none" as const : bgmPreset, volume: bgmPercent / 100 },
      };
      const duration = durationSeconds || videoRef.current?.duration || 30;
      const onProgress = (pct: number, detail: string) => reportExportProgress(pct, detail);
      const videoObjectUrl = URL.createObjectURL(videoBlob);
      temporaryUrls.push(videoObjectUrl);
      const narrationObjectUrl = narrationBlob ? URL.createObjectURL(narrationBlob) : null;
      if (narrationObjectUrl) temporaryUrls.push(narrationObjectUrl);
      const bgmObjectUrl = bgmBlob && bgmPercent > 0 ? URL.createObjectURL(bgmBlob) : null;
      if (bgmObjectUrl) temporaryUrls.push(bgmObjectUrl);

      let outputBlob: Blob;
      try {
        appendExportLog("[render] Trying WebCodecs fast path...");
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
          width: outputDimensions.width,
          height: outputDimensions.height,
          durationSeconds: duration,
          sourceVideoSeconds: duration,
          sourceSize: videoBlob.size,
          editorHookLines,
          blurBoxes,
          signal: controller.signal,
          onProgress,
        });
        outputBlob = result.blob;
      } catch (webCodecsError) {
        checkCancelled();
        const detail = webCodecsError instanceof Error ? webCodecsError.message : String(webCodecsError);
        appendExportLog(`[fallback] WebCodecs unavailable: ${detail}. Switching to ffmpeg.wasm.`);
        outputBlob = await renderQuickTimelineWithFfmpegWasm({
          video: videoBlob,
          narration: narrationBlob,
          bgm: bgmBlob,
          look: currentLook,
          cues,
          lang: "my",
          width: outputDimensions.width,
          height: outputDimensions.height,
          durationSeconds: duration,
          sourceAudioGain: originalAudioPercent / 100,
          narrationGain: ttsPercent / 100,
          bgmGain: bgmPercent / 100,
          editorHookLines,
          signal: controller.signal,
          onProgress,
        });
      }
      checkCancelled();
      const outputUrl = URL.createObjectURL(outputBlob);
      const anchor = document.createElement("a");
      anchor.href = outputUrl;
      anchor.download = `${jobId}-edited.mp4`;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(outputUrl), 60_000);
      reportExportProgress(100, "MP4 ready!");
    } catch (cause) {
      if (controller.signal.aborted || (cause instanceof DOMException && cause.name === "AbortError")) {
        appendExportLog("[cancel] Export canceled by user.");
        setExportStatus("Export canceled.");
      } else {
        const exactMessage = cause instanceof Error ? cause.message : String(cause);
        appendExportLog(`[error] ${exactMessage}`);
        setError(exactMessage);
        setExportStatus("Export failed.");
      }
    } finally {
      temporaryUrls.forEach((url) => URL.revokeObjectURL(url));
      if (exportControllerRef.current === controller) exportControllerRef.current = null;
      setExporting(false);
    }
  }

  function cancelExport() {
    if (!exportControllerRef.current) return;
    appendExportLog("[cancel] Cancellation requested...");
    exportControllerRef.current.abort();
  }

  function handleReattachVideo(file: File | null) {
    if (!file) return;
    setVideoFile(file);
    setVideoRemoteUrl(null);
    if (jobId) void saveLocalVideo(jobVideoKey(jobId), file).then((saved) => {
      if (!saved) setNotice(locale === "my"
        ? "ဤစက်ရှင်အတွက် ဗီဒီယိုကို တွဲထားပါပြီ။ ဘရောက်ဇာသိုလှောင်မှု မရရှိသဖြင့် နောက်မှပြန်သုံးရန် မသိမ်းနိုင်ပါ။"
        : "Video attached for this session. Browser storage was unavailable, so it was not saved for later.");
    });
    setNotice(locale === "my"
      ? "မူရင်းဗီဒီယိုကို ပြန်တွဲပြီးပါပြီ။ Preview နှင့် MP4 တင်ပို့မှုကို အသုံးပြုနိုင်ပါပြီ။"
      : "Original video re-attached. Preview and local MP4 export are available.");
  }

  function handleUploadNarration(file: File | null) {
    if (!file) return;
    if (!/\.(?:wav|mp3)$/i.test(file.name)) {
      setError(locale === "my" ? "WAV သို့မဟုတ် MP3 အသံဖိုင်ကို ရွေးပါ။" : "Choose a .wav or .mp3 narration file.");
      return;
    }
    setError("");
    if (narrationObjectUrlRef.current) URL.revokeObjectURL(narrationObjectUrlRef.current);
    const objectUrl = URL.createObjectURL(file);
    narrationObjectUrlRef.current = objectUrl;
    setNarrationUrl(objectUrl);
    setNarrationStatus(locale === "my" ? `${file.name} TTS အသံဖိုင်ကို တွဲပြီးပါပြီ။` : `Attached TTS audio: ${file.name}`);
  }

  async function handleUploadSubtitles(file: File | null) {
    if (!file) return;
    try {
      const parsed = parseQuickTimelineSrt(await file.text());
      if (parsed.length === 0) throw new Error(locale === "my" ? "ဖိုင်တွင် ဖတ်ရှုနိုင်သော SRT cue မရှိပါ။" : "This file contains no readable SRT cues.");
      setCues(parsed);
      setSubtitleStatus(locale === "my" ? `${file.name} ကို တင်ပြီး ${parsed.length} ခုသော cue များကို ဖတ်ပြီးပါပြီ။` : `Attached ${file.name} · ${parsed.length} subtitle cues loaded.`);
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : (locale === "my" ? "SRT ဖိုင်ကို ဖတ်၍မရပါ။" : "Could not read the SRT file."));
    }
  }

  async function syncAudioToVideo(shouldPlay = true) {
    const video = videoRef.current;
    if (!video) return;
    const narration = narrationRef.current;
    const bgm = bgmRef.current;
    if (narration && narrationUrl) {
      narration.volume = ttsPercent / 100;
      narration.currentTime = Math.min(video.currentTime, Number.isFinite(narration.duration) ? narration.duration : video.currentTime);
      if (shouldPlay) await narration.play().catch(() => {});
      else narration.pause();
    }
    if (bgm && bgmSource) {
      bgm.volume = bgmPercent / 100;
      const bgmDuration = bgm.duration;
      if (Number.isFinite(bgmDuration) && bgmDuration > 0) bgm.currentTime = video.currentTime % bgmDuration;
      if (shouldPlay) await bgm.play().catch(() => {});
      else bgm.pause();
    }
  }

  function pauseSyncedAudio() {
    narrationRef.current?.pause();
    bgmRef.current?.pause();
  }

  return (
    <main lang={locale} className="mx-auto w-full max-w-7xl space-y-5 overflow-x-clip px-3 py-4 sm:px-6 sm:py-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[var(--alice-link)]">ALICE Recap · Built-in editor</p>
          <h1 className="mt-1 text-2xl font-bold text-brand-foreground">Quick Timeline Editor</h1>
          <p className="mt-1 max-w-3xl text-sm text-brand-muted">Adjust Burmese subtitle timing, balance TTS and background music, then export an MP4 in your browser.</p>
        </div>
        <nav className="flex flex-wrap gap-2 text-xs">
          <a href="/studio" className="rounded-lg border border-white/15 px-3 py-2 text-brand-muted hover:text-brand-foreground">Studio</a>
          <a href="/library" className="rounded-lg border border-white/15 px-3 py-2 text-brand-muted hover:text-brand-foreground">Library</a>
        </nav>
      </header>

      <section className="studio-subcard flex flex-wrap items-end gap-3 p-4">
        <label className="min-w-[min(100%,22rem)] flex-1 space-y-1 text-xs">
          <span className="text-brand-muted">Recent generated jobs</span>
          <select value={jobId} disabled={exporting} onChange={(event) => setJobId(event.target.value)} className="studio-input w-full disabled:opacity-50">
            <option value="">Choose a recent job…</option>
            {recentJobs.map((job) => <option key={job.id} value={job.id}>{job.sourceName || job.id} · {job.mode} · {job.status}</option>)}
          </select>
        </label>
        {jobId ? <span className="text-[11px] text-brand-muted">Job {jobId}</span> : null}
        {loading ? <span role="status" className="text-xs text-brand-muted">Loading tracks…</span> : null}
      </section>

      {error ? <div role="alert" className="rounded-xl border border-[var(--alice-primary)]/45 bg-[var(--alice-primary)]/10 p-3 text-sm text-brand-foreground">{error}</div> : null}
      {notice ? <p role="status" className="rounded-xl border border-[var(--alice-border)] bg-[var(--alice-card)] px-3 py-2 text-xs text-brand-foreground">{notice}</p> : null}

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1.4fr)_minmax(22rem,0.9fr)]">
        <section className="studio-subcard space-y-3 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-semibold text-brand-foreground">Timeline Preview</h2>
            {videoSrc ? <span className="text-[11px] tabular-nums text-brand-muted">{playheadSeconds.toFixed(2)}s / {(videoRef.current?.duration || durationSeconds).toFixed(2)}s · {aspectRatio}</span> : null}
          </div>
          <div
            className="relative mx-auto w-full overflow-hidden rounded-xl bg-black transition-all"
            style={{
              aspectRatio: previewAspectCss,
              maxHeight: (aspectRatio as string) === "9:16" || (aspectRatio as string) === "4:5" ? "520px" : "380px",
              maxWidth: (aspectRatio as string) === "9:16" ? "300px" : (aspectRatio as string) === "4:5" ? "360px" : (aspectRatio as string) === "1:1" ? "380px" : "56rem",
            }}
          >
            {videoSrc ? (
              <video
                ref={videoRef}
                src={videoSrc}
                controls
                playsInline
                onPlay={() => { setVideoPlaying(true); void syncAudioToVideo(); }}
                onPause={() => { setVideoPlaying(false); pauseSyncedAudio(); }}
                onEnded={() => setVideoPlaying(false)}
                onSeeked={(event) => { setPlayheadSeconds(event.currentTarget.currentTime); void syncAudioToVideo(!event.currentTarget.paused); }}
                onTimeUpdate={(event) => setPlayheadSeconds(event.currentTarget.currentTime)}
                onLoadedMetadata={(event) => {
                  if (!durationSeconds) setDurationSeconds(event.currentTarget.duration);
                  const { videoWidth, videoHeight } = event.currentTarget;
                  if (videoWidth > 0 && videoHeight > 0 && aspectRatio === "original") setDimensions({ width: videoWidth, height: videoHeight });
                }}
                onError={() => setNotice("Could not load the source video. Re-attach the original file to continue editing.")}
                className="h-full w-full object-contain"
              />
            ) : <div className="flex h-full min-h-56 items-center justify-center p-6 text-center text-sm text-brand-muted">Choose a job with a video source or re-attach the original video below.</div>}
            {blurBoxes.map((box, index) => (
              <div
                key={box.id}
                aria-label={`Blur box ${index + 1}`}
                className="pointer-events-none absolute rounded-md border border-dashed border-sky-300/80"
                style={{
                  left: `${box.xPct}%`,
                  top: `${box.yPct}%`,
                  width: `${box.wPct}%`,
                  height: `${box.hPct}%`,
                  backdropFilter: `blur(${box.blurPx}px)`,
                  WebkitBackdropFilter: `blur(${box.blurPx}px)`,
                  backgroundColor: "rgba(15, 23, 42, 0.25)",
                }}
              >
                <span className="absolute left-1 top-0.5 text-[10px] font-semibold text-sky-200/90">Blur {index + 1}</span>
              </div>
            ))}
            {activeCue && !noSubtitles ? (
              <div
                aria-live="polite"
                className={`pointer-events-none absolute inset-x-3 mx-auto max-w-[90%] text-center font-semibold [text-shadow:0_1px_3px_#000] ${getTextAnimationCssClass(captionMotion)}`}
                style={{
                  top: `${look.captionStyle.verticalPct ?? (look.captionStyle.position === "top" ? 14 : look.captionStyle.position === "middle" ? 50 : 86)}%`,
                  transform: "translateY(-50%)",
                  color: look.captionStyle.color,
                  fontSize: `${1.35 * (look.captionStyle.size / 100)}rem`,
                  lineHeight: 1.2,
                  backgroundColor: look.captionStyle.boxBg ? `rgba(0,0,0,${look.captionStyle.boxOpacity})` : "transparent",
                  borderRadius: look.captionStyle.boxBg ? "0.375rem" : 0,
                  padding: look.captionStyle.boxBg ? "0.45rem 0.75rem" : 0,
                  ...getTextAnimationCssTiming(captionMotion, Math.max(0, playheadSeconds - activeCue.startMs / 1000)),
                }}
              >{activeCue.text}</div>
            ) : null}
            {[editorHookLines.line1, editorHookLines.line2].map((line, index) => line.enabled && line.text.trim() ? (
              <div key={index} className="pointer-events-none absolute inset-x-3 mx-auto max-w-[90%] text-center font-extrabold [text-shadow:0_2px_4px_#000]" style={{ top: `${line.yPercent}%`, transform: "translateY(-50%)", color: line.color, fontSize: `${Math.max(14, line.size * 0.055)}px`, backgroundColor: line.backdrop ? "rgba(0,0,0,.66)" : "transparent", borderRadius: line.backdrop ? "0.375rem" : 0, padding: line.backdrop ? "0.35rem 0.65rem" : 0 }}>{line.text}</div>
            ) : null)}
          </div>
          {jobId ? <label className="inline-flex cursor-pointer items-center rounded-lg border border-white/15 bg-white/5 px-3 py-2 text-xs font-medium text-brand-foreground">{videoSrc ? "Replace / re-attach video" : "Re-attach original video"}<input type="file" accept="video/*,.mp4,.mov,.webm,.mkv" className="sr-only" onChange={(event) => handleReattachVideo(event.target.files?.[0] ?? null)} /></label> : null}
          <audio ref={narrationRef} src={narrationUrl ?? undefined} preload="metadata" className="hidden" />
          <audio ref={bgmRef} src={bgmSource || undefined} preload="metadata" className="hidden" />
        </section>

        <aside className="space-y-4">
          <section aria-label="Subtitle & Video Style" className="studio-subcard space-y-3 p-4">
            <h2 className="font-semibold text-brand-foreground">Subtitle &amp; Video Style</h2>
            <div className="space-y-1.5">
              <span className="block text-xs text-brand-muted">Quick Aspect Ratio</span>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Quick Aspect Ratio">
                {QUICK_RATIO_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => selectAspectRatio(opt.value)}
                    className={`rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition ${
                      (aspectRatio as string) === opt.value
                        ? "border-sky-400 bg-sky-500/20 text-sky-200"
                        : "border-white/15 bg-black/20 text-brand-muted hover:text-brand-foreground"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="space-y-1 text-xs text-brand-muted">Subtitle Font Size
                <select aria-label="Subtitle Font Size" value={subtitleSizePreset} onChange={(event) => updateSubtitleSizePreset(event.target.value as "small" | "medium" | "large")} className="studio-input w-full">
                  <option value="small">Small</option><option value="medium">Medium</option><option value="large">Large</option>
                </select>
              </label>
              <label className="space-y-1 text-xs text-brand-muted">Vertical Position
                <select aria-label="Vertical Position" value={look.captionStyle.position} onChange={(event) => updateSubtitlePosition(event.target.value as "bottom" | "middle" | "top")} className="studio-input w-full">
                  <option value="bottom">Bottom</option><option value="middle">Middle</option><option value="top">Top</option>
                </select>
              </label>
              <label className="space-y-1 text-xs text-brand-muted">Subtitle Text Color
                <input aria-label="Subtitle Text Color" type="color" value={look.captionStyle.color} onChange={(event) => setLook((current) => ({ ...current, captionStyle: { ...current.captionStyle, color: event.target.value } }))} className="studio-input h-10 w-full cursor-pointer p-1" />
              </label>
              <label className="space-y-1 text-xs text-brand-muted">Aspect Ratio
                <select aria-label="Aspect Ratio" value={aspectRatio} onChange={(event) => selectAspectRatio(event.target.value)} className="studio-input w-full">
                  <option value="original">Original</option>
                  <option value="9:16">9:16 Vertical</option>
                  <option value="16:9">16:9 Landscape</option>
                  <option value="1:1">1:1 Square</option>
                  <option value="4:5">4:5 FB Post</option>
                </select>
              </label>
            </div>
            <label className="flex items-center gap-2 text-xs text-brand-foreground"><input type="checkbox" checked={look.captionStyle.boxBg} onChange={(event) => setLook((current) => ({ ...current, captionStyle: { ...current.captionStyle, boxBg: event.target.checked, boxOpacity: event.target.checked ? Math.max(current.captionStyle.boxOpacity, 0.6) : current.captionStyle.boxOpacity } }))} />Dark translucent subtitle backdrop</label>
            <label className="block space-y-1 text-xs">
              <span className="text-brand-muted">Caption Motion Style</span>
              <select aria-label="Caption Motion Style" value={captionMotion} onChange={(event) => { const preset = event.target.value as TextAnimationPreset; setCaptionMotion(preset); setLook((current) => ({ ...current, textAnimation: preset })); }} className="studio-input w-full">
                {TEXT_ANIMATION_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select>
            </label>
            <div className="space-y-2 border-t border-white/10 pt-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-brand-foreground">Logo Blur Boxes ({blurBoxes.length})</span>
                <button
                  type="button"
                  onClick={addBlurBox}
                  className="rounded-lg border border-sky-400/50 bg-sky-500/15 px-2.5 py-1 text-xs font-semibold text-sky-200 hover:bg-sky-500/25"
                >
                  + Add Blur Box
                </button>
              </div>
              {blurBoxes.map((box, index) => (
                <div key={box.id} className="space-y-2 rounded-lg border border-white/10 bg-black/25 p-2.5 text-[11px]">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-brand-foreground">Blur Box {index + 1}</span>
                    <button type="button" onClick={() => removeBlurBox(box.id)} className="text-rose-300 hover:text-rose-200">Remove</button>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="space-y-0.5 text-brand-muted">X ({box.xPct}%)
                      <input type="range" min={0} max={90} value={box.xPct} onChange={(e) => updateBlurBox(box.id, { xPct: Number(e.target.value) })} className="w-full accent-sky-400" />
                    </label>
                    <label className="space-y-0.5 text-brand-muted">Y ({box.yPct}%)
                      <input type="range" min={0} max={90} value={box.yPct} onChange={(e) => updateBlurBox(box.id, { yPct: Number(e.target.value) })} className="w-full accent-sky-400" />
                    </label>
                    <label className="space-y-0.5 text-brand-muted">Width ({box.wPct}%)
                      <input type="range" min={5} max={80} value={box.wPct} onChange={(e) => updateBlurBox(box.id, { wPct: Number(e.target.value) })} className="w-full accent-sky-400" />
                    </label>
                    <label className="space-y-0.5 text-brand-muted">Height ({box.hPct}%)
                      <input type="range" min={4} max={50} value={box.hPct} onChange={(e) => updateBlurBox(box.id, { hPct: Number(e.target.value) })} className="w-full accent-sky-400" />
                    </label>
                  </div>
                  <label className="block space-y-0.5 text-brand-muted">Blur Strength ({box.blurPx}px)
                    <input type="range" min={4} max={30} value={box.blurPx} onChange={(e) => updateBlurBox(box.id, { blurPx: Number(e.target.value) })} className="w-full accent-sky-400" />
                  </label>
                </div>
              ))}
            </div>
            <div className="grid gap-2 border-t border-white/10 pt-3 sm:grid-cols-2">
              <label className="flex items-center gap-2 text-xs font-semibold text-brand-foreground"><input type="checkbox" checked={hookLine1Enabled} onChange={(event) => setHookLine1Enabled(event.target.checked)} />Hook Line 1 overlay</label>
              <label className="flex items-center gap-2 text-xs font-semibold text-brand-foreground"><input type="checkbox" checked={hookLine2Enabled} onChange={(event) => setHookLine2Enabled(event.target.checked)} />Hook Line 2 overlay</label>
              <input type="text" maxLength={80} aria-label="Hook Line 1 text" placeholder="Hook Line 1" value={hookLine1} onChange={(event) => setHookLine1(event.target.value)} className="studio-input w-full text-xs" />
              <input type="text" maxLength={80} aria-label="Hook Line 2 text" placeholder="Hook Line 2" value={hookLine2} onChange={(event) => setHookLine2(event.target.value)} className="studio-input w-full text-xs" />
            </div>
          </section>

          <section className="studio-subcard space-y-3 p-4">
            <h2 className="font-semibold text-brand-foreground">Audio Mixer</h2>
            <MixerSlider label="Original video audio" value={originalAudioPercent} onChange={setOriginalAudioPercent} mutedHint={originalAudioPercent === 0 ? "Muted · 0%" : undefined} />
            <div className="mt-2 flex flex-wrap gap-2">
              <button type="button" onClick={() => setOriginalAudioPercent(originalAudioPercent === 100 ? 0 : 100)} className={`rounded-lg border px-2.5 py-1.5 text-xs ${originalAudioPercent === 100 ? "border-emerald-400 bg-emerald-500/20 text-emerald-200" : "border-white/15 bg-black/20"}`}>{originalAudioPercent === 100 ? "✓ Original Audio Only (100%)" : "Original Audio Only"}</button>
              <button type="button" onClick={() => setNoSubtitles((v) => !v)} className={`rounded-lg border px-2.5 py-1.5 text-xs ${noSubtitles ? "border-amber-400 bg-amber-500/20 text-amber-200" : "border-white/15 bg-black/20"}`}>{noSubtitles ? "✓ No Subtitles (Keep Original)" : "No Subtitles"}</button>
            </div>
            <MixerSlider label="Burmese TTS voiceover" value={ttsPercent} onChange={setTtsPercent} />
            {narrationStatus ? <p role="status" className="rounded-lg border border-[var(--alice-border)] bg-[var(--alice-card)] px-2.5 py-2 text-[11px] text-brand-foreground">{narrationStatus}</p> : null}
            <label className="inline-flex cursor-pointer items-center rounded-lg border border-[var(--alice-border)] bg-[var(--alice-card)] px-3 py-2 text-xs font-semibold text-brand-foreground hover:border-[var(--alice-primary)]">
              Upload TTS Audio (.wav/.mp3)
              <input type="file" accept="audio/wav,.wav,audio/mpeg,.mp3" className="sr-only" onChange={(event) => { handleUploadNarration(event.target.files?.[0] ?? null); event.currentTarget.value = ""; }} />
            </label>
            <MixerSlider label="Background music" value={bgmPercent} onChange={setBgmPercent} disabled={!hasBgmTrack} hint={hasBgmTrack ? `${bgmFile?.name ?? bgmPreset} · stays independent from original audio` : "Add a BGM audio file to enable this track."} />
            <label className="inline-flex cursor-pointer items-center rounded-lg border border-white/15 bg-white/5 px-3 py-2 text-xs font-medium text-brand-foreground">Choose BGM audio<input type="file" accept="audio/*,.mp3,.wav,.m4a,.ogg" className="sr-only" onChange={(event) => { const file = event.target.files?.[0] ?? null; setBgmFile(file); if (file) { setBgmPercent((current) => current || 25); setNotice(`Added ${file.name} as a separate BGM track.`); } }} /></label>
          </section>

          <section className="studio-subcard space-y-3 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="font-semibold text-brand-foreground">Subtitle Track · Burmese SRT</h2>
                <p className="text-[11px] text-brand-muted">{cues.length} cues · edit text and per-cue timing</p>
              </div>
              <div className="flex flex-wrap gap-2">
                <label className="inline-flex cursor-pointer items-center rounded-lg border border-[var(--alice-border)] bg-[var(--alice-card)] px-3 py-2 text-xs font-semibold text-brand-foreground hover:border-[var(--alice-primary)]">
                  Upload Subtitles (.srt)
                  <input type="file" accept=".srt,application/x-subrip,text/plain" className="sr-only" onChange={(event) => { void handleUploadSubtitles(event.target.files?.[0] ?? null); event.currentTarget.value = ""; }} />
                </label>
                <button type="button" disabled={!cues.length} onClick={downloadEditedSrt} className="rounded-lg border border-[var(--alice-border)] bg-[var(--alice-card)] px-3 py-2 text-xs font-semibold text-brand-foreground disabled:opacity-45">Download Edited .srt</button>
              </div>
            </div>
            {subtitleStatus ? <p role="status" className="rounded-lg border border-[var(--alice-border)] bg-[var(--alice-card)] px-2.5 py-2 text-[11px] text-brand-foreground">{subtitleStatus}</p> : null}
            <div className="flex flex-wrap items-center gap-1.5" aria-label="Global subtitle timing offset">
              <span className="mr-1 text-xs text-brand-muted">Shift all cues</span>
              {([-500, -100, 100, 500] as const).map((offset) => <button key={offset} type="button" disabled={!cues.length} onClick={() => setCues((current) => shiftQuickTimelineCues(current, offset))} className="rounded-md border border-white/15 px-2 py-1 text-[11px] text-brand-foreground disabled:opacity-40">{offset > 0 ? "+" : ""}{(offset / 1000).toFixed(1)}s</button>)}
            </div>
            <div className="max-h-[26rem] space-y-2 overflow-y-auto pr-1">
              {cues.map((cue, index) => <CueEditorRow key={`${index}-${cue.startMs}`} cue={cue} index={index} onText={(text) => updateCueText(index, text)} onTime={(field, value) => updateCueTime(index, field, value)} onSeek={() => seekToCue(cue)} />)}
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
          {exporting && screenWakeLock.isSupported && screenWakeLock.isActive ? <p className="mt-2 inline-flex min-h-8 items-center rounded-full border border-emerald-400/20 bg-emerald-400/5 px-2.5 text-[11px] text-emerald-300">Screen Awake Lock Active</p> : null}
          {exporting ? <progress aria-label="MP4 export progress" max={100} value={exportProgress} className="mt-2 h-2 w-full accent-[var(--alice-primary)]" /> : null}
          <div className="mt-3 w-full rounded-lg border border-white/10 bg-black/50 p-2.5">
            <h3 className="mb-1 text-[11px] font-semibold text-brand-foreground">Live Export Log</h3>
            <div role="log" aria-live="polite" aria-label="Live Export Log" className="max-h-36 space-y-0.5 overflow-y-auto font-mono text-[10px] text-brand-foreground">
              {exportLog.length ? exportLog.map((line, index) => <p key={`${index}-${line}`}>{line}</p>) : <p className="text-brand-muted">Export steps and errors will appear here.</p>}
            </div>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={!cues.length} onClick={downloadEditedSrt} className="rounded-lg border border-white/15 bg-white/5 px-4 py-2.5 text-xs font-semibold text-brand-foreground disabled:opacity-45">Download Edited .srt</button>
          <button type="button" disabled={!canExport} onClick={() => void exportMp4()} className="min-h-11 rounded-lg bg-[var(--alice-primary)] px-4 py-2.5 text-xs font-bold text-[var(--alice-primary-contrast)] disabled:cursor-not-allowed disabled:opacity-45">{exporting ? "Exporting MP4…" : "Export MP4 Video"}</button>
          {exporting ? <button type="button" onClick={cancelExport} className="min-h-11 rounded-lg border border-[var(--alice-primary)]/55 bg-[var(--alice-primary)]/10 px-4 py-2.5 text-xs font-bold text-brand-foreground hover:bg-[var(--alice-primary)]/20">Cancel Export</button> : null}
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
  onSeek,
}: {
  cue: QuickTimelineCue;
  index: number;
  onText: (text: string) => void;
  onTime: (field: CueTimeField, value: string) => void;
  onSeek: () => void;
}) {
  return (
    <div className="rounded-lg border border-white/10 bg-black/20 p-2.5" onClick={onSeek}>
      <button type="button" onClick={onSeek} aria-label={`Preview subtitle cue ${index + 1} in video`} className="mb-2 flex w-full items-center justify-between gap-2 rounded-md px-1 py-1 text-left text-[10px] text-brand-muted hover:bg-white/5 hover:text-brand-foreground">
        <span className="font-semibold">Cue {index + 1} · click to preview</span>
        <span>{formatCueSeconds(cue.startMs)}s – {formatCueSeconds(cue.endMs)}s</span>
      </button>
      <input type="text" value={cue.text} onChange={(event) => onText(event.target.value)} aria-label={`Subtitle cue ${index + 1} text`} onFocus={onSeek} className="studio-input w-full text-xs" />
      <div className="mt-2 grid grid-cols-2 gap-2">
        <label className="space-y-1 text-[10px] text-brand-muted">Start (seconds)<input type="number" min="0" step="0.1" value={formatCueSeconds(cue.startMs)} onChange={(event) => onTime("startMs", event.target.value)} className="studio-input w-full text-xs" /></label>
        <label className="space-y-1 text-[10px] text-brand-muted">End (seconds)<input type="number" min="0" step="0.1" value={formatCueSeconds(cue.endMs)} onChange={(event) => onTime("endMs", event.target.value)} className="studio-input w-full text-xs" /></label>
      </div>
    </div>
  );
}
