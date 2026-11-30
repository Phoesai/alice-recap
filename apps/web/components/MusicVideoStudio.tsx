"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { type Locale } from "@alice/core/i18n";
import { readLocalByokKeys } from "@/lib/byok-local";
import { apiFetch } from "@/lib/client-api";
import { dictionary, translate } from "@/lib/i18n";
import { compressAudioForGemini } from "@/lib/mv-audio-compress";
import {
  analyzePcmAudio,
  decodeAudioFileToBuffer,
  extractChannelsFromAudioBuffer,
} from "@/lib/mv-audio-dsp";
import {
  BEAT_LICENSE_OPTIONS,
  clampVarispeedRate,
  createDefaultBeatCreditConfig,
} from "@/lib/mv-freebeat-dsp";
import { clearMvHandoff, readMvHandoff } from "@/lib/mv-handoff";
import {
  applyParsedMetadata,
  cleanFilename,
  createInitialTrackMeta,
  probeAudioDurationFromBlob,
  replaceBlobUrl,
  revokeBlobUrlSafe,
  updateTrackMetaField,
  validateAudioFile,
} from "@/lib/mv-metadata";
import { buildCoverPrompt, getMvMoodById, MV_MOODS } from "@/lib/mv-moods";
import { exportMusicVideo, type MvExportResult } from "@/lib/mv-mp4-exporter";
import { MV_PIXEL_SCENES } from "@/lib/mv-pixel-art";
import {
  createDefaultRenderConfig,
  drawMusicVideoFrame,
  parseMvLyricsText,
  type MvBackdropCache,
} from "@/lib/mv-renderer";
import {
  injectBeatCreditIntoDescription,
  lyricsToSrt,
  nudgeLyricTimestamp,
  scaleLyricsForVarispeed,
} from "@/lib/mv-srt";
import {
  buildThumbnailCreatorHandoffUrl,
  saveThumbnailHandoff,
} from "@/lib/thumbnail-handoff";
import {
  MV_ASPECT_RATIOS,
  MV_DIMENSIONS,
  type MvAudioAnalysis,
  type MvBeatCreditConfig,
  type MvBeatLicenseType,
  type MvExportProgress,
  type MvLyricSegment,
  type MvPixelSceneId,
  type MvRenderConfig,
  type MvTrackMeta,
  type MvTranscribeResult,
  type MvTypographyFont,
  type MvVisualMode,
  type MvVisualizerStyle,
  type MvYoutubeSeoPack,
} from "@/lib/mv-types";
import {
  IconAlert,
  IconCheck,
  IconDownload,
  IconImage,
  IconMusic,
  IconPlay,
  IconSparkles,
  IconUpload,
} from "./Icons";
import { formatMvTime, MvWaveformScrubber } from "./MvWaveformScrubber";

const VISUALIZER_STYLES: readonly MvVisualizerStyle[] = [
  "bars-64",
  "dual-mirror",
  "circular-ring",
  "waveline",
  "none",
];

const TYPOGRAPHY_FONTS: readonly MvTypographyFont[] = [
  "Noto Sans Myanmar",
  "Padauk",
  "Pyidaungsu",
];

