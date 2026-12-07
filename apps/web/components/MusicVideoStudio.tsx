"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { type Locale } from "@alice/core/i18n";
import { readLocalByokKeys } from "@/lib/byok-local";
import { apiFetch } from "@/lib/client-api";
import { dictionary, translate } from "@/lib/i18n";
import { FallbackAttributionPill } from "./FallbackAttributionPill";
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
import {
  MV_PHOTO_PIXEL_PALETTES,
  MV_PIXEL_BLOCK_SIZES,
  pixelizeImageElementToDataUrl,
  type MvPhotoPixelPaletteId,
  type MvPixelBlockSize,
} from "@/lib/mv-photo-to-pixel";
import {
  clampPixelLoopSpeed,
  derivePixelSceneFromPrompt,
  getPixelBufferDimensions,
  MV_PIXEL_MOTIONS,
  MV_PIXEL_SCENES,
} from "@/lib/mv-pixel-art";
import { exportPixelLoopAnimatedGif, exportPixelLoopWebm } from "@/lib/mv-pixel-gif";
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
  type MvPixelMotionPreset,
  type MvPixelPaletteId,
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

  // AI Cover Prompt & Artwork Generator state
  const [ideaInput, setIdeaInput] = useState("");
  const [translatingIdea, setTranslatingIdea] = useState(false);
  const [editablePrompt, setEditablePrompt] = useState("");
  const [promptEditedByUser, setPromptEditedByUser] = useState(false);
  const [generatingCover, setGeneratingCover] = useState(false);
  const [coverGenError, setCoverGenError] = useState<string | null>(null);
  const [coverGeneratedNotice, setCoverGeneratedNotice] = useState(false);
  const [coverProvider, setCoverProvider] = useState<string | null>(null);

  // Pixel Lab (Custom Scene Prompt + Photo->Pixel + Pixel->GIF/WebM) state
  const [pixelLabTab, setPixelLabTab] = useState<"presets" | "photo" | "gif">("presets");
  const [pixelPromptInput, setPixelPromptInput] = useState("");
  const [pixelBackdropImageEl, setPixelBackdropImageEl] = useState<HTMLImageElement | null>(null);
  const [photoPixelSourceEl, setPhotoPixelSourceEl] = useState<HTMLImageElement | null>(null);
  const [photoPixelPalette, setPhotoPixelPalette] =
    useState<MvPhotoPixelPaletteId>("cyberpunk-neon");
  const [photoPixelBlockSize, setPhotoPixelBlockSize] = useState<MvPixelBlockSize>(10);
  const [photoPixelPreviewUrl, setPhotoPixelPreviewUrl] = useState<string | null>(null);
  const [exportingPixelLoop, setExportingPixelLoop] = useState(false);
  const [pixelLoopExportResult, setPixelLoopExportResult] = useState<{
    url: string;
    fileName: string;
    type: "gif" | "webm";
  } | null>(null);
  const [pixelLoopError, setPixelLoopError] = useState<string | null>(null);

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
    pixelLoop: string | null;
  }>({ audio: null, cover: null, exported: null, pixelLoop: null });

  urlsRef.current.audio = audioUrl;
  urlsRef.current.cover = config.coverImageUrl;
  urlsRef.current.exported = exportResult?.url ?? null;
  urlsRef.current.pixelLoop = pixelLoopExportResult?.url ?? null;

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
      revokeBlobUrlSafe(urlsRef.current.pixelLoop);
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
  const activeCoverPrompt = promptEditedByUser ? editablePrompt : coverPrompt;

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
        pixelBackdropImage: pixelBackdropImageEl,
        backdropCache: backdropCacheRef.current,
      },
      currentTimeSec,
    );
  }, [previewDims, meta, config, analysis, coverImageEl, pixelBackdropImageEl, currentTimeSec]);

  // Live re-quantize Photo -> Pixel Art preview whenever palette/block size/CRT/aspect changes
  useEffect(() => {
    if (!photoPixelSourceEl || typeof document === "undefined") return;
    try {
      const pxDims = getPixelBufferDimensions(config.aspectRatio);
      const dataUrl = pixelizeImageElementToDataUrl(photoPixelSourceEl, {
        targetWidth: pxDims.width,
        targetHeight: pxDims.height,
        paletteId: photoPixelPalette,
        blockSize: photoPixelBlockSize,
        crtScanlines: config.pixelCrtScanlines,
      });
      setPhotoPixelPreviewUrl(dataUrl);
    } catch {
      // ignore headless canvas errors
    }
  }, [
    photoPixelSourceEl,
    photoPixelPalette,
    photoPixelBlockSize,
    config.pixelCrtScanlines,
    config.aspectRatio,
  ]);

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
      await navigator.clipboard.writeText(activeCoverPrompt);
      setCopiedPrompt(true);
      window.setTimeout(() => setCopiedPrompt(false), 1800);
    } catch {
      // clipboard blocked
    }
  }

  async function handleTranslateIdea() {
    const idea = ideaInput.trim();
    if (!idea) return;
    setTranslatingIdea(true);
    setCoverGenError(null);
    const localKey = readLocalByokKeys().geminiApiKey?.trim() || "";
    try {
      const res = await apiFetch<{ prompt: string }>("/api/music-video/prompt", {
        method: "POST",
        headers: localKey ? { "x-gemini-api-key": localKey } : undefined,
        body: JSON.stringify({
          idea,
          moodId: config.moodId,
          title: meta.title || undefined,
          artist: meta.artist || undefined,
          target: "cover",
          ...(localKey ? { byokGeminiKey: localKey } : {}),
        }),
      });
      if (!res.ok) {
        setCoverGenError(res.error.error);
        return;
      }
      setEditablePrompt(res.data.prompt);
      setPromptEditedByUser(true);
    } finally {
      setTranslatingIdea(false);
    }
  }

  async function handleGenerateCoverArtwork() {
    const promptText = activeCoverPrompt.trim();
    if (!promptText) return;
    setGeneratingCover(true);
    setCoverGenError(null);
    setCoverGeneratedNotice(false);
    const localKey = readLocalByokKeys().geminiApiKey?.trim() || "";
    try {
      const res = await apiFetch<{ imageDataUrl: string; provider?: string }>("/api/images/generate", {
        method: "POST",
        headers: localKey ? { "x-gemini-api-key": localKey } : undefined,
        body: JSON.stringify({
          prompt: promptText,
          moodId: config.moodId,
          title: meta.title || undefined,
          ...(localKey ? { byokGeminiKey: localKey } : {}),
        }),
      });
      if (!res.ok) {
        setCoverGenError(res.error.error);
        return;
      }
      const nextDataUrl = res.data.imageDataUrl;
      setCoverProvider(res.data.provider ?? "unknown");
      revokeBlobUrlSafe(config.coverImageUrl);
      setConfig((prev) => ({
        ...prev,
        coverImageUrl: nextDataUrl,
        visualMode: "cover-spectrum",
      }));
      if (typeof Image !== "undefined") {
        const img = new Image();
        img.onload = () => setCoverImageEl(img);
        img.src = nextDataUrl;
      }
      setCoverGeneratedNotice(true);
    } finally {
      setGeneratingCover(false);
    }
  }

  async function handleApplyPixelPrompt() {
    const raw = pixelPromptInput.trim();
    if (!raw) return;
    const derived = derivePixelSceneFromPrompt(raw);
    setConfig((prev) => ({
      ...prev,
      visualMode: "pixel-loop",
      pixelSceneId: derived.sceneId,
      pixelPaletteId: derived.paletteId,
      pixelMotionPreset: derived.motionPreset,
      pixelCustomPrompt: raw,
    }));

    const localKey = readLocalByokKeys().geminiApiKey?.trim() || "";
    const res = await apiFetch<{
      prompt: string;
      pixelSuggestion?: {
        sceneId: MvPixelSceneId;
        paletteId: MvPixelPaletteId;
        motionPreset: MvPixelMotionPreset;
      };
    }>("/api/music-video/prompt", {
      method: "POST",
      headers: localKey ? { "x-gemini-api-key": localKey } : undefined,
      body: JSON.stringify({
        idea: raw,
        moodId: config.moodId,
        title: meta.title || undefined,
        target: "pixel",
        ...(localKey ? { byokGeminiKey: localKey } : {}),
      }),
    });
    if (res.ok && res.data.pixelSuggestion) {
      const s = res.data.pixelSuggestion;
      setConfig((prev) => ({
        ...prev,
        pixelSceneId: s.sceneId,
        pixelPaletteId: s.paletteId,
        pixelMotionPreset: s.motionPreset,
        pixelCustomPrompt: res.data.prompt,
      }));
    }
  }

  function handlePhotoToPixelSelected(file: File | null) {
    if (!file || typeof URL === "undefined" || typeof Image === "undefined") return;
    setPixelLoopError(null);
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      setPhotoPixelSourceEl(img);
      URL.revokeObjectURL(objectUrl);
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      setPixelLoopError("Could not load image file for pixel conversion.");
    };
    img.src = objectUrl;
  }

  function handleApplyPhotoPixelToMv() {
    if (!photoPixelPreviewUrl || typeof Image === "undefined") return;
    const img = new Image();
    img.onload = () => setPixelBackdropImageEl(img);
    img.src = photoPixelPreviewUrl;
    setConfig((prev) => ({
      ...prev,
      visualMode: "pixel-loop",
      pixelCustomBackdropUrl: photoPixelPreviewUrl,
      pixelPaletteId: photoPixelPalette,
    }));
  }

  function handleResetPhotoPixel() {
    setPixelBackdropImageEl(null);
    setConfig((prev) => ({
      ...prev,
      pixelCustomBackdropUrl: null,
      pixelPaletteId: "scene-default",
    }));
  }

  async function handleExportPixelLoop(format: "gif" | "webm") {
    setPixelLoopError(null);
    setExportingPixelLoop(true);
    try {
      const pxDims = getPixelBufferDimensions(config.aspectRatio);
      const opts = {
        width: pxDims.width,
        height: pxDims.height,
        sceneId: config.pixelSceneId,
        motionPreset: config.pixelMotionPreset ?? "rapper-bounce",
        loopSpeed: config.pixelLoopSpeed ?? 1,
        paletteId: config.pixelPaletteId ?? "scene-default",
        showCrtScanlines: config.pixelCrtScanlines,
        customBackdropImage: pixelBackdropImageEl,
        analysis,
        durationSec: 1.8,
        fps: format === "gif" ? 12 : 24,
      };
      if (format === "gif") {
        const res = exportPixelLoopAnimatedGif(opts);
        const nextUrl = replaceBlobUrl(pixelLoopExportResult?.url ?? null, res.blob);
        if (nextUrl) {
          setPixelLoopExportResult({ url: nextUrl, fileName: res.fileName, type: "gif" });
        }
      } else {
        const res = await exportPixelLoopWebm(opts);
        const nextUrl = replaceBlobUrl(pixelLoopExportResult?.url ?? null, res.blob);
        if (nextUrl) {
          setPixelLoopExportResult({ url: nextUrl, fileName: res.fileName, type: "webm" });
        }
      }
    } catch (err) {
      setPixelLoopError(err instanceof Error ? err.message : "Pixel loop export failed.");
    } finally {
      setExportingPixelLoop(false);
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
        pixelBackdropImage: pixelBackdropImageEl,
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
            <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-rose-500/30 to-amber-500/30 text-[var(--alice-link)]">
              <IconMusic className="h-4 w-4" />
            </span>
            <h1 className="text-xl font-bold tracking-tight text-brand-foreground sm:text-2xl">
              {t["mv.title"]}
            </h1>
            <span className="inline-flex items-center gap-1 rounded-full border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-2.5 py-0.5 text-[11px] font-semibold text-[var(--alice-link)]">
              <IconCheck className="h-3 w-3" />
              {t["mv.freeBadge"]}
            </span>
          </div>
          <p lang={locale} className="max-w-2xl text-xs leading-relaxed text-brand-muted sm:text-sm">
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
        <div className="flex items-center justify-between gap-2 rounded-xl border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-4 py-2.5 text-xs text-[var(--alice-link)]">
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
        <h2 className="text-sm font-bold text-brand-foreground sm:text-base">{t["mv.step1"]}</h2>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <div className="space-y-3 lg:col-span-7">
            <label className="flex min-h-[104px] cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-white/20 bg-white/[0.02] px-4 py-5 text-center transition hover:border-[var(--alice-primary)]/40 hover:bg-[var(--alice-primary)]/15/[0.04]">
              <IconUpload className="h-6 w-6 text-[var(--alice-link)]" />
              <span className="text-xs font-medium text-brand-muted">{t["mv.uploadLabel"]}</span>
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
              <div className="rounded-xl border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-3.5 py-2.5 text-xs text-[var(--alice-link)]">
                {t["mv.decoding"]}
              </div>
            ) : null}

            {decodeError ? (
              <div className="flex items-center gap-2 rounded-xl border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-3.5 py-2.5 text-xs text-[var(--alice-link)]">
                <IconAlert className="h-4 w-4 shrink-0" />
                <span>{decodeError}</span>
              </div>
            ) : null}

            {/* DSP Meters & Warnings */}
            {analysis ? (
              <div className="space-y-3">
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <div className="studio-subcard p-3">
                    <p className="text-[10px] uppercase tracking-wider text-brand-muted">
                      {t["mv.bpmLabel"]}
                    </p>
                    <p className="mt-1 text-base font-bold tabular-nums text-[var(--alice-link)]">
                      {analysis.bpm} BPM
                    </p>
                  </div>
                  <div className="studio-subcard p-3">
                    <p className="text-[10px] uppercase tracking-wider text-brand-muted">
                      {t["mv.lufsLabel"]}
                    </p>
                    <p className="mt-1 text-base font-bold tabular-nums text-brand-foreground">
                      {analysis.integratedLufs.toFixed(1)} LUFS
                    </p>
                  </div>
                  <div className="studio-subcard p-3">
                    <p className="text-[10px] uppercase tracking-wider text-brand-muted">
                      {t["mv.truePeakLabel"]}
                    </p>
                    <p
                      className={`mt-1 text-base font-bold tabular-nums ${
                        analysis.isClipping ? "text-[var(--alice-link)]" : "text-[var(--alice-link)]"
                      }`}
                    >
                      {analysis.truePeakDbfs.toFixed(1)} dBFS
                    </p>
                  </div>
                  <div className="studio-subcard p-3">
                    <p className="text-[10px] uppercase tracking-wider text-brand-muted">
                      {t["mv.durationLabel"]}
                    </p>
                    <p className="mt-1 text-base font-bold tabular-nums text-brand-foreground">
                      {formatMvTime(analysis.durationSec)}
                    </p>
                  </div>
                </div>

                {analysis.isClipping ? (
                  <div className="flex items-center gap-2 rounded-xl border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-3.5 py-2 text-xs text-[var(--alice-link)]">
                    <IconAlert className="h-4 w-4 shrink-0" />
                    <span>
                      {translate(locale, "mv.warnClipping", {
                        peak: analysis.truePeakDbfs.toFixed(1),
                      })}
                    </span>
                  </div>
                ) : null}

                {analysis.isTooQuiet ? (
                  <div className="flex items-center gap-2 rounded-xl border border-[var(--alice-accent)]/55 bg-[var(--alice-accent)]/20 px-3.5 py-2 text-xs text-[var(--alice-link)]">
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
                    <p className="text-xs font-semibold text-brand-foreground">{t["mv.normalizeToggle"]}</p>
                    <p className="text-[11px] text-brand-muted">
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
                        ? "border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 text-[var(--alice-link)]"
                        : "border-white/15 bg-black/40 text-brand-muted"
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
              <span className="flex items-center justify-between text-xs font-medium text-brand-muted">
                <span>{t["mv.metaTitle"]}</span>
                {meta.userTouched.title ? (
                  <span className="text-[10px] text-[var(--alice-link)]">{t["mv.metaProtected"]}</span>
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
              <span className="flex items-center justify-between text-xs font-medium text-brand-muted">
                <span>{t["mv.metaArtist"]}</span>
                {meta.userTouched.artist ? (
                  <span className="text-[10px] text-[var(--alice-link)]">{t["mv.metaProtected"]}</span>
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
              <span className="text-xs font-medium text-brand-muted">{t["mv.metaFeaturing"]}</span>
              <input
                type="text"
                value={meta.featuring}
                onChange={(e) => setMeta((prev) => ({ ...prev, featuring: e.target.value }))}
                placeholder="Guest MC"
                className="studio-input min-h-[44px]"
              />
            </label>

            <label className="block space-y-1">
              <span className="flex items-center justify-between text-xs font-medium text-brand-muted">
                <span>{t["mv.metaChannel"]}</span>
                {meta.userTouched.channelName ? (
                  <span className="text-[10px] text-[var(--alice-link)]">{t["mv.metaProtected"]}</span>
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
          <h2 className="text-sm font-bold text-brand-foreground sm:text-base">{t["mv.step2"]}</h2>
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
                      ? "border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 text-brand-foreground"
                      : "border-white/12 bg-white/[0.03] text-brand-muted hover:text-brand-foreground"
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
            <span className="text-xs font-semibold text-brand-muted">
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
                        ? "border-[var(--alice-accent)]/55 bg-[var(--alice-accent)]/20 text-[var(--alice-link)]"
                        : "border-white/12 bg-white/[0.03] text-brand-muted hover:text-brand-foreground"
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </div>

          <div
            data-testid="mv-pixel-scene-picker"
            className="space-y-3 border-t border-white/10 pt-3"
          >
            {/* 3-Tab Pixel Lab Switcher + CRT Scanlines toggle */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    ["presets", t["mv.pixel.tabPresets"]],
                    ["photo", t["mv.pixel.tabPhoto"]],
                    ["gif", t["mv.pixel.tabGif"]],
                  ] as const
                ).map(([tabId, label]) => {
                  const active = pixelLabTab === tabId;
                  return (
                    <button
                      key={tabId}
                      type="button"
                      data-testid={`mv-pixel-tab-${tabId}`}
                      onClick={() => setPixelLabTab(tabId)}
                      className={`min-h-[38px] rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
                        active
                          ? "border-[var(--alice-accent)]/55 bg-[var(--alice-accent)]/20 text-[var(--alice-link)]"
                          : "border-white/12 bg-white/[0.03] text-brand-muted hover:text-brand-foreground"
                      }`}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>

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
                    ? "border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 text-[var(--alice-link)]"
                    : "border-white/12 bg-white/[0.03] text-brand-muted"
                }`}
              >
                {t["mv.pixel.crtToggle"]}
              </button>
            </div>

            {/* Custom Pixel Scene Prompt Box (Burmese or English) */}
            <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
              <label className="flex-1 space-y-1">
                <span className="block text-[11px] font-medium text-brand-muted">
                  {t["mv.pixel.customPromptLabel"]}
                </span>
                <input
                  type="text"
                  data-testid="mv-pixel-custom-prompt-input"
                  value={pixelPromptInput}
                  onChange={(e) => setPixelPromptInput(e.target.value)}
                  placeholder={t["mv.pixel.customPromptPlaceholder"]}
                  className="studio-input min-h-[42px]"
                />
              </label>
              <button
                type="button"
                data-testid="mv-pixel-apply-prompt-btn"
                disabled={!pixelPromptInput.trim()}
                onClick={() => void handleApplyPixelPrompt()}
                className="studio-btn-secondary min-h-[42px] shrink-0 border-[var(--alice-accent)]/55 text-[var(--alice-link)] hover:bg-[var(--alice-accent)]/20"
              >
                <IconSparkles className="h-3.5 w-3.5" />
                <span>{t["mv.pixel.applyPromptBtn"]}</span>
              </button>
            </div>

            {pixelLabTab === "presets" ? (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[var(--alice-link)]">
                    {t["mv.pixel.sceneLabel"]}
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(
                      [
                        ["scene-default", "Auto"],
                        ["truecolor-16bit", "16-Bit"],
                        ["cyberpunk-neon", "Cyberpunk"],
                        ["sunset-lofi", "Sunset"],
                        ["gameboy-retro", "GameBoy"],
                      ] as ReadonlyArray<readonly [MvPixelPaletteId, string]>
                    ).map(([palId, palLabel]) => (
                      <button
                        key={palId}
                        type="button"
                        onClick={() =>
                          setConfig((prev) => ({
                            ...prev,
                            visualMode: "pixel-loop",
                            pixelPaletteId: palId,
                          }))
                        }
                        className={`rounded-lg border px-2 py-1 text-[10px] font-semibold transition ${
                          (config.pixelPaletteId ?? "scene-default") === palId
                            ? "border-[var(--alice-accent)]/55 bg-[var(--alice-accent)]/20 text-[var(--alice-link)]"
                            : "border-white/12 bg-white/[0.03] text-brand-muted hover:text-brand-foreground"
                        }`}
                      >
                        {palLabel}
                      </button>
                    ))}
                  </div>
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
                            visualMode: "pixel-loop",
                            pixelSceneId: scene.id as MvPixelSceneId,
                            moodId: scene.recommendedMoodId,
                          }))
                        }
                        className={`flex min-h-[64px] flex-col items-start justify-between gap-1 rounded-xl border p-3 text-left transition ${
                          active
                            ? "border-[var(--alice-accent)]/55 bg-[var(--alice-accent)]/20 text-brand-foreground"
                            : "border-white/10 bg-white/[0.025] text-brand-muted hover:border-white/25"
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
                        <span className="line-clamp-2 text-[10px] text-brand-muted">
                          {locale === "my" ? scene.descriptionMy : scene.descriptionEn}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}

            {pixelLabTab === "photo" ? (
              <div
                data-testid="mv-photo-to-pixel-panel"
                className="grid grid-cols-1 gap-4 rounded-xl border border-white/10 bg-black/30 p-3.5 md:grid-cols-12"
              >
                <div className="space-y-3 md:col-span-7">
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="studio-btn-secondary min-h-[44px] cursor-pointer !text-xs">
                      <IconUpload className="h-3.5 w-3.5 text-[var(--alice-link)]" />
                      <span>{t["mv.pixel.uploadPhotoBtn"]}</span>
                      <input
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                        data-testid="mv-photo-pixel-upload"
                        className="sr-only"
                        onChange={(e) =>
                          handlePhotoToPixelSelected(e.target.files?.[0] ?? null)
                        }
                      />
                    </label>
                    {pixelBackdropImageEl ? (
                      <button
                        type="button"
                        onClick={handleResetPhotoPixel}
                        className="studio-btn-secondary min-h-[44px] !text-xs text-[var(--alice-link)]"
                      >
                        {t["mv.pixel.clearPhotoBtn"]}
                      </button>
                    ) : null}
                  </div>

                  <div className="space-y-1.5">
                    <span className="block text-[11px] font-medium text-brand-muted">
                      {t["mv.pixel.paletteLabel"]}
                    </span>
                    <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
                      {MV_PHOTO_PIXEL_PALETTES.map((pal) => (
                        <button
                          key={pal.id}
                          type="button"
                          data-testid={`mv-photo-palette-${pal.id}`}
                          onClick={() => setPhotoPixelPalette(pal.id)}
                          className={`min-h-[38px] rounded-lg border px-2 py-1.5 text-[11px] font-semibold transition ${
                            photoPixelPalette === pal.id
                              ? "border-[var(--alice-accent)]/55 bg-[var(--alice-accent)]/20 text-brand-foreground"
                              : "border-white/12 bg-white/[0.03] text-brand-muted"
                          }`}
                        >
                          {locale === "my" ? pal.nameMy : pal.nameEn}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <span className="block text-[11px] font-medium text-brand-muted">
                      {t["mv.pixel.blockSizeLabel"]}
                    </span>
                    <div className="flex flex-wrap gap-2">
                      {MV_PIXEL_BLOCK_SIZES.map((sz) => (
                        <button
                          key={sz}
                          type="button"
                          data-testid={`mv-photo-block-${sz}`}
                          onClick={() => setPhotoPixelBlockSize(sz)}
                          className={`min-h-[36px] rounded-lg border px-3 text-xs font-semibold transition ${
                            photoPixelBlockSize === sz
                              ? "border-[var(--alice-accent)]/55 bg-[var(--alice-accent)]/20 text-brand-foreground"
                              : "border-white/12 bg-white/[0.03] text-brand-muted"
                          }`}
                        >
                          {sz}px
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                <div className="flex flex-col justify-between space-y-2 md:col-span-5">
                  {photoPixelPreviewUrl ? (
                    <img
                      src={photoPixelPreviewUrl}
                      alt="Pixelated photo preview"
                      className="max-h-[180px] w-full rounded-xl border border-white/15 bg-black object-contain"
                      style={{ imageRendering: "pixelated" }}
                    />
                  ) : (
                    <div className="flex h-[132px] items-center justify-center rounded-xl border border-dashed border-white/15 bg-black/40 px-4 text-center text-[11px] text-brand-muted">
                      {t["mv.pixel.uploadPhotoBtn"]}
                    </div>
                  )}

                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      data-testid="mv-photo-pixel-apply-btn"
                      disabled={!photoPixelPreviewUrl}
                      onClick={handleApplyPhotoPixelToMv}
                      className="studio-btn-primary min-h-[40px] flex-1 !text-xs"
                    >
                      {t["mv.pixel.applyPhotoToMvBtn"]}
                    </button>
                    {photoPixelPreviewUrl ? (
                      <a
                        href={photoPixelPreviewUrl}
                        download="alice-pixel-art.png"
                        data-testid="mv-photo-pixel-download-btn"
                        className="studio-btn-secondary min-h-[40px] !text-xs"
                      >
                        <IconDownload className="h-3.5 w-3.5" />
                        <span>{t["mv.pixel.downloadPixelPngBtn"]}</span>
                      </a>
                    ) : null}
                  </div>
                </div>
              </div>
            ) : null}

            {pixelLabTab === "gif" ? (
              <div
                data-testid="mv-pixel-gif-panel"
                className="space-y-3 rounded-xl border border-white/10 bg-black/30 p-3.5"
              >
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <span className="block text-[11px] font-medium text-brand-muted">
                      {t["mv.pixel.motionLabel"]}
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {MV_PIXEL_MOTIONS.map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          data-testid={`mv-pixel-motion-${m.id}`}
                          onClick={() =>
                            setConfig((prev) => ({
                              ...prev,
                              visualMode: "pixel-loop",
                              pixelMotionPreset: m.id,
                            }))
                          }
                          className={`min-h-[36px] rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition ${
                            (config.pixelMotionPreset ?? "rapper-bounce") === m.id
                              ? "border-[var(--alice-accent)]/55 bg-[var(--alice-accent)]/20 text-brand-foreground"
                              : "border-white/12 bg-white/[0.03] text-brand-muted"
                          }`}
                        >
                          {locale === "my" ? m.nameMy : m.nameEn}
                        </button>
                      ))}
                    </div>
                  </div>

                  <label className="block space-y-1.5">
                    <span className="flex items-center justify-between text-[11px] font-medium text-brand-muted">
                      <span>{t["mv.pixel.speedLabel"]}</span>
                      <span className="font-mono text-[var(--alice-link)]">
                        {clampPixelLoopSpeed(config.pixelLoopSpeed).toFixed(2)}x
                      </span>
                    </span>
                    <input
                      type="range"
                      min={0.75}
                      max={1.5}
                      step={0.05}
                      data-testid="mv-pixel-speed-slider"
                      value={clampPixelLoopSpeed(config.pixelLoopSpeed)}
                      onChange={(e) =>
                        setConfig((prev) => ({
                          ...prev,
                          visualMode: "pixel-loop",
                          pixelLoopSpeed: clampPixelLoopSpeed(Number(e.target.value)),
                        }))
                      }
                      className="w-full accent-amber-400"
                    />
                    <div className="flex gap-1.5">
                      {[0.75, 1, 1.25, 1.5].map((spd) => (
                        <button
                          key={spd}
                          type="button"
                          onClick={() =>
                            setConfig((prev) => ({
                              ...prev,
                              visualMode: "pixel-loop",
                              pixelLoopSpeed: spd,
                            }))
                          }
                          className={`rounded-md border px-2 py-0.5 text-[10px] font-mono ${
                            clampPixelLoopSpeed(config.pixelLoopSpeed) === spd
                              ? "border-[var(--alice-accent)]/55 bg-[var(--alice-accent)]/20 text-[var(--alice-link)]"
                              : "border-white/10 text-brand-muted"
                          }`}
                        >
                          {spd}x
                        </button>
                      ))}
                    </div>
                  </label>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    data-testid="mv-pixel-download-gif-btn"
                    disabled={exportingPixelLoop}
                    onClick={() => void handleExportPixelLoop("gif")}
                    className="studio-btn-primary min-h-[42px] !text-xs"
                  >
                    <IconDownload className="h-3.5 w-3.5" />
                    <span>
                      {exportingPixelLoop
                        ? t["mv.pixel.exportingLoopBtn"]
                        : t["mv.pixel.downloadGifBtn"]}
                    </span>
                  </button>
                  <button
                    type="button"
                    data-testid="mv-pixel-download-webm-btn"
                    disabled={exportingPixelLoop}
                    onClick={() => void handleExportPixelLoop("webm")}
                    className="studio-btn-secondary min-h-[42px] !text-xs"
                  >
                    <IconDownload className="h-3.5 w-3.5" />
                    <span>{t["mv.pixel.downloadWebmBtn"]}</span>
                  </button>
                </div>

                {pixelLoopError ? (
                  <p className="text-xs text-[var(--alice-link)]">{pixelLoopError}</p>
                ) : null}

                {pixelLoopExportResult ? (
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 p-3">
                    <div className="flex items-center gap-3">
                      {pixelLoopExportResult.type === "gif" ? (
                        <img
                          src={pixelLoopExportResult.url}
                          alt="Animated pixel GIF"
                          className="h-14 w-14 rounded-lg border border-white/15 bg-black object-contain"
                          style={{ imageRendering: "pixelated" }}
                        />
                      ) : null}
                      <span className="text-xs font-semibold text-[var(--alice-link)]">
                        {t["mv.pixel.loopReadyNote"]}
                      </span>
                    </div>
                    <a
                      href={pixelLoopExportResult.url}
                      download={pixelLoopExportResult.fileName}
                      className="studio-btn-primary min-h-[38px] !text-xs"
                    >
                      <IconDownload className="h-3.5 w-3.5" />
                      <span>{pixelLoopExportResult.fileName}</span>
                    </a>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* 22 Bilingual Hip-Hop Moods Grid */}
          <div className="space-y-3 lg:col-span-8">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-brand-muted">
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
                        ? "border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 text-brand-foreground"
                        : "border-white/10 bg-white/[0.025] text-brand-muted hover:border-white/25"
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
                    <span className="line-clamp-1 text-[10px] text-brand-muted">
                      {locale === "my" ? mood.descriptionMy : mood.descriptionEn}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Cover Upload + Interactive AI Cover Art Prompt & Generator */}
          <div className="space-y-3 rounded-2xl border border-white/10 bg-white/[0.02] p-4 lg:col-span-4">
            <label className="flex min-h-[44px] cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed border-white/25 bg-black/30 px-3 py-3 text-xs font-semibold text-brand-muted hover:border-[var(--alice-primary)]/40">
              <IconImage className="h-4 w-4 text-[var(--alice-link)]" />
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
                {coverGeneratedNotice ? (
                  <p className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--alice-link)]">
                    <IconCheck className="h-3.5 w-3.5 shrink-0" />
                    <span>{t["mv.coverGeneratedBadge"]}</span>
                  </p>
                ) : null}
                {coverProvider ? <FallbackAttributionPill provider={coverProvider} /> : null}
                <button
                  type="button"
                  onClick={handleClearCover}
                  className="studio-btn-secondary min-h-[44px] w-full !text-xs"
                >
                  {t["mv.coverClearBtn"]}
                </button>
              </div>
            ) : null}

            <div className="space-y-2.5 rounded-xl border border-white/10 bg-black/35 p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--alice-link)]">
                  <IconSparkles className="h-3.5 w-3.5" />
                  {t["mv.coverLabTitle"]}
                </span>
                <button
                  type="button"
                  data-testid="mv-copy-prompt-btn"
                  onClick={() => void handleCopyPrompt()}
                  className="rounded-lg border border-white/15 bg-white/10 px-2.5 py-1 text-[10px] font-semibold text-brand-foreground hover:bg-white/20"
                >
                  {copiedPrompt ? t["common.copied"] : t["mv.copyPromptBtn"]}
                </button>
              </div>

              <label className="block space-y-1">
                <span className="block text-[10px] font-medium text-brand-muted">
                  {t["mv.ideaInputLabel"]}
                </span>
                <input
                  type="text"
                  data-testid="mv-idea-input"
                  value={ideaInput}
                  onChange={(e) => setIdeaInput(e.target.value)}
                  placeholder={t["mv.ideaInputPlaceholder"]}
                  className="studio-input min-h-[40px] !text-xs"
                />
              </label>

              <button
                type="button"
                data-testid="mv-translate-idea-btn"
                disabled={!ideaInput.trim() || translatingIdea}
                onClick={() => void handleTranslateIdea()}
                className="studio-btn-secondary min-h-[38px] w-full !text-xs"
              >
                <IconSparkles className="h-3.5 w-3.5 text-[var(--alice-link)]" />
                <span>
                  {translatingIdea ? t["mv.translatingIdeaBtn"] : t["mv.translateIdeaBtn"]}
                </span>
              </button>

              <label className="block space-y-1">
                <span className="flex items-center justify-between text-[10px] font-medium text-brand-muted">
                  <span>{t["mv.editablePromptLabel"]}</span>
                  {promptEditedByUser ? (
                    <button
                      type="button"
                      onClick={() => {
                        setPromptEditedByUser(false);
                        setEditablePrompt(coverPrompt);
                      }}
                      className="text-[10px] text-[var(--alice-link)] underline hover:text-[var(--alice-link)]"
                    >
                      {t["mv.syncMoodPromptBtn"]}
                    </button>
                  ) : null}
                </span>
                <textarea
                  rows={3}
                  data-testid="mv-editable-prompt"
                  value={activeCoverPrompt}
                  onChange={(e) => {
                    setEditablePrompt(e.target.value);
                    setPromptEditedByUser(true);
                  }}
                  className="studio-input min-h-[76px] !text-[11px] leading-relaxed"
                />
              </label>

              <button
                type="button"
                data-testid="mv-generate-cover-btn"
                disabled={!activeCoverPrompt.trim() || generatingCover}
                onClick={() => void handleGenerateCoverArtwork()}
                className="studio-btn-primary min-h-[42px] w-full !text-xs"
              >
                <IconImage className="h-3.5 w-3.5" />
                <span>
                  {generatingCover ? t["mv.generatingCoverBtn"] : t["mv.generateCoverBtn"]}
                </span>
              </button>

              {coverGenError ? (
                <p className="text-[11px] text-[var(--alice-link)]">{coverGenError}</p>
              ) : null}
            </div>
          </div>
        </div>
      </section>

      {/* Step 3: Live Preview & Visualizer */}
      <section data-testid="mv-step-3" className="studio-card space-y-4 p-4 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-bold text-brand-foreground sm:text-base">{t["mv.step3"]}</h2>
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
              <p className="text-xs font-semibold text-brand-muted">{t["mv.visualizerLabel"]}</p>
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
                          ? "border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 text-brand-foreground"
                          : "border-white/12 bg-white/[0.03] text-brand-muted hover:text-brand-foreground"
                      }`}
                    >
                      {translate(locale, `mv.vis.${style}`)}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-1.5">
              <p className="text-xs font-semibold text-brand-muted">{t["mv.fontLabel"]}</p>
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
                          ? "border-[var(--alice-accent)]/55 bg-[var(--alice-accent)]/20 text-[var(--alice-link)]"
                          : "border-white/12 bg-white/[0.03] text-brand-muted hover:text-brand-foreground"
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
                    ? "border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 text-[var(--alice-link)]"
                    : "border-white/12 bg-white/[0.03] text-brand-muted"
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
                    ? "border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 text-[var(--alice-link)]"
                    : "border-white/12 bg-white/[0.03] text-brand-muted"
                }`}
              >
                {t["mv.bpmBadgeToggle"]}
              </button>
            </div>

            <label className="block space-y-1.5">
              <span className="text-xs font-semibold text-brand-muted">{t["mv.lyricsLabel"]}</span>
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
            <h2 className="text-sm font-bold text-brand-foreground sm:text-base">{t["mv.lyrics.title"]}</h2>
            <p className="mt-0.5 text-xs text-brand-muted">{t["mv.lyrics.subtitle"]}</p>
            <p className="mt-1 text-[11px] text-[var(--alice-link)]">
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
          <span className="text-xs font-semibold text-brand-muted">{t["mv.lyrics.rawLabel"]}</span>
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
          <div className="flex items-center gap-2 rounded-xl border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-3.5 py-2.5 text-xs text-[var(--alice-link)]">
            <IconAlert className="h-4 w-4 shrink-0" />
            <span>{transcribeError}</span>
          </div>
        ) : null}

        {/* Inline Synced Lyrics Editor */}
        <div className="space-y-2 rounded-2xl border border-white/10 bg-black/30 p-3 sm:p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-brand-muted">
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
            <p className="py-3 text-xs text-brand-muted">{t["mv.lyrics.emptyState"]}</p>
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
                    className="min-h-[38px] shrink-0 rounded-lg border border-white/15 bg-black/40 px-2.5 font-mono text-[11px] tabular-nums text-[var(--alice-link)] hover:border-[var(--alice-accent)]/55"
                  >
                    {formatMvTime(seg.startSec)}–{formatMvTime(seg.endSec)}
                  </button>

                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={() => handleNudgeLyric(seg.id, -0.1)}
                      className="min-h-[38px] rounded-lg border border-white/10 bg-white/[0.04] px-2 font-mono text-[11px] text-brand-muted hover:bg-white/10"
                    >
                      {t["mv.lyrics.nudgeEarlier"]}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleNudgeLyric(seg.id, 0.1)}
                      className="min-h-[38px] rounded-lg border border-white/10 bg-white/[0.04] px-2 font-mono text-[11px] text-brand-muted hover:bg-white/10"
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
                        ? "border-[var(--alice-accent)]/55 bg-[var(--alice-accent)]/20 text-[var(--alice-link)]"
                        : "border-white/12 bg-white/[0.03] text-brand-muted"
                    }`}
                  >
                    {t["mv.lyrics.hookBadge"]}
                  </button>

                  <button
                    type="button"
                    aria-label="Remove lyric line"
                    onClick={() => handleRemoveLyricLine(seg.id)}
                    className="min-h-[38px] shrink-0 rounded-lg border border-white/10 px-2.5 text-xs text-brand-muted hover:border-[var(--alice-primary)]/40 hover:text-[var(--alice-link)]"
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
            className="space-y-3 rounded-2xl border border-[var(--alice-accent)]/55 bg-[var(--alice-accent)]/20/[0.06] p-4"
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-bold uppercase tracking-wider text-[var(--alice-link)]">
                {t["mv.seo.title"]}
              </h3>
            </div>

            <div className="space-y-1.5">
              <p className="text-[11px] font-semibold text-brand-muted">{t["mv.seo.titlesLabel"]}</p>
              <div className="space-y-1.5">
                {youtubeSeo.titles.map((titleOption, idx) => (
                  <div
                    key={idx}
                    className="flex items-center justify-between gap-2 rounded-xl border border-white/10 bg-black/35 px-3 py-2"
                  >
                    <span className="text-xs text-brand-muted">{titleOption}</span>
                    <button
                      type="button"
                      onClick={() => void handleCopySeo(`title-${idx}`, titleOption)}
                      className="shrink-0 rounded-lg border border-white/15 bg-white/10 px-2.5 py-1 text-[10px] font-semibold text-brand-foreground hover:bg-white/20"
                    >
                      {copiedSeoKey === `title-${idx}` ? t["mv.seo.copied"] : t["mv.seo.copyBtn"]}
                    </button>
                  </div>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <p className="text-[11px] font-semibold text-brand-muted">{t["mv.seo.descLabel"]}</p>
                <button
                  type="button"
                  onClick={() => void handleCopySeo("desc", effectiveSeoDescription)}
                  className="rounded-lg border border-white/15 bg-white/10 px-2.5 py-1 text-[10px] font-semibold text-brand-foreground hover:bg-white/20"
                >
                  {copiedSeoKey === "desc" ? t["mv.seo.copied"] : t["mv.seo.copyBtn"]}
                </button>
              </div>
              <pre className="whitespace-pre-wrap rounded-xl border border-white/10 bg-black/35 p-3 font-sans text-xs leading-relaxed text-brand-muted">
                {effectiveSeoDescription}
              </pre>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <p className="text-[11px] font-semibold text-brand-muted">{t["mv.seo.tagsLabel"]}</p>
                <button
                  type="button"
                  onClick={() => void handleCopySeo("tags", youtubeSeo.tags.join(", "))}
                  className="rounded-lg border border-white/15 bg-white/10 px-2.5 py-1 text-[10px] font-semibold text-brand-foreground hover:bg-white/20"
                >
                  {copiedSeoKey === "tags" ? t["mv.seo.copied"] : t["mv.seo.copyBtn"]}
                </button>
              </div>
              <p className="rounded-xl border border-white/10 bg-black/35 p-2.5 text-[11px] text-brand-muted">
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
            <h2 className="text-sm font-bold text-brand-foreground sm:text-base">{t["mv.protection.title"]}</h2>
            <p className="mt-0.5 text-xs text-brand-muted">{t["mv.protection.subtitle"]}</p>
          </div>
          <span className="rounded-full border border-white/15 bg-white/[0.05] px-3 py-1 text-[11px] font-semibold text-brand-muted">
            {beatCredit.playbackRate.toFixed(3)}x
            {voiceTagFileName ? " · Tag ON" : ""}
          </span>
        </summary>

        <div className="mt-4 grid grid-cols-1 gap-4 border-t border-white/10 pt-4 lg:grid-cols-12">
          <div className="space-y-3 lg:col-span-6">
            <label className="block space-y-1">
              <span className="text-xs font-medium text-brand-muted">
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
              <span className="text-xs font-medium text-brand-muted">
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
                  <option key={opt.id} value={opt.id} className="bg-neutral-900 text-brand-foreground">
                    {locale === "my" ? opt.labelMy : opt.labelEn}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="space-y-3 lg:col-span-6">
            <div className="space-y-1.5">
              <span className="block text-xs font-medium text-brand-muted">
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
                    className="studio-btn-secondary min-h-[44px] !text-xs text-[var(--alice-link)]"
                  >
                    {t["mv.protection.voiceTagClear"]}
                  </button>
                ) : null}
              </div>
            </div>

            <div className="space-y-1.5">
              <span className="block text-xs font-medium text-brand-muted">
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
                        ? "border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 text-brand-foreground"
                        : "border-white/12 bg-white/[0.03] text-brand-muted"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <label className="block space-y-1.5">
              <span className="flex items-center justify-between text-xs font-medium text-brand-muted">
                <span>{t["mv.protection.varispeedLabel"]}</span>
                <span className="font-mono text-[var(--alice-link)]">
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
              <span className="block text-[11px] text-brand-muted">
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
            <h2 className="text-sm font-bold text-brand-foreground sm:text-base">{t["mv.step4"]}</h2>
            <p className="mt-0.5 text-xs text-brand-muted">
              {targetDims.width}×{targetDims.height} · {t["mv.exportSpec"]}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {exporting ? (
              <button
                type="button"
                onClick={handleCancelExport}
                className="studio-btn-secondary min-h-[44px] border-[var(--alice-primary)]/40 text-[var(--alice-link)] hover:bg-[var(--alice-primary)]/15"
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
            <div className="flex items-center justify-between text-xs text-brand-muted">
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
          <div className="flex items-center gap-2 rounded-xl border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-3.5 py-2.5 text-xs text-[var(--alice-link)]">
            <IconAlert className="h-4 w-4 shrink-0" />
            <span>{exportError}</span>
          </div>
        ) : null}

        {exportResult ? (
          <div className="space-y-3 rounded-2xl border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="flex items-center gap-2 text-sm font-bold text-[var(--alice-link)]">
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