export function MusicVideoStudio({ locale }: { locale: Locale }) {
  const t = dictionary(locale);

  const [meta, setMeta] = useState<MvTrackMeta>(() => createInitialTrackMeta());
  const [config, setConfig] = useState<MvRenderConfig>(() => createDefaultRenderConfig());
  const [analysis, setAnalysis] = useState<MvAudioAnalysis | null>(null);
  const [audioBuffer, setAudioBuffer] = useState<AudioBuffer | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [coverImageEl, setCoverImageEl] = useState<HTMLImageElement | null>(null);
  const [lyricsRaw, setLyricsRaw] = useState("");
  const [rawLyricsForAlign, setRawLyricsForAlign] = useState("");
  const [moodQuery, setMoodQuery] = useState("");

  const [hasLocalByokKey, setHasLocalByokKey] = useState(false);
  const [handoffLoadedNotice, setHandoffLoadedNotice] = useState(false);
  const [detectedSubGenre, setDetectedSubGenre] = useState<string>("");
  const [transcribing, setTranscribing] = useState(false);
  const [transcribeError, setTranscribeError] = useState<string | null>(null);
  const [youtubeSeo, setYoutubeSeo] = useState<MvYoutubeSeoPack | null>(null);
  const [copiedSeoKey, setCopiedSeoKey] = useState<string | null>(null);

  const [beatCredit, setBeatCredit] = useState<MvBeatCreditConfig>(() =>
    createDefaultBeatCreditConfig(),
  );
  const [voiceTagBuffer, setVoiceTagBuffer] = useState<AudioBuffer | null>(null);
  const [voiceTagFileName, setVoiceTagFileName] = useState<string>("");

  const [decoding, setDecoding] = useState(false);
  const [decodeError, setDecodeError] = useState<string | null>(null);
  const [copiedPrompt, setCopiedPrompt] = useState(false);

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTimeSec, setCurrentTimeSec] = useState(0);

  const [exporting, setExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState<MvExportProgress | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportResult, setExportResult] = useState<{
    url: string;
    result: MvExportResult;
  } | null>(null);

  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const backdropCacheRef = useRef<MvBackdropCache | undefined>(undefined);
  const abortControllerRef = useRef<AbortController | null>(null);

  const urlsRef = useRef<{
    audio: string | null;
    cover: string | null;
    exported: string | null;
  }>({ audio: null, cover: null, exported: null });

  urlsRef.current.audio = audioUrl;
  urlsRef.current.cover = config.coverImageUrl;
  urlsRef.current.exported = exportResult?.url ?? null;

  // Cleanup all blob URLs & active export on unmount & check Local BYOK Gemini key + /images handoff
  useEffect(() => {
    setHasLocalByokKey(Boolean(readLocalByokKeys().geminiApiKey));

    if (typeof window !== "undefined") {
      const params = new URLSearchParams(window.location.search);
      const sourceParam = params.get("source");
      const handoff = readMvHandoff();
      if (handoff && (sourceParam === "images" || sourceParam || handoff.imageDataUrl)) {
        setConfig((prev) => ({
          ...prev,
          coverImageUrl: handoff.imageDataUrl,
          visualMode: "cover-spectrum",
        }));
        if (typeof Image !== "undefined") {
          const img = new Image();
          img.onload = () => setCoverImageEl(img);
          img.src = handoff.imageDataUrl;
        }
        if (handoff.title || handoff.artist) {
          setMeta((prev) =>
            applyParsedMetadata(prev, {
              ...(handoff.title ? { title: handoff.title } : {}),
              ...(handoff.artist ? { artist: handoff.artist } : {}),
            }),
          );
        }
        setHandoffLoadedNotice(true);
        clearMvHandoff();
      }
    }

    return () => {
      abortControllerRef.current?.abort();
      revokeBlobUrlSafe(urlsRef.current.audio);
      revokeBlobUrlSafe(urlsRef.current.cover);
      revokeBlobUrlSafe(urlsRef.current.exported);
    };
  }, []);

  // Keep preview HTML5 audio playbackRate synced to Analog Tape Varispeed (0.98x-1.02x)
  useEffect(() => {
    if (audioElRef.current) {
      audioElRef.current.playbackRate = beatCredit.playbackRate;
    }
  }, [beatCredit.playbackRate, audioUrl]);

  const selectedMood = useMemo(() => getMvMoodById(config.moodId), [config.moodId]);
  const coverPrompt = useMemo(
    () => buildCoverPrompt(selectedMood, meta),
    [selectedMood, meta],
  );

  const effectiveSeoDescription = useMemo(() => {
    if (!youtubeSeo) return "";
    return injectBeatCreditIntoDescription(
      youtubeSeo.description,
      beatCredit.beatProducer,
      beatCredit.licenseType,
    );
  }, [youtubeSeo, beatCredit.beatProducer, beatCredit.licenseType]);

  const filteredMoods = useMemo(() => {
    const q = moodQuery.trim().toLowerCase();
    if (!q) return MV_MOODS;
    return MV_MOODS.filter(
      (m) =>
        m.nameEn.toLowerCase().includes(q) ||
        m.nameMy.toLowerCase().includes(q) ||
        m.category.toLowerCase().includes(q) ||
        m.descriptionEn.toLowerCase().includes(q),
    );
  }, [moodQuery]);

  const previewDims = useMemo(() => {
    if (config.aspectRatio === "9:16") return { w: 540, h: 960 };
    if (config.aspectRatio === "1:1") return { w: 720, h: 720 };
    return { w: 960, h: 540 };
  }, [config.aspectRatio]);

  // Import manual MM:SS | Line text only when user explicitly edits the quick textarea
  function handleLyricsRawChange(nextRaw: string) {
    setLyricsRaw(nextRaw);
    const duration = meta.durationSec || analysis?.durationSec || 300;
    const segments = parseMvLyricsText(nextRaw, duration);
    setConfig((prev) => ({ ...prev, lyrics: segments }));
  }

  // Draw deterministic preview frame whenever state or playback position updates
  useEffect(() => {
    const canvas = previewCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    if (!backdropCacheRef.current && typeof document !== "undefined") {
      const surface = document.createElement("canvas");
      surface.width = previewDims.w;
      surface.height = previewDims.h;
      backdropCacheRef.current = { key: "", canvas: surface };
    }

    drawMusicVideoFrame(
      ctx,
      {
        width: previewDims.w,
        height: previewDims.h,
        meta,
        config,
        analysis,
        coverImage: coverImageEl,
        backdropCache: backdropCacheRef.current,
      },
      currentTimeSec,
    );
  }, [previewDims, meta, config, analysis, coverImageEl, currentTimeSec]);

  // Real-time preview animation loop synced to HTML5 <audio> playback
  useEffect(() => {
    if (!isPlaying) return;
    let rafId = 0;
    const tick = () => {
      const audioEl = audioElRef.current;
      if (audioEl) {
        setCurrentTimeSec(audioEl.currentTime);
        if (audioEl.ended) {
          setIsPlaying(false);
          return;
        }
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying]);

  async function handleAudioSelected(file: File | null) {
    if (!file) return;
    setDecodeError(null);
    const check = validateAudioFile(file);
    if (!check.ok) {
      if (check.code === "EMPTY_FILE") setDecodeError(t["mv.errEmptyFile"]);
      else if (check.code === "FILE_TOO_LARGE") setDecodeError(t["mv.errFileTooLarge"]);
      else setDecodeError(t["mv.errUnsupportedFormat"]);
      return;
    }

    setIsPlaying(false);
    setCurrentTimeSec(0);
    setDecoding(true);

    const parsedName = cleanFilename(file.name);
    const nextAudioUrl = replaceBlobUrl(audioUrl, file);
    setAudioUrl(nextAudioUrl);

    setMeta((prev) =>
      applyParsedMetadata(prev, {
        title: parsedName.title,
        artist: parsedName.artist,
        featuring: parsedName.featuring,
        fileName: file.name,
        fileSizeBytes: file.size,
        mimeType: file.type || "audio/mpeg",
      }),
    );

    try {
      const [probedDuration, decodedBuffer] = await Promise.all([
        probeAudioDurationFromBlob(file),
        decodeAudioFileToBuffer(file),
      ]);

      const pcm = extractChannelsFromAudioBuffer(decodedBuffer);
      const dspResult = analyzePcmAudio(pcm, { fps: config.fps });

      setAudioBuffer(decodedBuffer);
      setAnalysis(dspResult);
      setMeta((prev) =>
        applyParsedMetadata(prev, {
          durationSec: dspResult.durationSec || probedDuration || prev.durationSec,
        }),
      );
    } catch (err) {
      setDecodeError(err instanceof Error ? err.message : "Failed to decode audio file.");
    } finally {
      setDecoding(false);
    }
  }

  function handleCoverSelected(file: File | null) {
    if (!file) return;
    const nextUrl = replaceBlobUrl(config.coverImageUrl, file);
    setConfig((prev) => ({ ...prev, coverImageUrl: nextUrl }));
    if (nextUrl && typeof Image !== "undefined") {
      const img = new Image();
      img.onload = () => setCoverImageEl(img);
      img.src = nextUrl;
    }
  }

  function handleClearCover() {
    const nextUrl = replaceBlobUrl(config.coverImageUrl, null);
    setConfig((prev) => ({ ...prev, coverImageUrl: nextUrl }));
    setCoverImageEl(null);
  }

  function handleTogglePlay() {
    const audioEl = audioElRef.current;
    if (!audioEl || !audioUrl) return;
    if (isPlaying) {
      audioEl.pause();
      setIsPlaying(false);
    } else {
      void audioEl.play().then(
        () => setIsPlaying(true),
        () => setIsPlaying(false),
      );
    }
  }

  function handleSeek(timeSec: number) {
    setCurrentTimeSec(timeSec);
    if (audioElRef.current) {
      audioElRef.current.currentTime = timeSec;
    }
  }

  async function handleCopyPrompt() {
    try {
      await navigator.clipboard.writeText(coverPrompt);
      setCopiedPrompt(true);
      window.setTimeout(() => setCopiedPrompt(false), 1800);
    } catch {
      // clipboard blocked
    }
  }

  async function handleCopySeo(key: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedSeoKey(key);
      window.setTimeout(() => setCopiedSeoKey((prev) => (prev === key ? null : prev)), 1800);
    } catch {
      // clipboard blocked
    }
  }

  async function handleTranscribeOrAlign(mode: "transcribe" | "align") {
    if (!audioBuffer) return;
    if (mode === "align" && !rawLyricsForAlign.trim()) {
      setTranscribeError(t["mv.lyrics.rawPlaceholder"]);
      return;
    }

    setTranscribeError(null);
    setTranscribing(true);
    const localKey = readLocalByokKeys().geminiApiKey?.trim() || "";
    setHasLocalByokKey(Boolean(localKey));

    try {
      const compressed = await compressAudioForGemini(audioBuffer);
      const mergedLyrics: MvLyricSegment[] = [];
      let latestSeo: MvYoutubeSeoPack | null = null;
      let latestMoodId: string | null = null;

      for (const seg of compressed.segments) {
        const res = await apiFetch<{
          result: MvTranscribeResult;
        }>("/api/music-video/transcribe", {
          method: "POST",
          body: JSON.stringify({
            mode,
            audioBase64: seg.base64,
            audioMimeType: seg.mimeType,
            durationSec: seg.durationSec,
            startOffsetSec: seg.startOffsetSec,
            rawLyrics: mode === "align" && seg.index === 0 ? rawLyricsForAlign.trim() : undefined,
            title: meta.title || undefined,
            artist: meta.artist || undefined,
            bpm: analysis?.bpm,
            moodId: config.moodId,
            beatProducer: beatCredit.beatProducer || undefined,
            licenseType: beatCredit.licenseType,
            ...(localKey ? { byokGeminiKey: localKey } : {}),
          }),
        });

        if (!res.ok) {
          throw new Error(res.error.error || "Transcription failed.");
        }

        const data = res.data.result;
        for (const item of data.lyrics) {
          mergedLyrics.push({
            ...item,
            id: `lyric-${mergedLyrics.length + 1}`,
          });
        }
        latestSeo = data.youtubeSeo;
        latestMoodId = data.detectedMoodId;
        if (data.subGenre) setDetectedSubGenre(data.subGenre);
      }

      if (mergedLyrics.length > 0) {
        setConfig((prev) => ({
          ...prev,
          lyrics: mergedLyrics,
          ...(latestMoodId ? { moodId: latestMoodId } : {}),
        }));
      }
      if (latestSeo) {
        setYoutubeSeo(latestSeo);
      }
    } catch (err) {
      setTranscribeError(err instanceof Error ? err.message : "Transcription failed.");
    } finally {
      setTranscribing(false);
    }
  }

  function handleUpdateLyricText(id: string, text: string) {
    setConfig((prev) => ({
      ...prev,
      lyrics: prev.lyrics.map((l) => (l.id === id ? { ...l, text } : l)),
    }));
  }

  function handleToggleLyricHook(id: string) {
    setConfig((prev) => ({
      ...prev,
      lyrics: prev.lyrics.map((l) => (l.id === id ? { ...l, isHook: !l.isHook } : l)),
    }));
  }

  function handleNudgeLyric(id: string, deltaSec: number) {
    setConfig((prev) => ({
      ...prev,
      lyrics: nudgeLyricTimestamp(prev.lyrics, id, deltaSec, "both"),
    }));
  }

  function handleAddLyricLine() {
    const startSec = Number(currentTimeSec.toFixed(2));
    const endSec = Number((startSec + 4).toFixed(2));
    setConfig((prev) => ({
      ...prev,
      lyrics: [
        ...prev.lyrics,
        {
          id: `lyric-${Date.now()}`,
          startSec,
          endSec,
          text: "",
          isHook: false,
        },
      ].sort((a, b) => a.startSec - b.startSec),
    }));
  }

  function handleRemoveLyricLine(id: string) {
    setConfig((prev) => ({
      ...prev,
      lyrics: prev.lyrics.filter((l) => l.id !== id),
    }));
  }

  function handleDownloadSrt() {
    if (config.lyrics.length === 0) return;
    const varispeedLyrics = scaleLyricsForVarispeed(config.lyrics, beatCredit.playbackRate);
    const srtContent = lyricsToSrt(varispeedLyrics);
    const blob = new Blob([srtContent], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${(meta.title || "lyrics")
      .trim()
      .replace(/[^a-zA-Z0-9\u1000-\u109F_-]+/g, "_")}.srt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  async function handleVoiceTagSelected(file: File | null) {
    if (!file) return;
    try {
      const buf = await decodeAudioFileToBuffer(file);
      setVoiceTagBuffer(buf);
      setVoiceTagFileName(file.name);
    } catch (err) {
      setDecodeError(err instanceof Error ? err.message : "Failed to decode voice tag audio.");
    }
  }

  function handleClearVoiceTag() {
    setVoiceTagBuffer(null);
    setVoiceTagFileName("");
  }

  function handleOpenInThumbnailCreator() {
    let imageDataUrl = "";
    if (coverImageEl && coverImageEl.naturalWidth > 0 && typeof document !== "undefined") {
      try {
        const tmp = document.createElement("canvas");
        tmp.width = coverImageEl.naturalWidth;
        tmp.height = coverImageEl.naturalHeight;
        const tctx = tmp.getContext("2d");
        if (tctx) {
          tctx.drawImage(coverImageEl, 0, 0);
          imageDataUrl = tmp.toDataURL("image/png");
        }
      } catch {
        // fallback below
      }
    }
    if (!imageDataUrl && config.coverImageUrl?.startsWith("data:")) {
      imageDataUrl = config.coverImageUrl;
    }
    if (!imageDataUrl && previewCanvasRef.current) {
      try {
        imageDataUrl = previewCanvasRef.current.toDataURL("image/png");
      } catch {
        // ignore tainted canvas
      }
    }

    const badgeText = detectedSubGenre || selectedMood.nameEn;
    const titleText = meta.title.trim() || "MUSIC VIDEO";

    if (imageDataUrl) {
      saveThumbnailHandoff({
        imageDataUrl,
        title: titleText,
        badge: badgeText,
        ratio: config.aspectRatio,
        source: "music-video",
      });
    }

    const url = buildThumbnailCreatorHandoffUrl({
      source: "images",
      ratio: "16:9",
      title: titleText,
      badge: badgeText,
    });
    if (typeof window !== "undefined") {
      window.location.assign(url);
    }
  }

  async function handleExport() {
    if (!audioBuffer || !analysis) return;
    setExportError(null);
    setExporting(true);

    const controller = new AbortController();
    abortControllerRef.current = controller;

    try {
      const result = await exportMusicVideo({
        audioBuffer,
        analysis,
        meta,
        config,
        coverImage: coverImageEl,
        voiceTagBuffer,
        beatCredit,
        signal: controller.signal,
        onProgress: (prog) => setExportProgress(prog),
      });

      const nextExportUrl = replaceBlobUrl(exportResult?.url ?? null, result.blob);
      if (nextExportUrl) {
        setExportResult({ url: nextExportUrl, result });
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        setExportError(t["mv.errCancelled"]);
      } else {
        setExportError(err instanceof Error ? err.message : "Export failed.");
      }
    } finally {
      setExporting(false);
      abortControllerRef.current = null;
    }
  }

  function handleCancelExport() {
    abortControllerRef.current?.abort();
  }

  const downloadFilename = `${(meta.title || "alice-music-video")
    .trim()
    .replace(/[^a-zA-Z0-9\u1000-\u109F_-]+/g, "_")}.${exportResult?.result.extension ?? "mp4"}`;

  const targetDims = MV_DIMENSIONS[config.aspectRatio];

  return (
    <div className="space-y-6 overflow-x-hidden pb-6">
      {audioUrl ? (
        <audio
          ref={audioElRef}
          src={audioUrl}
          preload="metadata"
          onEnded={() => setIsPlaying(false)}
          className="hidden"
        />
      ) : null}

      {/* Studio Header */}
      <div className="studio-card flex flex-wrap items-center justify-between gap-4 p-4 sm:p-6">
        <div className="min-w-0 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-rose-500/30 to-amber-500/30 text-amber-200">
              <IconMusic className="h-4 w-4" />
            </span>
            <h1 className="text-xl font-bold tracking-tight text-white sm:text-2xl">
              {t["mv.title"]}
            </h1>
            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/40 bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-200">
              <IconCheck className="h-3 w-3" />
              {t["mv.freeBadge"]}
            </span>
          </div>
          <p lang={locale} className="max-w-2xl text-xs leading-relaxed text-white/70 sm:text-sm">
            {t["mv.subtitle"]}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="mv-open-thumbnail-btn"
            onClick={handleOpenInThumbnailCreator}
            className="studio-btn-secondary min-h-[44px] !text-xs"
          >
            <IconImage className="h-3.5 w-3.5" />
            <span>{t["mv.handoff.openThumbnailBtn"]}</span>
          </button>
          <a href="/hub" className="studio-btn-secondary min-h-[44px] !text-xs">
            <span>{t["nav.hub"]}</span>
          </a>
        </div>
      </div>

      {handoffLoadedNotice ? (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-emerald-400/40 bg-emerald-500/15 px-4 py-2.5 text-xs text-emerald-100">
          <span className="flex items-center gap-2">
            <IconCheck className="h-4 w-4 shrink-0" />
            {t["mv.handoff.loadedFromImages"]}
          </span>
          <button
            type="button"
            onClick={() => setHandoffLoadedNotice(false)}
            className="rounded px-2 py-0.5 text-[11px] hover:bg-white/10"
          >
            ×
          </button>
        </div>
      ) : null}

      {/* Step 1: Audio & LUFS Analysis */}
      <section data-testid="mv-step-1" className="studio-card space-y-4 p-4 sm:p-6">
        <h2 className="text-sm font-bold text-white sm:text-base">{t["mv.step1"]}</h2>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <div className="space-y-3 lg:col-span-7">
            <label className="flex min-h-[104px] cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-white/20 bg-white/[0.02] px-4 py-5 text-center transition hover:border-rose-400/60 hover:bg-rose-500/[0.04]">
              <IconUpload className="h-6 w-6 text-rose-300" />
              <span className="text-xs font-medium text-white/85">{t["mv.uploadLabel"]}</span>
              <span className="studio-btn-secondary min-h-[44px] !text-xs">
                {meta.fileName || t["mv.uploadBtn"]}
              </span>
              <input
                type="file"
                accept=".mp3,.wav,.m4a,.ogg,.flac,audio/*"
                className="sr-only"
                onChange={(e) => void handleAudioSelected(e.target.files?.[0] ?? null)}
              />
            </label>

            {decoding ? (
              <div className="rounded-xl border border-sky-400/35 bg-sky-500/10 px-3.5 py-2.5 text-xs text-sky-100">
                {t["mv.decoding"]}
              </div>
            ) : null}

            {decodeError ? (
              <div className="flex items-center gap-2 rounded-xl border border-rose-400/45 bg-rose-500/15 px-3.5 py-2.5 text-xs text-rose-100">
                <IconAlert className="h-4 w-4 shrink-0" />
                <span>{decodeError}</span>
              </div>
            ) : null}

            {/* DSP Meters & Warnings */}
            {analysis ? (
              <div className="space-y-3">
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <div className="studio-subcard p-3">
                    <p className="text-[10px] uppercase tracking-wider text-white/50">
                      {t["mv.bpmLabel"]}
                    </p>
                    <p className="mt-1 text-base font-bold tabular-nums text-amber-300">
                      {analysis.bpm} BPM
                    </p>
                  </div>
                  <div className="studio-subcard p-3">
                    <p className="text-[10px] uppercase tracking-wider text-white/50">
                      {t["mv.lufsLabel"]}
                    </p>
                    <p className="mt-1 text-base font-bold tabular-nums text-white">
                      {analysis.integratedLufs.toFixed(1)} LUFS
                    </p>
                  </div>
                  <div className="studio-subcard p-3">
                    <p className="text-[10px] uppercase tracking-wider text-white/50">
                      {t["mv.truePeakLabel"]}
                    </p>
                    <p
                      className={`mt-1 text-base font-bold tabular-nums ${
                        analysis.isClipping ? "text-rose-300" : "text-emerald-300"
                      }`}
                    >
                      {analysis.truePeakDbfs.toFixed(1)} dBFS
                    </p>
                  </div>
                  <div className="studio-subcard p-3">
                    <p className="text-[10px] uppercase tracking-wider text-white/50">
                      {t["mv.durationLabel"]}
                    </p>
                    <p className="mt-1 text-base font-bold tabular-nums text-white">
                      {formatMvTime(analysis.durationSec)}
                    </p>
                  </div>
                </div>

                {analysis.isClipping ? (
                  <div className="flex items-center gap-2 rounded-xl border border-rose-400/45 bg-rose-500/15 px-3.5 py-2 text-xs text-rose-100">
                    <IconAlert className="h-4 w-4 shrink-0" />
                    <span>
                      {translate(locale, "mv.warnClipping", {
                        peak: analysis.truePeakDbfs.toFixed(1),
                      })}
                    </span>
                  </div>
                ) : null}

                {analysis.isTooQuiet ? (
                  <div className="flex items-center gap-2 rounded-xl border border-amber-400/45 bg-amber-500/15 px-3.5 py-2 text-xs text-amber-100">
                    <IconAlert className="h-4 w-4 shrink-0" />
                    <span>
                      {translate(locale, "mv.warnTooQuiet", {
                        lufs: analysis.integratedLufs.toFixed(1),
                      })}
                    </span>
                  </div>
                ) : null}

                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/10 bg-white/[0.03] px-3.5 py-2.5">
                  <div>
                    <p className="text-xs font-semibold text-white">{t["mv.normalizeToggle"]}</p>
                    <p className="text-[11px] text-white/60">
                      {config.normalizeToMinus14Lufs
                        ? translate(locale, "mv.normalizeApplied", {
                            gain:
                              analysis.gainDbForMinus14 >= 0
                                ? `+${analysis.gainDbForMinus14.toFixed(1)}`
                                : analysis.gainDbForMinus14.toFixed(1),
                          })
                        : t["mv.lufsOk"]}
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={config.normalizeToMinus14Lufs}
                    onClick={() =>
                      setConfig((prev) => ({
                        ...prev,
                        normalizeToMinus14Lufs: !prev.normalizeToMinus14Lufs,
                      }))
                    }
                    className={`min-h-[44px] rounded-xl border px-3.5 py-2 text-xs font-semibold transition ${
                      config.normalizeToMinus14Lufs
                        ? "border-emerald-400/60 bg-emerald-500/20 text-emerald-100"
                        : "border-white/15 bg-black/40 text-white/65"
                    }`}
                  >
                    {config.normalizeToMinus14Lufs ? "ON (-14 LUFS)" : "OFF"}
                  </button>
                </div>

                <MvWaveformScrubber
                  peaks={analysis.waveformPeaks}
                  durationSec={analysis.durationSec}
                  currentTimeSec={currentTimeSec}
                  isPlaying={isPlaying}
                  accentColor={selectedMood.palette.accent}
                  onSeek={handleSeek}
                  onTogglePlay={handleTogglePlay}
                  playLabel={t["mv.playBtn"]}
                  pauseLabel={t["mv.pauseBtn"]}
                />
              </div>
            ) : null}
          </div>

          {/* Metadata Inputs with userTouched Guard */}
          <div className="space-y-3 rounded-2xl border border-white/10 bg-white/[0.02] p-4 lg:col-span-5">
            <label className="block space-y-1">
              <span className="flex items-center justify-between text-xs font-medium text-white/80">
                <span>{t["mv.metaTitle"]}</span>
                {meta.userTouched.title ? (
                  <span className="text-[10px] text-emerald-300">{t["mv.metaProtected"]}</span>
                ) : null}
              </span>
              <input
                type="text"
                value={meta.title}
                onChange={(e) =>
                  setMeta((prev) => updateTrackMetaField(prev, "title", e.target.value))
                }
                placeholder="Yangon Midnight Flow"
                className="studio-input min-h-[44px]"
              />
            </label>

            <label className="block space-y-1">
              <span className="flex items-center justify-between text-xs font-medium text-white/80">
                <span>{t["mv.metaArtist"]}</span>
                {meta.userTouched.artist ? (
                  <span className="text-[10px] text-emerald-300">{t["mv.metaProtected"]}</span>
                ) : null}
              </span>
              <input
                type="text"
                value={meta.artist}
                onChange={(e) =>
                  setMeta((prev) => updateTrackMetaField(prev, "artist", e.target.value))
                }
                placeholder="ALICE"
                className="studio-input min-h-[44px]"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-xs font-medium text-white/80">{t["mv.metaFeaturing"]}</span>
              <input
                type="text"
                value={meta.featuring}
                onChange={(e) => setMeta((prev) => ({ ...prev, featuring: e.target.value }))}
                placeholder="Guest MC"
                className="studio-input min-h-[44px]"
              />
            </label>

            <label className="block space-y-1">
              <span className="flex items-center justify-between text-xs font-medium text-white/80">
                <span>{t["mv.metaChannel"]}</span>
                {meta.userTouched.channelName ? (
                  <span className="text-[10px] text-emerald-300">{t["mv.metaProtected"]}</span>
                ) : null}
              </span>
              <input
                type="text"
                value={meta.channelName}
                onChange={(e) =>
                  setMeta((prev) => updateTrackMetaField(prev, "channelName", e.target.value))
                }
                className="studio-input min-h-[44px]"
              />
            </label>
          </div>
        </div>
      </section>

      {/* Step 2: Mood & Cover Art */}
      <section data-testid="mv-step-2" className="studio-card space-y-4 p-4 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-sm font-bold text-white sm:text-base">{t["mv.step2"]}</h2>
          <div className="flex flex-wrap items-center gap-2">
            {MV_ASPECT_RATIOS.map((ratio) => {
              const active = config.aspectRatio === ratio;
              return (
                <button
                  key={ratio}
                  type="button"
                  onClick={() => setConfig((prev) => ({ ...prev, aspectRatio: ratio }))}
                  className={`min-h-[44px] rounded-xl border px-3 py-2 text-xs font-semibold transition ${
                    active
                      ? "border-rose-400/70 bg-rose-500/20 text-white"
                      : "border-white/12 bg-white/[0.03] text-white/70 hover:text-white"
                  }`}
                >
                  {ratio}
                </button>
              );
            })}
          </div>
        </div>

        {/* Visual Mode Toggle: Cover Art + Spectrum vs Pixel Art Loop (Anti-Static) */}
        <div className="space-y-3 rounded-2xl border border-white/10 bg-black/30 p-3.5 sm:p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-white/85">
              {t["mv.visualMode.label"]}
            </span>
            <div className="flex flex-wrap items-center gap-2">
              {(
                [
                  ["cover-spectrum", t["mv.visualMode.coverSpectrum"]],
                  ["pixel-loop", t["mv.visualMode.pixelLoop"]],
                ] as ReadonlyArray<readonly [MvVisualMode, string]>
              ).map(([mode, label]) => {
                const active = config.visualMode === mode;
                return (
                  <button
                    key={mode}
                    type="button"
                    data-testid={`mv-visual-mode-${mode}`}
                    onClick={() => setConfig((prev) => ({ ...prev, visualMode: mode }))}
                    className={`min-h-[44px] rounded-xl border px-3.5 py-2 text-xs font-semibold transition ${
                      active
                        ? "border-amber-400/75 bg-amber-500/20 text-amber-100"
                        : "border-white/12 bg-white/[0.03] text-white/70 hover:text-white"
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </div>

          {config.visualMode === "pixel-loop" ? (
            <div
              data-testid="mv-pixel-scene-picker"
              className="space-y-3 border-t border-white/10 pt-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-amber-200">
                  {t["mv.pixel.sceneLabel"]}
                </span>
                <button
                  type="button"
                  aria-pressed={config.pixelCrtScanlines}
                  onClick={() =>
                    setConfig((prev) => ({
                      ...prev,
                      pixelCrtScanlines: !prev.pixelCrtScanlines,
                    }))
                  }
                  className={`min-h-[38px] rounded-xl border px-3 text-xs font-semibold transition ${
                    config.pixelCrtScanlines
                      ? "border-emerald-400/55 bg-emerald-500/15 text-emerald-100"
                      : "border-white/12 bg-white/[0.03] text-white/65"
                  }`}
                >
                  {t["mv.pixel.crtToggle"]}
                </button>
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-5">
                {MV_PIXEL_SCENES.map((scene) => {
                  const active = config.pixelSceneId === scene.id;
                  return (
                    <button
                      key={scene.id}
                      type="button"
                      data-testid={`mv-pixel-scene-${scene.id}`}
                      onClick={() =>
                        setConfig((prev) => ({
                          ...prev,
                          pixelSceneId: scene.id as MvPixelSceneId,
                          moodId: scene.recommendedMoodId,
                        }))
                      }
                      className={`flex min-h-[64px] flex-col items-start justify-between gap-1 rounded-xl border p-3 text-left transition ${
                        active
                          ? "border-amber-400/80 bg-amber-500/18 text-white"
                          : "border-white/10 bg-white/[0.025] text-white/80 hover:border-white/25"
                      }`}
                    >
                      <div className="flex w-full items-center justify-between gap-2">
                        <span className="text-xs font-bold">
                          {locale === "my" ? scene.nameMy : scene.nameEn}
                        </span>
                        <span
                          className="h-3 w-3 shrink-0 rounded-sm ring-1 ring-white/30"
                          style={{ backgroundColor: scene.palette.accent }}
                        />
                      </div>
                      <span className="line-clamp-2 text-[10px] text-white/55">
                        {locale === "my" ? scene.descriptionMy : scene.descriptionEn}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* 22 Bilingual Hip-Hop Moods Grid */}
          <div className="space-y-3 lg:col-span-8">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-white/80">
                {t["mv.moodLabel"]} ({filteredMoods.length}/22)
              </span>
              <input
                type="search"
                value={moodQuery}
                onChange={(e) => setMoodQuery(e.target.value)}
                placeholder={t["mv.moodSearchPlaceholder"]}
                className="studio-input !w-full sm:!w-64"
              />
            </div>

            <div className="grid max-h-[340px] grid-cols-1 gap-2 overflow-y-auto pr-1 sm:grid-cols-2 xl:grid-cols-3">
              {filteredMoods.map((mood) => {
                const active = config.moodId === mood.id;
                return (
                  <button
                    key={mood.id}
                    type="button"
                    data-testid={`mv-mood-${mood.id}`}
                    onClick={() =>
                      setConfig((prev) => ({
                        ...prev,
                        moodId: mood.id,
                        visualizer: mood.defaultVisualizer,
                      }))
                    }
                    className={`flex min-h-[64px] flex-col items-start justify-between gap-1 rounded-xl border p-3 text-left transition ${
                      active
                        ? "border-rose-400/80 bg-rose-500/18 text-white"
                        : "border-white/10 bg-white/[0.025] text-white/80 hover:border-white/25"
                    }`}
                  >
                    <div className="flex w-full items-center justify-between gap-2">
                      <span className="text-xs font-bold">
                        {locale === "my" ? mood.nameMy : mood.nameEn}
                      </span>
                      <span
                        className="h-3 w-3 shrink-0 rounded-full ring-1 ring-white/30"
                        style={{ backgroundColor: mood.palette.accent }}
                      />
                    </div>
                    <span className="line-clamp-1 text-[10px] text-white/55">
                      {locale === "my" ? mood.descriptionMy : mood.descriptionEn}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Cover Upload + Copyright-Safe Prompt */}
          <div className="space-y-3 rounded-2xl border border-white/10 bg-white/[0.02] p-4 lg:col-span-4">
            <label className="flex min-h-[44px] cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed border-white/25 bg-black/30 px-3 py-3 text-xs font-semibold text-white/85 hover:border-rose-400/60">
              <IconImage className="h-4 w-4 text-rose-300" />
              <span>{t["mv.coverUploadLabel"]}</span>
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp"
                className="sr-only"
                onChange={(e) => handleCoverSelected(e.target.files?.[0] ?? null)}
              />
            </label>

            {config.coverImageUrl ? (
              <div className="space-y-2">
                <img
                  src={config.coverImageUrl}
                  alt="Cover artwork preview"
                  className="aspect-square w-full rounded-xl border border-white/15 object-cover"
                />
                <button
                  type="button"
                  onClick={handleClearCover}
                  className="studio-btn-secondary min-h-[44px] w-full !text-xs"
                >
                  {t["mv.coverClearBtn"]}
                </button>
              </div>
            ) : null}

            <div className="space-y-2 rounded-xl border border-white/10 bg-black/35 p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-[11px] font-semibold text-amber-200">
                  <IconSparkles className="h-3.5 w-3.5" />
                  {t["mv.coverPromptTitle"]}
                </span>
                <button
                  type="button"
                  onClick={() => void handleCopyPrompt()}
                  className="rounded-lg border border-white/15 bg-white/10 px-2.5 py-1 text-[10px] font-semibold text-white hover:bg-white/20"
                >
                  {copiedPrompt ? t["common.copied"] : t["mv.copyPromptBtn"]}
                </button>
              </div>
              <p className="text-[11px] leading-relaxed text-white/65">{coverPrompt}</p>
            </div>
          </div>
        </div>
      </section>

      {/* Step 3: Live Preview & Visualizer */}
      <section data-testid="mv-step-3" className="studio-card space-y-4 p-4 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-bold text-white sm:text-base">{t["mv.step3"]}</h2>
          {audioUrl ? (
            <button
              type="button"
              onClick={handleTogglePlay}
              className="studio-btn-primary min-h-[44px] !text-xs"
            >
              <IconPlay className="h-3.5 w-3.5" />
              <span>{isPlaying ? t["mv.pauseBtn"] : t["mv.playBtn"]}</span>
            </button>
          ) : null}
        </div>

        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          <div className="flex items-center justify-center rounded-2xl border border-white/10 bg-black/50 p-3 lg:col-span-7">
            <canvas
              ref={previewCanvasRef}
              width={previewDims.w}
              height={previewDims.h}
              data-testid="mv-preview-canvas"
              className="max-h-[460px] w-auto max-w-full rounded-xl border border-white/10 shadow-2xl"
            />
          </div>

          <div className="space-y-4 lg:col-span-5">
            <div className="space-y-1.5">
              <p className="text-xs font-semibold text-white/80">{t["mv.visualizerLabel"]}</p>
              <div className="grid grid-cols-2 gap-2">
                {VISUALIZER_STYLES.map((style) => {
                  const active = config.visualizer === style;
                  return (
                    <button
                      key={style}
                      type="button"
                      onClick={() => setConfig((prev) => ({ ...prev, visualizer: style }))}
                      className={`min-h-[44px] rounded-xl border px-3 py-2 text-xs font-semibold transition ${
                        active
                          ? "border-rose-400/75 bg-rose-500/20 text-white"
                          : "border-white/12 bg-white/[0.03] text-white/70 hover:text-white"
                      }`}
                    >
                      {translate(locale, `mv.vis.${style}`)}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-1.5">
              <p className="text-xs font-semibold text-white/80">{t["mv.fontLabel"]}</p>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {TYPOGRAPHY_FONTS.map((font) => {
                  const active = config.fontFamily === font;
                  return (
                    <button
                      key={font}
                      type="button"
                      onClick={() => setConfig((prev) => ({ ...prev, fontFamily: font }))}
                      className={`min-h-[44px] rounded-xl border px-2.5 py-2 text-xs font-semibold transition ${
                        active
                          ? "border-amber-400/75 bg-amber-500/20 text-amber-100"
                          : "border-white/12 bg-white/[0.03] text-white/70 hover:text-white"
                      }`}
                    >
                      {font}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <button
                type="button"
                aria-pressed={config.showFilmGrain}
                onClick={() =>
                  setConfig((prev) => ({ ...prev, showFilmGrain: !prev.showFilmGrain }))
                }
                className={`min-h-[44px] rounded-xl border px-3 py-2 text-xs font-semibold transition ${
                  config.showFilmGrain
                    ? "border-emerald-400/55 bg-emerald-500/15 text-emerald-100"
                    : "border-white/12 bg-white/[0.03] text-white/65"
                }`}
              >
                {t["mv.filmGrainToggle"]}
              </button>
              <button
                type="button"
                aria-pressed={config.showBpmBadge}
                onClick={() =>
                  setConfig((prev) => ({ ...prev, showBpmBadge: !prev.showBpmBadge }))
                }
                className={`min-h-[44px] rounded-xl border px-3 py-2 text-xs font-semibold transition ${
                  config.showBpmBadge
                    ? "border-emerald-400/55 bg-emerald-500/15 text-emerald-100"
                    : "border-white/12 bg-white/[0.03] text-white/65"
                }`}
              >
                {t["mv.bpmBadgeToggle"]}
              </button>
            </div>

            <label className="block space-y-1.5">
              <span className="text-xs font-semibold text-white/80">{t["mv.lyricsLabel"]}</span>
              <textarea
                rows={3}
                value={lyricsRaw}
                onChange={(e) => handleLyricsRawChange(e.target.value)}
                placeholder={t["mv.lyricsPlaceholder"]}
                className="studio-input font-mono text-xs"
              />
            </label>
          </div>
        </div>
      </section>

      {/* Module 2A: AI Lyrics, Forced Alignment & Synced Karaoke Editor */}
      <section data-testid="mv-lyrics-panel" className="studio-card space-y-4 p-4 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-white sm:text-base">{t["mv.lyrics.title"]}</h2>
            <p className="mt-0.5 text-xs text-white/60">{t["mv.lyrics.subtitle"]}</p>
            <p className="mt-1 text-[11px] text-amber-200/80">
              {hasLocalByokKey ? t["mv.lyrics.byokHint"] : t["mv.lyrics.serverHint"]}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!audioBuffer || transcribing}
              onClick={() => void handleTranscribeOrAlign("transcribe")}
              data-testid="mv-btn-transcribe"
              className="studio-btn-primary min-h-[44px] !text-xs"
            >
              <IconSparkles className="h-3.5 w-3.5" />
              <span>{transcribing ? t["mv.lyrics.processing"] : t["mv.lyrics.transcribeBtn"]}</span>
            </button>
            <button
              type="button"
              disabled={!audioBuffer || !rawLyricsForAlign.trim() || transcribing}
              onClick={() => void handleTranscribeOrAlign("align")}
              data-testid="mv-btn-align"
              className="studio-btn-secondary min-h-[44px] !text-xs"
            >
              <span>{t["mv.lyrics.alignBtn"]}</span>
            </button>
            <button
              type="button"
              disabled={config.lyrics.length === 0}
              onClick={handleDownloadSrt}
              data-testid="mv-btn-download-srt"
              className="studio-btn-secondary min-h-[44px] !text-xs"
            >
              <IconDownload className="h-3.5 w-3.5" />
              <span>{t["mv.lyrics.downloadSrtBtn"]}</span>
            </button>
          </div>
        </div>

        <label className="block space-y-1.5">
          <span className="text-xs font-semibold text-white/80">{t["mv.lyrics.rawLabel"]}</span>
          <textarea
            rows={3}
            value={rawLyricsForAlign}
            onChange={(e) => setRawLyricsForAlign(e.target.value)}
            placeholder={t["mv.lyrics.rawPlaceholder"]}
            data-testid="mv-raw-lyrics-input"
            className="studio-input text-xs leading-relaxed"
          />
        </label>

        {transcribeError ? (
          <div className="flex items-center gap-2 rounded-xl border border-rose-400/45 bg-rose-500/15 px-3.5 py-2.5 text-xs text-rose-100">
            <IconAlert className="h-4 w-4 shrink-0" />
            <span>{transcribeError}</span>
          </div>
        ) : null}

        {/* Inline Synced Lyrics Editor */}
        <div className="space-y-2 rounded-2xl border border-white/10 bg-black/30 p-3 sm:p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-white/80">
              Synced Karaoke Lines ({config.lyrics.length})
            </span>
            <button
              type="button"
              onClick={handleAddLyricLine}
              className="studio-btn-secondary min-h-[40px] !px-3 !py-1.5 !text-xs"
            >
              {t["mv.lyrics.addLineBtn"]}
            </button>
          </div>

          {config.lyrics.length === 0 ? (
            <p className="py-3 text-xs text-white/50">{t["mv.lyrics.emptyState"]}</p>
          ) : (
            <div className="max-h-[280px] space-y-2 overflow-y-auto pr-1">
              {config.lyrics.map((seg) => (
                <div
                  key={seg.id}
                  className="flex flex-wrap items-center gap-2 rounded-xl border border-white/10 bg-white/[0.025] p-2 sm:flex-nowrap"
                >
                  <button
                    type="button"
                    onClick={() => handleSeek(seg.startSec)}
                    className="min-h-[38px] shrink-0 rounded-lg border border-white/15 bg-black/40 px-2.5 font-mono text-[11px] tabular-nums text-amber-300 hover:border-amber-400/60"
                  >
                    {formatMvTime(seg.startSec)}–{formatMvTime(seg.endSec)}
                  </button>

                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={() => handleNudgeLyric(seg.id, -0.1)}
                      className="min-h-[38px] rounded-lg border border-white/10 bg-white/[0.04] px-2 font-mono text-[11px] text-white/80 hover:bg-white/10"
                    >
                      {t["mv.lyrics.nudgeEarlier"]}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleNudgeLyric(seg.id, 0.1)}
                      className="min-h-[38px] rounded-lg border border-white/10 bg-white/[0.04] px-2 font-mono text-[11px] text-white/80 hover:bg-white/10"
                    >
                      {t["mv.lyrics.nudgeLater"]}
                    </button>
                  </div>

                  <input
                    type="text"
                    value={seg.text}
                    onChange={(e) => handleUpdateLyricText(seg.id, e.target.value)}
                    className="studio-input min-h-[38px] flex-1 !py-1.5 text-xs"
                  />

                  <button
                    type="button"
                    aria-pressed={Boolean(seg.isHook)}
                    onClick={() => handleToggleLyricHook(seg.id)}
                    className={`min-h-[38px] shrink-0 rounded-lg border px-2.5 text-[10px] font-bold tracking-wider transition ${
                      seg.isHook
                        ? "border-amber-400/75 bg-amber-500/20 text-amber-200"
                        : "border-white/12 bg-white/[0.03] text-white/50"
                    }`}
                  >
                    {t["mv.lyrics.hookBadge"]}
                  </button>

                  <button
                    type="button"
                    aria-label="Remove lyric line"
                    onClick={() => handleRemoveLyricLine(seg.id)}
                    className="min-h-[38px] shrink-0 rounded-lg border border-white/10 px-2.5 text-xs text-white/55 hover:border-rose-400/50 hover:text-rose-200"
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* YouTube Hip-Hop SEO Pack */}
        {youtubeSeo ? (
          <div
            data-testid="mv-seo-pack"
            className="space-y-3 rounded-2xl border border-amber-400/25 bg-amber-500/[0.06] p-4"
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-bold uppercase tracking-wider text-amber-200">
                {t["mv.seo.title"]}
              </h3>
            </div>

            <div className="space-y-1.5">
              <p className="text-[11px] font-semibold text-white/75">{t["mv.seo.titlesLabel"]}</p>
              <div className="space-y-1.5">
                {youtubeSeo.titles.map((titleOption, idx) => (
                  <div
                    key={idx}
                    className="flex items-center justify-between gap-2 rounded-xl border border-white/10 bg-black/35 px-3 py-2"
                  >
                    <span className="text-xs text-white/90">{titleOption}</span>
                    <button
                      type="button"
                      onClick={() => void handleCopySeo(`title-${idx}`, titleOption)}
                      className="shrink-0 rounded-lg border border-white/15 bg-white/10 px-2.5 py-1 text-[10px] font-semibold text-white hover:bg-white/20"
                    >
                      {copiedSeoKey === `title-${idx}` ? t["mv.seo.copied"] : t["mv.seo.copyBtn"]}
                    </button>
                  </div>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <p className="text-[11px] font-semibold text-white/75">{t["mv.seo.descLabel"]}</p>
                <button
                  type="button"
                  onClick={() => void handleCopySeo("desc", effectiveSeoDescription)}
                  className="rounded-lg border border-white/15 bg-white/10 px-2.5 py-1 text-[10px] font-semibold text-white hover:bg-white/20"
                >
                  {copiedSeoKey === "desc" ? t["mv.seo.copied"] : t["mv.seo.copyBtn"]}
                </button>
              </div>
              <pre className="whitespace-pre-wrap rounded-xl border border-white/10 bg-black/35 p-3 font-sans text-xs leading-relaxed text-white/80">
                {effectiveSeoDescription}
              </pre>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <p className="text-[11px] font-semibold text-white/75">{t["mv.seo.tagsLabel"]}</p>
                <button
                  type="button"
                  onClick={() => void handleCopySeo("tags", youtubeSeo.tags.join(", "))}
                  className="rounded-lg border border-white/15 bg-white/10 px-2.5 py-1 text-[10px] font-semibold text-white hover:bg-white/20"
                >
                  {copiedSeoKey === "tags" ? t["mv.seo.copied"] : t["mv.seo.copyBtn"]}
                </button>
              </div>
              <p className="rounded-xl border border-white/10 bg-black/35 p-2.5 text-[11px] text-white/70">
                {youtubeSeo.tags.join(", ")}
              </p>
            </div>
          </div>
        ) : null}
      </section>

      {/* Module 2B: Optional Free-Beat & Channel Protection (Web Audio DSP + Beat Credit Ledger) */}
      <details
        data-testid="mv-freebeat-panel"
        className="studio-card group p-4 sm:p-6"
      >
        <summary className="flex cursor-pointer list-none items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-white sm:text-base">{t["mv.protection.title"]}</h2>
            <p className="mt-0.5 text-xs text-white/60">{t["mv.protection.subtitle"]}</p>
          </div>
          <span className="rounded-full border border-white/15 bg-white/[0.05] px-3 py-1 text-[11px] font-semibold text-white/75">
            {beatCredit.playbackRate.toFixed(3)}x
            {voiceTagFileName ? " · Tag ON" : ""}
          </span>
        </summary>

        <div className="mt-4 grid grid-cols-1 gap-4 border-t border-white/10 pt-4 lg:grid-cols-12">
          <div className="space-y-3 lg:col-span-6">
            <label className="block space-y-1">
              <span className="text-xs font-medium text-white/80">
                {t["mv.protection.producerLabel"]}
              </span>
              <input
                type="text"
                value={beatCredit.beatProducer}
                onChange={(e) =>
                  setBeatCredit((prev) => ({ ...prev, beatProducer: e.target.value }))
                }
                placeholder={t["mv.protection.producerPlaceholder"]}
                className="studio-input min-h-[44px]"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-xs font-medium text-white/80">
                {t["mv.protection.licenseLabel"]}
              </span>
              <select
                value={beatCredit.licenseType}
                onChange={(e) =>
                  setBeatCredit((prev) => ({
                    ...prev,
                    licenseType: e.target.value as MvBeatLicenseType,
                  }))
                }
                className="studio-input min-h-[44px]"
              >
                {BEAT_LICENSE_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id} className="bg-neutral-900 text-white">
                    {locale === "my" ? opt.labelMy : opt.labelEn}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="space-y-3 lg:col-span-6">
            <div className="space-y-1.5">
              <span className="block text-xs font-medium text-white/80">
                {t["mv.protection.voiceTagLabel"]}
              </span>
              <div className="flex flex-wrap items-center gap-2">
                <label className="studio-btn-secondary min-h-[44px] cursor-pointer !text-xs">
                  <IconUpload className="h-3.5 w-3.5" />
                  <span>{voiceTagFileName || t["mv.uploadBtn"]}</span>
                  <input
                    type="file"
                    accept=".mp3,.wav,.m4a,.ogg,audio/*"
                    className="sr-only"
                    onChange={(e) => void handleVoiceTagSelected(e.target.files?.[0] ?? null)}
                  />
                </label>
                {voiceTagBuffer ? (
                  <button
                    type="button"
                    onClick={handleClearVoiceTag}
                    className="studio-btn-secondary min-h-[44px] !text-xs text-rose-200"
                  >
                    {t["mv.protection.voiceTagClear"]}
                  </button>
                ) : null}
              </div>
            </div>

            <div className="space-y-1.5">
              <span className="block text-xs font-medium text-white/80">
                {t["mv.protection.tagPositionLabel"]}
              </span>
              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    ["intro", t["mv.protection.posIntro"]],
                    ["outro", t["mv.protection.posOutro"]],
                    ["both", t["mv.protection.posBoth"]],
                  ] as const
                ).map(([pos, label]) => (
                  <button
                    key={pos}
                    type="button"
                    onClick={() =>
                      setBeatCredit((prev) => ({ ...prev, introTagPosition: pos }))
                    }
                    className={`min-h-[40px] rounded-xl border px-2 text-xs font-semibold transition ${
                      beatCredit.introTagPosition === pos
                        ? "border-rose-400/75 bg-rose-500/20 text-white"
                        : "border-white/12 bg-white/[0.03] text-white/70"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <label className="block space-y-1.5">
              <span className="flex items-center justify-between text-xs font-medium text-white/80">
                <span>{t["mv.protection.varispeedLabel"]}</span>
                <span className="font-mono text-amber-300">
                  {beatCredit.playbackRate.toFixed(3)}x
                </span>
              </span>
              <input
                type="range"
                min={0.98}
                max={1.02}
                step={0.005}
                value={beatCredit.playbackRate}
                onChange={(e) =>
                  setBeatCredit((prev) => ({
                    ...prev,
                    playbackRate: clampVarispeedRate(Number(e.target.value)),
                  }))
                }
                className="w-full accent-rose-400"
              />
              <span className="block text-[11px] text-white/55">
                {t["mv.protection.varispeedHint"]}
              </span>
            </label>
          </div>
        </div>
      </details>

      {/* Step 4: Export 1080p MP4 */}
      <section data-testid="mv-step-4" className="studio-card space-y-4 p-4 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-white sm:text-base">{t["mv.step4"]}</h2>
            <p className="mt-0.5 text-xs text-white/60">
              {targetDims.width}×{targetDims.height} · {t["mv.exportSpec"]}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {exporting ? (
              <button
                type="button"
                onClick={handleCancelExport}
                className="studio-btn-secondary min-h-[44px] border-rose-400/50 text-rose-200 hover:bg-rose-500/20"
              >
                {t["mv.cancelExportBtn"]}
              </button>
            ) : null}

            <button
              type="button"
              disabled={!audioBuffer || !analysis || exporting}
              onClick={() => void handleExport()}
              className="studio-btn-primary min-h-[44px]"
            >
              <IconDownload className="h-4 w-4" />
              <span>{exporting ? t["mv.exportingBtn"] : t["mv.exportBtn"]}</span>
            </button>
          </div>
        </div>

        {exportProgress && exporting ? (
          <div className="space-y-2 rounded-xl border border-white/10 bg-black/35 p-3.5">
            <div className="flex items-center justify-between text-xs text-white/80">
              <span className="uppercase tracking-wider">
                {exportProgress.encoderName} · {exportProgress.phase}
              </span>
              <span className="font-mono tabular-nums">
                {exportProgress.encodedFrames}/{exportProgress.totalFrames} ({exportProgress.percent}
                %)
              </span>
            </div>
            <div className="h-2.5 w-full overflow-hidden rounded-full bg-white/10">
              <div
                className="h-full rounded-full bg-gradient-to-r from-rose-500 to-amber-400 transition-all"
                style={{ width: `${exportProgress.percent}%` }}
              />
            </div>
          </div>
        ) : null}

        {exportError ? (
          <div className="flex items-center gap-2 rounded-xl border border-rose-400/45 bg-rose-500/15 px-3.5 py-2.5 text-xs text-rose-100">
            <IconAlert className="h-4 w-4 shrink-0" />
            <span>{exportError}</span>
          </div>
        ) : null}

        {exportResult ? (
          <div className="space-y-3 rounded-2xl border border-emerald-400/40 bg-emerald-500/10 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="flex items-center gap-2 text-sm font-bold text-emerald-100">
                <IconCheck className="h-4 w-4" />
                {t["mv.exportDoneTitle"]} ({exportResult.result.width}×{exportResult.result.height} ·{" "}
                {(exportResult.result.blob.size / (1024 * 1024)).toFixed(2)} MB)
              </span>
              <a
                href={exportResult.url}
                download={downloadFilename}
                className="studio-btn-primary min-h-[44px] !text-xs"
              >
                <IconDownload className="h-3.5 w-3.5" />
                <span>{t["mv.downloadMp4Btn"]}</span>
              </a>
            </div>
            <video
              src={exportResult.url}
              controls
              playsInline
              className="max-h-[380px] w-full rounded-xl border border-white/15 bg-black"
            />
          </div>
        ) : null}
      </section>
    </div>
  );
}
