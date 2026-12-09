"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { creditsForJob } from "@alice/core/credit";
import { parseKeepNamesGlossary } from "@alice/core/glossary";
import { type Locale } from "@alice/core/i18n";
import {
  getStudioAccessStatus,
  STUDIO_MODE_METADATA,
  STUDIO_WORKFLOW_MODES,
  type NarrativePov,
  type StudioAccountMode,
} from "@alice/core/studio";
import {
  autoAssignDubbingCuesToCast,
  castVoiceModelForLanguage,
  DEFAULT_CAST_VOICE_SLOTS,
  DEFAULT_LOOK,
  applyStudioLookPreset,
  defaultBlurSourceSubsForMode,
  lookSchema,
  type CastVoiceSlot,
  GENRE_BGM_PRESETS,
  normalizeBgmPreset,
  SUBTITLE_LANGUAGES,
  TARGET_LENGTHS,
  VOICE_GENRES,
  type Look,
} from "@alice/core/look";
import { estimateManualSelfCost, formatRetentionCountdown } from "@alice/core/manual";
import {
  analyzeDurationMismatch,
  applyCharacterReplacements,
  estimateSpeechDurationSeconds,
  sanitizeMovieTitle,
  type DubbingCue,
  type DubbingSpeaker,
  type MovieContext,
} from "@alice/core/pipeline";
import { resolveVoiceProsody, SPEECH_SPEED_PRESETS, type RenderJobMode } from "@alice/core/render";
import { type LinkDownloadLogEntry } from "@alice/core/upload";
import {
  captureVideoThumbnailDataUrl,
  extractAudioOnlyWav,
  probeVideoDurationSeconds,
} from "@/lib/audio-extract";
import {
  hasAnyLocalByokKey,
  hasPrimaryAiByokKey,
  readLocalByokKeys,
} from "@/lib/byok-local";
import { apiFetch, ensureCsrfToken } from "@/lib/client-api";
import { dictionary, translate } from "@/lib/i18n";
import { availableArtifactLabels, rendererLabel } from "@/lib/job-artifacts";
import {
  bindLocalVideoToJob,
  getLocalVideoFileForJob,
  getLocalVideoFileForSource,
  hasLocalVideoFileForJob,
  removeLocalVideo,
  removeLocalVideoForJob,
  saveLocalVideo,
  saveLocalVideoForSource,
  sourceVideoKey,
} from "@/lib/local-video-store";
import {
  buildLocalYtDlpCommand,
  computePipelineEta,
  formatClockMmSs,
  resolveStep1DownloadDisplay,
  type PipelineLogLine,
} from "@/lib/pipeline-progress";
import { runRenderLadder } from "@/lib/render/ladder";
import { CSRF_HEADER } from "@/lib/session";
import {
  clampCuePreviewText,
  requestVoicePreviewBlob,
  VOICE_CUE_MAX_CHARS,
} from "@/lib/voice-preview";
import {
  clearStaleSourceDraft,
  DEFAULT_STUDIO_UI_STATE,
  isMissingSourceNotFound,
  migrateLegacyStudioStep,
  normalizeAiEngineChoice,
  normalizeRenderOverrideMode,
  sanitizeBurmeseLexiconRules,
  STUDIO_DRAFT_STORAGE_KEY,
  type AiEngineChoice,
  type BurmeseLexiconRule,
  type RenderOverrideMode,
  type StudioStep,
} from "@/lib/studio-draft";
import {
  UploadClientError,
  uploadSourcePrepared,
  type PreparedUploadSource,
  type UploadProgress,
} from "@/lib/upload";
import { ByokLocalDrawer } from "./ByokLocalDrawer";
import {
  IconAlert,
  IconCheck,
  IconDownload,
  IconExternalLink,
  IconFilm,
  IconKey,
  IconLayers,
  IconMic,
  IconPlay,
  IconSliders,
  IconSparkles,
  IconTrash,
  IconUpload,
} from "./Icons";
import { LookEditor } from "./LookEditor";
import { PartReviewCard } from "./PartReviewCard";
import { AliceMascotGuideCard } from "./AliceMascotGuideCard";
import { QuickModesDrawer } from "./QuickModesDrawer";
import { CastVoiceManager } from "./CastVoiceManager";
import { SmartDubbingEditor } from "./SmartDubbingEditor";
import { PipelineProgressPanel } from "./PipelineProgressPanel";
import { RenderEnginePicker } from "./RenderEnginePicker";
import {
  generateBrowserPreviewClip,
  revokePreviewClipUrl,
} from "@/lib/preview-clip";
import {
  batchFileMap,
  createBatchFileItems,
  createBatchUrlItems,
  loadBatchQueue,
  runBatchQueueSequential,
  saveBatchQueue,
  type BatchQueueItem,
} from "@/lib/batch-queue";
import {
  loadComputeTarget,
  loadLocalWorkerUrl,
  probeLocalWorker,
  saveComputeTarget,
  saveLocalWorkerUrl,
  type ComputeTarget,
  type LocalWorkerProbeResult,
} from "@/lib/local-worker-client";
import { BatchQueuePanel } from "./BatchQueuePanel";
import { StudioPreviewStage } from "./StudioPreviewStage";

type FontOption = { id: string; label: string; family: string };
type VoiceOption = {
  id: string;
  name: string;
  lang: string;
  gender: string;
  tier?: string;
  edgeVoice?: string;
};
type VoiceProfileOption = {
  id: string;
  name: string;
  gender: string;
  provider: string;
  externalVoiceId: string;
  sampleAudioUrl?: string | null;
};

type SplitPartItem = { index: number; seconds: number; bytes: number };

type JobItem = {
  id: string;
  mode: string;
  status: string;
  stage: string | null;
  progress: number;
  progressPct?: number;
  elapsedSeconds?: number;
  etaSeconds?: number | null;
  errorCode: string | null;
  errorMessage: string | null;
  sourceKind: string;
  sourceName: string | null;
  sourceUrl: string | null;
  sourceSeconds: number | null;
  outputSeconds?: number | null;
  clipCount?: number;
  splitParts?: SplitPartItem[];
  creditsHeld?: number;
  creditsCharged?: number;
  sourceReceived: number;
  sourceSize: number | null;
  renderPath: string | null;
  engine?: string | null;
  lang: string;
  voiceId: string | null;
  look: unknown;
  hasSrt: boolean;
  hasVideo: boolean;
  hasAudio: boolean;
  hasThumb: boolean;
  hasPostKit: boolean;
  isStalled?: boolean;
  expiresAt: string | null;
  createdAt: string;
};

type JobEventItem = {
  id: string;
  stage: string | null;
  status: string | null;
  level: string;
  message: string | null;
  at: string;
};

type WalletSnapshot = {
  credits: number;
  planId: string;
  manualOnly: boolean;
  maxLenMin: number;
  unlimited?: boolean;
};

type PreparedSource = {
  sourceId: string;
  kind?: "LINK" | "UPLOAD";
  sourceKind?: "VIDEO" | "AUDIO";
  status: "UPLOADING" | "DOWNLOADING" | "READY" | "FAILED" | "CANCELLED";
  platform: string;
  title: string | null;
  url: string;
  resolvedUrl?: string;
  durationSeconds: number | null;
  bytes: number | null;
  totalBytes?: number | null;
  receivedBytes?: number | null;
  format: string | null;
  errorCode: string | null;
  errorReason?: string | null;
  errorMessage: string | null;
  downloadPercent?: number | null;
  downloadSpeed?: string | null;
  downloadEta?: string | null;
  elapsedSeconds?: number;
  logs?: LinkDownloadLogEntry[];
};

type SourcePrepState = {
  sourceId: string;
  mode: "MANUAL" | "SUBTITLE" | "AI" | "PRO" | "DUBBING";
  lang: "my" | "en";
  status: "IDLE" | "RUNNING" | "READY" | "FAILED";
  stage: string;
  completedStages: string[];
  durationSeconds: number | null;
  estimatedNarrationSeconds?: number | null;
  clipCount?: number;
  dubbingCues?: DubbingCue[];
  sourceLanguage: string | null;
  movieTitle?: string | null;
  movieContext?: MovieContext | null;
  lineCount: number;
  sampleCaption: string | null;
  hasSrt: boolean;
  progressPct?: number;
  elapsedSeconds?: number;
  etaSeconds?: number | null;
  startedAt?: string;
  providerNote?: string | null;
  errorCode: string | null;
  errorMessage: string | null;
};

const ACTIVE_POLL_STATUSES = new Set(["QUEUED", "RUNNING", "AWAITING_BROWSER_RENDER"]);
const MODES = STUDIO_WORKFLOW_MODES;

export function StudioWizard({
  locale,
  initialStep = 1,
  initialSourceTab = "file",
  initialGlossaryOpen = false,
}: {
  locale: Locale;
  initialStep?: StudioStep;
  initialSourceTab?: "file" | "link";
  initialGlossaryOpen?: boolean;
}) {
  const t = dictionary(locale);
  const [step, setStep] = useState<StudioStep>(initialStep);
  const [quickModesOpen, setQuickModesOpen] = useState(false);
  const [isLocalHost, setIsLocalHost] = useState(false);
  useEffect(() => {
    setIsLocalHost(["localhost", "127.0.0.1"].includes(window.location.hostname));
  }, []);
  const [advancedSourceOpen, setAdvancedSourceOpen] = useState(
    DEFAULT_STUDIO_UI_STATE.advancedSourceOpen,
  );
  const [customizeVoiceLookOpen, setCustomizeVoiceLookOpen] = useState(
    DEFAULT_STUDIO_UI_STATE.customizeVoiceLookOpen,
  );
  const [step2GlossaryOpen, setStep2GlossaryOpen] = useState(initialGlossaryOpen);
  const [advancedExportOpen, setAdvancedExportOpen] = useState(
    DEFAULT_STUDIO_UI_STATE.advancedExportOpen,
  );
  const [reviewLexiconOpen, setReviewLexiconOpen] = useState(
    DEFAULT_STUDIO_UI_STATE.reviewLexiconOpen,
  );
  const [renderOverride, setRenderOverride] = useState<RenderOverrideMode>("auto");
  const [burmeseLexicon, setBurmeseLexicon] = useState<BurmeseLexiconRule[]>([]);
  const [lexiconFrom, setLexiconFrom] = useState("");
  const [lexiconTo, setLexiconTo] = useState("");
  const [keepNamesText, setKeepNamesText] = useState("");
  const parsedKeepNames = useMemo(() => parseKeepNamesGlossary(keepNamesText), [keepNamesText]);
  const [sourceTab, setSourceTab] = useState<"file" | "link">(initialSourceTab);
  const [sourceEntryMode, setSourceEntryMode] = useState<"single" | "batch">("single");
  const [computeTarget, setComputeTarget] = useState<ComputeTarget>("cloud");
  const [localWorkerUrl, setLocalWorkerUrl] = useState("http://localhost:3000");
  const [workerProbe, setWorkerProbe] = useState<LocalWorkerProbeResult | null>(null);
  const [workerProbing, setWorkerProbing] = useState(false);
  const [showLocalWorkerCard, setShowLocalWorkerCard] = useState(false);
  const [batchItems, setBatchItems] = useState<BatchQueueItem[]>([]);
  const [batchRunning, setBatchRunning] = useState(false);
  const [batchPaused, setBatchPaused] = useState(false);
  const batchPausedRef = useRef(false);
  const batchCancelledRef = useRef(false);
  const batchItemsRef = useRef<BatchQueueItem[]>([]);
  batchItemsRef.current = batchItems;
  const [file, setFile] = useState<File | null>(null);
  const [filePreviewUrl, setFilePreviewUrl] = useState<string | null>(null);
  const [previewClipUrl, setPreviewClipUrl] = useState<string | null>(null);
  const [previewClipBusy, setPreviewClipBusy] = useState(false);
  const [previewClipProgress, setPreviewClipProgress] = useState(0);
  const [previewStartSec, setPreviewStartSec] = useState(0);
  const [previewThumbUrl, setPreviewThumbUrl] = useState<string | null>(null);
  const [probedDuration, setProbedDuration] = useState<number>(60);
  const [cleanupBusy, setCleanupBusy] = useState(false);
  const [linkUrl, setLinkUrl] = useState("");
  const [linkInspecting, setLinkInspecting] = useState(false);
  const [linkSubmitting, setLinkSubmitting] = useState(false);
  const [cancellingLink, setCancellingLink] = useState(false);
  const [linkInspect, setLinkInspect] = useState<{
    url: string;
    platform: string;
    title: string | null;
  } | null>(null);
  const [linkLogs, setLinkLogs] = useState<LinkDownloadLogEntry[]>([]);
  const [linkLogsOpen, setLinkLogsOpen] = useState(true);
  const [linkLogsCopied, setLinkLogsCopied] = useState(false);
  const [extLinkCopied, setExtLinkCopied] = useState(false);
  const extLinkTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [ytDlpCopied, setYtDlpCopied] = useState(false);
  const ytDlpTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [bridgeUrl, setBridgeUrl] = useState("http://localhost:3000");
  const [bridgeSending, setBridgeSending] = useState(false);
  const [bridgeResult, setBridgeResult] = useState<{
    studioUrl: string;
    sourceId: string;
  } | null>(null);
  const [bridgeError, setBridgeError] = useState<string | null>(null);
  const [clientProgressLogs, setClientProgressLogs] = useState<PipelineLogLine[]>([]);
  const [activeElapsedSec, setActiveElapsedSec] = useState(0);
  const activeStartMsRef = useRef<number | null>(null);
  const [pipelinePanelError, setPipelinePanelError] = useState<{
    status?: number;
    code?: string;
    message: string;
  } | null>(null);
  const [step1DownloadElapsedSec, setStep1DownloadElapsedSec] = useState(0);
  const step1StartMsRef = useRef<number | null>(null);
  const [step2PrepElapsedSec, setStep2PrepElapsedSec] = useState(0);
  const step2StartMsRef = useRef<number | null>(null);
  const [byokDrawerOpen, setByokDrawerOpen] = useState(false);
  const linkLogsViewportRef = useRef<HTMLDivElement | null>(null);
  const [cookiePanelOpen, setCookiePanelOpen] = useState(false);
  const [cookieText, setCookieText] = useState("");
  const [cookieSaved, setCookieSaved] = useState(false);
  const [saveCookiesPermanently, setSaveCookiesPermanently] = useState(true);
  const [savedCookiePlatforms, setSavedCookiePlatforms] = useState<{
    youtube: boolean;
    tiktok: boolean;
    bilibili: boolean;
    rednote: boolean;
  }>({ youtube: false, tiktok: false, bilibili: false, rednote: false });
  const [envCookiePlatforms, setEnvCookiePlatforms] = useState<{
    youtube: boolean;
    tiktok: boolean;
    bilibili: boolean;
    rednote: boolean;
  }>({ youtube: false, tiktok: false, bilibili: false, rednote: false });
  const [cookieBusy, setCookieBusy] = useState(false);
  const [preparedSource, setPreparedSource] = useState<PreparedSource | null>(null);
  const [sourcePrep, setSourcePrep] = useState<SourcePrepState | null>(null);
  const lastPrepKeyRef = useRef<string | null>(null);
  const [busyJobIds, setBusyJobIds] = useState<Record<string, boolean>>({});
  const [mode, setMode] = useState<"MANUAL" | "SUBTITLE" | "AI" | "PRO" | "DUBBING">("SUBTITLE");
  const [accountMode, setAccountMode] = useState<StudioAccountMode>("byok");
  const [hasPrimaryByokKey, setHasPrimaryByokKey] = useState(false);
  const [accountModeHydrated, setAccountModeHydrated] = useState(false);
  useEffect(() => {
    const savedMode = window.localStorage.getItem("alice_studio_access_mode_v1");
    if (savedMode === "byok" || savedMode === "credits") setAccountMode(savedMode);
    setAccountModeHydrated(true);
    setHasPrimaryByokKey(hasPrimaryAiByokKey(readLocalByokKeys()));
    const refreshKeys = () => setHasPrimaryByokKey(hasPrimaryAiByokKey(readLocalByokKeys()));
    window.addEventListener("storage", refreshKeys);
    return () => window.removeEventListener("storage", refreshKeys);
  }, []);
  useEffect(() => {
    if (accountModeHydrated) window.localStorage.setItem("alice_studio_access_mode_v1", accountMode);
  }, [accountMode, accountModeHydrated]);
  const [lang, setLang] = useState<"my" | "en">("my");
  const [aiProvider, setAiProvider] = useState<AiEngineChoice>("auto");
  const [narrativePov, setNarrativePov] = useState<NarrativePov>("third_person");
  const [preferAudio, setPreferAudio] = useState(true);
  const [voiceId, setVoiceId] = useState("my-nilar");
  const [ttsProvider, setTtsProvider] = useState<"auto" | "elevenlabs">("auto");
  const [existingElevenLabsVoiceId, setExistingElevenLabsVoiceId] = useState("");
  const [look, setLook] = useState<Look>(DEFAULT_LOOK);
  useEffect(() => setNarrativePov(look.narrativePov ?? "third_person"), [look.narrativePov]);
  const [dubbingCues, setDubbingCues] = useState<DubbingCue[]>([]);
  const dubbingCuesSourceRef = useRef<string | null>(null);
  const [movieTitle, setMovieTitle] = useState("");
  const [movieContext, setMovieContext] = useState<MovieContext | null>(null);
  const [movieLookupLoading, setMovieLookupLoading] = useState(false);
  const [draftRestored, setDraftRestored] = useState(false);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [fonts, setFonts] = useState<FontOption[]>([]);
  const [voices, setVoices] = useState<VoiceOption[]>([]);
  const [voiceProfiles, setVoiceProfiles] = useState<VoiceProfileOption[]>([]);
  const [wallet, setWallet] = useState<WalletSnapshot | null>(null);
  const studioAccess = getStudioAccessStatus({
    mode: accountMode,
    hasPrimaryByokKey,
    credits: wallet?.credits ?? null,
    minimumVideoCost: 1,
    unlimited: wallet?.unlimited,
  });
  const [isInAppBrowser, setIsInAppBrowser] = useState(false);

  const [extracting, setExtracting] = useState(false);
  const [activePath, setActivePath] = useState<"AUDIO" | "VIDEO" | null>(null);
  const [uploading, setUploading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [progress, setProgress] = useState<UploadProgress | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [infoText, setInfoText] = useState<string | null>(null);

  const [previewAudioUrl, setPreviewAudioUrl] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewPlaying, setPreviewPlaying] = useState(false);
  const voicePreviewAudioRef = useRef<HTMLAudioElement | null>(null);
  const [step3BgmPlaying, setStep3BgmPlaying] = useState(false);
  const step3BgmAudioRef = useRef<HTMLAudioElement | null>(null);

  const [jobs, setJobs] = useState<JobItem[]>([]);
  const [selectedJobEventsId, setSelectedJobEventsId] = useState<string | null>(null);
  const [eventsByJob, setEventsByJob] = useState<Record<string, JobEventItem[]>>({});
  const [renderStatusByJob, setRenderStatusByJob] = useState<
    Record<string, { label: string; pct: number }>
  >({});

  const [rerenderJob, setRerenderJob] = useState<JobItem | null>(null);
  const [rerenderLook, setRerenderLook] = useState<Look>(DEFAULT_LOOK);
  const [rerenderBusy, setRerenderBusy] = useState(false);

  const [postKitJobId, setPostKitJobId] = useState<string | null>(null);
  const [postKitData, setPostKitData] = useState<{
    titles?: string[];
    captions?: string[];
    hashtags?: string[];
    description?: string;
    title?: string;
    hook?: string;
  } | null>(null);
  const [postKitLoading, setPostKitLoading] = useState(false);

  const [reviewJob, setReviewJob] = useState<JobItem | null>(null);
  const [reviewTitle, setReviewTitle] = useState("");
  const [reviewHook, setReviewHook] = useState("");
  const [reviewVoiceId, setReviewVoiceId] = useState("");
  const [reviewVoices, setReviewVoices] = useState<VoiceOption[]>([]);
  const [reviewBeats, setReviewBeats] = useState<
    Array<{ index: number; start: number; end: number; narration: string }>
  >([]);
  const [reviewSegments, setReviewSegments] = useState<
    Array<{ index: number; start: number; end: number; text: string }>
  >([]);
  const [reviewDubbingCues, setReviewDubbingCues] = useState<DubbingCue[]>([]);
  const [reviewCastVoices, setReviewCastVoices] = useState<CastVoiceSlot[]>(DEFAULT_CAST_VOICE_SLOTS);
  const [reviewCastEnabled, setReviewCastEnabled] = useState(false);
  const [reviewMultiCharacter, setReviewMultiCharacter] = useState(false);
  const [charFrom, setCharFrom] = useState("");
  const [charTo, setCharTo] = useState("");
  const [reviewSpeechRate, setReviewSpeechRate] = useState<number>(1);
  const [reviewDurationFitMode, setReviewDurationFitMode] =
    useState<Look["durationFitMode"]>("auto");
  const [reviewMovieContext, setReviewMovieContext] = useState<MovieContext | null>(null);
  const [condenseBusy, setCondenseBusy] = useState(false);
  const [reviewLoading, setReviewLoading] = useState(false);
  const [reviewBusy, setReviewBusy] = useState(false);
  const [cuePreviewId, setCuePreviewId] = useState<string | null>(null);
  const [cuePreviewLoadingId, setCuePreviewLoadingId] = useState<string | null>(null);
  const [reviewAudioDurations, setReviewAudioDurations] = useState<Record<string, number>>({});
  const [reviewPartSpeechRates, setReviewPartSpeechRates] = useState<Record<string, number>>({});
  const cuePreviewAudioRef = useRef<HTMLAudioElement | null>(null);
  const cuePreviewAudioUrlRef = useRef<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const renderingJobsRef = useRef<Set<string>>(new Set());
  const autoOpenedReviewRef = useRef<Set<string>>(new Set());
  const draftHydratedRef = useRef(false);
  const didRestoreDraftRef = useRef(false);
  const userEditedBlurSubsRef = useRef(false);
  const skipNextDraftSaveRef = useRef(false);
  const activeJobIdRef = useRef<string | null>(null);
  const activeJobPollInFlightRef = useRef(false);
  const loggedWorkerEventIdsRef = useRef<Set<string>>(new Set());
  activeJobIdRef.current = activeJobId;

  const appendClientProgressLog = useCallback(
    (stageName: string, message: string, level: PipelineLogLine["level"] = "info") => {
      const nowIso = new Date().toISOString();
      setClientProgressLogs((prev) => {
        const last = prev[prev.length - 1];
        if (last && last.stage === stageName && last.message === message) {
          return prev;
        }
        return [
          ...prev,
          {
            id: `client-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            at: nowIso,
            stage: stageName,
            level,
            message,
          },
        ];
      });
    },
    [],
  );

  const loadJobs = useCallback(async () => {
    const res = await apiFetch<{ items: JobItem[] }>("/api/jobs?limit=20");
    if (res.ok) {
      setJobs(res.data.items);
      setPipelinePanelError((prev) =>
        prev?.code === "POLL_ERROR" ? null : prev,
      );
      return;
    }
    if (activeJobIdRef.current) {
      const diag = `HTTP ${res.status} (${res.error.code}): ${res.error.error}`;
      setPipelinePanelError({
        status: res.status,
        code: "POLL_ERROR",
        message: diag,
      });
    }
  }, []);

  const loadJobDetail = useCallback(async (jobId: string) => {
    const res = await apiFetch<{ job: JobItem }>(
      `/api/jobs/${encodeURIComponent(jobId)}`,
    );
    if (res.ok && res.data.job) {
      setPipelinePanelError((prev) =>
        prev?.code === "POLL_ERROR" ? null : prev,
      );
      setJobs((prev) => {
        const exists = prev.some((item) => item.id === res.data.job.id);
        return exists
          ? prev.map((item) => (item.id === res.data.job.id ? res.data.job : item))
          : [res.data.job, ...prev];
      });
    } else if (!res.ok) {
      const diag = `HTTP ${res.status} (${res.error.code}): ${res.error.error}`;
      setPipelinePanelError({
        status: res.status,
        code: "POLL_ERROR",
        message: diag,
      });
      appendClientProgressLog("poll", `Polling failure — ${diag}`, "error");
    }
  }, [appendClientProgressLog]);

  const loadEvents = useCallback(async (jobId: string) => {
    const res = await apiFetch<{ events: JobEventItem[] }>(
      `/api/jobs/${encodeURIComponent(jobId)}/events`,
    );
    if (res.ok) {
      setEventsByJob((prev) => ({ ...prev, [jobId]: res.data.events }));
      for (const event of res.data.events) {
        if (event.message && !loggedWorkerEventIdsRef.current.has(event.id)) {
          loggedWorkerEventIdsRef.current.add(event.id);
          appendClientProgressLog(
            event.stage ?? "worker",
            `Worker ${event.status ?? event.level}: ${event.message}`,
            event.level === "error" ? "error" : event.level === "warn" ? "warn" : "info",
          );
        }
      }
    } else {
      const diag = `HTTP ${res.status} (${res.error.code}): ${res.error.error}`;
      appendClientProgressLog("events", `Log polling error — ${diag}`, "warn");
    }
  }, [appendClientProgressLog]);

  const recoverFromStaleDraftSource = useCallback(
    (deadSourceId?: string | null) => {
      abortRef.current?.abort();
      skipNextDraftSaveRef.current = true;
      setFile(null);
      setFilePreviewUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return null;
      });
      setPreviewThumbUrl(null);
      setUploading(false);
      setExtracting(false);
      setProgress(null);
      setActivePath(null);
      setPreparedSource(null);
      setSourcePrep(null);
      lastPrepKeyRef.current = null;
      setLinkInspect(null);
      setDraftRestored(false);
      setSubmitting(false);
      setStep(1);
      setErrorText(null);
      setInfoText(t["studio.draftSourceExpiredNotice"]);
      if (typeof window !== "undefined") {
        clearStaleSourceDraft(window.localStorage, deadSourceId);
      }
    },
    [t],
  );

  const openReviewModal = useCallback(async (job: JobItem) => {
    setReviewLoading(true);
    setReviewAudioDurations({});
    setReviewPartSpeechRates({});
    setReviewJob(job);
    setCharFrom("");
    setCharTo("");

    const [detailRes, voicesRes] = await Promise.all([
      apiFetch<{
        job: JobItem;
        segments: Array<{ start: number; end: number; text: string; translated?: string }>;
        recap: {
          title?: string;
          hook?: string;
          keep?: Array<{ start: number; end: number; narration?: string }>;
        } | null;
        dubbingCues?: DubbingCue[];
        movieContext?: MovieContext | null;
        partSpeechRates?: Record<string, number>;
      }>(`/api/jobs/${encodeURIComponent(job.id)}`),
      apiFetch<{ voices: VoiceOption[]; voiceProfiles?: VoiceProfileOption[] }>(
        `/api/voices?lang=${encodeURIComponent(job.lang)}`,
      ),
    ]);

    setReviewLoading(false);
    if (voicesRes.ok) {
      setReviewVoices(voicesRes.data.voices);
      if (Array.isArray(voicesRes.data.voiceProfiles)) {
        setVoiceProfiles(voicesRes.data.voiceProfiles);
      }
    }
    if (!detailRes.ok) return;

    const {
      job: fresh,
      segments: segs,
      recap,
      dubbingCues: jobDubbingCues,
      movieContext: jobCtx,
    } = detailRes.data;
    setReviewJob(fresh);
    setReviewPartSpeechRates(detailRes.data.partSpeechRates ?? {});
    setReviewMovieContext(jobCtx ?? null);
    const jobLookObj =
      fresh.look && typeof fresh.look === "object" ? (fresh.look as Partial<Look>) : undefined;
    const parsedReviewLook = lookSchema.parse(jobLookObj ?? DEFAULT_LOOK);
    const hasCastConfig = Boolean(jobLookObj && Object.prototype.hasOwnProperty.call(jobLookObj, "castVoices"));
    setReviewMultiCharacter(parsedReviewLook.narrativePov === "multi_character");
    setReviewCastEnabled(hasCastConfig);
    setReviewSpeechRate(
      typeof jobLookObj?.speechRate === "number" ? jobLookObj.speechRate : 1,
    );
    setReviewDurationFitMode(jobLookObj?.durationFitMode ?? "auto");
    setReviewTitle(recap?.title ?? fresh.sourceName ?? "Video Recap");
    setReviewHook(recap?.hook ?? "");
    const fallbackVoiceId = voicesRes.ok ? voicesRes.data.voices[0]?.id : undefined;
    setReviewVoiceId(fresh.voiceId ?? fallbackVoiceId ?? "my-nilar");

    const beats = (recap?.keep ?? [])
      .map((k, idx) => ({
        index: idx,
        start: k.start,
        end: k.end,
        narration: k.narration ?? "",
      }))
      .filter((b) => Boolean(b.narration.trim()));
    setReviewBeats(beats);
    const rawReviewCues = Array.isArray(jobDubbingCues) ? jobDubbingCues : [];
    const reviewCastAssignment = hasCastConfig
      ? autoAssignDubbingCuesToCast(rawReviewCues, parsedReviewLook.castVoices)
      : { cues: rawReviewCues, slots: parsedReviewLook.castVoices };
    setReviewCastVoices(reviewCastAssignment.slots);
    setReviewDubbingCues(reviewCastAssignment.cues);

    setReviewSegments(
      segs.map((s, idx) => ({
        index: idx,
        start: s.start,
        end: s.end,
        text: (s.translated ?? s.text ?? "").trim(),
      })),
    );
  }, []);

  useEffect(() => {
    if (didRestoreDraftRef.current) return;
    didRestoreDraftRef.current = true;

    if (typeof navigator !== "undefined") {
      const ua = navigator.userAgent || "";
      if (/FBAN|FBAV|Instagram|BytedanceWebview|TikTok|Line\//i.test(ua)) {
        setIsInAppBrowser(true);
      }
    }

    void loadJobs();
    try {
      const searchParams =
        typeof window !== "undefined" ? new URLSearchParams(window.location.search) : null;
      const urlJob = searchParams?.get("job") ?? null;
      const urlSource = searchParams?.get("source") ?? null;
      const urlPreset = searchParams?.get("preset") ?? null;
      const saved = window.localStorage.getItem(STUDIO_DRAFT_STORAGE_KEY);
      let draftSourceId: string | null = urlSource;
      if (saved) {
        const parsed = JSON.parse(saved) as {
          step?: number;
          sourceTab?: "file" | "link";
          linkUrl?: string;
          preparedSourceId?: string | null;
          mode?: "MANUAL" | "SUBTITLE" | "AI" | "PRO" | "DUBBING";
          lang?: "my" | "en";
          aiProvider?: AiEngineChoice;
          preferAudio?: boolean;
          voiceId?: string;
          ttsProvider?: "auto" | "elevenlabs";
          existingElevenLabsVoiceId?: string;
          look?: Look;
          renderOverride?: RenderOverrideMode | "browser";
          burmeseLexicon?: BurmeseLexiconRule[];
          keepNamesText?: string;
          movieTitle?: string;
          movieContext?: MovieContext | null;
          activeJobId?: string | null;
        };
        if (typeof parsed.step === "number" && !urlSource) {
          setStep(migrateLegacyStudioStep(parsed.step));
        }
        if ((parsed.sourceTab === "file" || parsed.sourceTab === "link") && !urlSource) {
          setSourceTab(parsed.sourceTab);
        }
        if (typeof parsed.linkUrl === "string") setLinkUrl(parsed.linkUrl);
        if (!urlSource) {
          draftSourceId = parsed.preparedSourceId ?? null;
        }
        if (parsed.mode) setMode(parsed.mode);
        if (parsed.lang === "my" || parsed.lang === "en") setLang(parsed.lang);
        if (parsed.aiProvider) setAiProvider(normalizeAiEngineChoice(parsed.aiProvider));
        if (typeof parsed.preferAudio === "boolean") setPreferAudio(parsed.preferAudio);
        if (parsed.voiceId) setVoiceId(parsed.voiceId);
        if (parsed.ttsProvider === "auto" || parsed.ttsProvider === "elevenlabs") setTtsProvider(parsed.ttsProvider);
        if (typeof parsed.existingElevenLabsVoiceId === "string") setExistingElevenLabsVoiceId(parsed.existingElevenLabsVoiceId);
        if (parsed.renderOverride) {
          setRenderOverride(normalizeRenderOverrideMode(parsed.renderOverride));
        }
        if (Array.isArray(parsed.burmeseLexicon)) {
          setBurmeseLexicon(sanitizeBurmeseLexiconRules(parsed.burmeseLexicon));
        }
        if (typeof parsed.keepNamesText === "string") {
          setKeepNamesText(parsed.keepNamesText);
        }
        if (typeof parsed.movieTitle === "string") setMovieTitle(parsed.movieTitle);
        if (parsed.movieContext) setMovieContext(parsed.movieContext);
        if (parsed.look) {
          const restoredLook = {
            ...DEFAULT_LOOK,
            ...parsed.look,
            fbPoster: { ...DEFAULT_LOOK.fbPoster, ...(parsed.look.fbPoster ?? {}) },
            dubbingVoices: {
              ...DEFAULT_LOOK.dubbingVoices,
              ...(parsed.look.dubbingVoices ?? {}),
            },
          };
          setLook(applyStudioLookPreset(restoredLook, urlPreset));
        }
        if (parsed.activeJobId && !urlJob) {
          setActiveJobId(parsed.activeJobId);
          setSelectedJobEventsId(parsed.activeJobId);
        }
        setDraftRestored(true);
      }
      if (!urlJob) {
        void apiFetch<{ sources: PreparedSource[] }>("/api/sources/upload").then((srcRes) => {
          if (!srcRes.ok) {
            if (draftSourceId && isMissingSourceNotFound(srcRes)) {
              recoverFromStaleDraftSource(draftSourceId);
            }
            return;
          }
          if (draftSourceId && !srcRes.data.sources.some((s) => s.sourceId === draftSourceId)) {
            recoverFromStaleDraftSource(draftSourceId);
            return;
          }
          if (srcRes.data.sources.length === 0) return;
          const picked =
            (draftSourceId
              ? srcRes.data.sources.find((s) => s.sourceId === draftSourceId)
              : undefined) ??
            srcRes.data.sources.find(
              (s) => s.status === "READY" || s.status === "DOWNLOADING" || s.status === "UPLOADING",
            );
          if (!picked) return;
          setPreparedSource(picked);
          if (Array.isArray(picked.logs) && picked.logs.length > 0) {
            setLinkLogs(picked.logs);
          }
          setSourceTab(picked.kind === "UPLOAD" ? "file" : "link");
          if (picked.durationSeconds) setProbedDuration(picked.durationSeconds);
          setDraftRestored(true);
          if (picked.kind === "UPLOAD") {
            void getLocalVideoFileForSource(picked.sourceId).then((restoredFile) => {
              if (!restoredFile) return;
              setFile((prev) => prev ?? restoredFile);
              setFilePreviewUrl((prev) => prev ?? URL.createObjectURL(restoredFile));
            });
          }
          if (picked.status === "READY") {
            void apiFetch<{ prep: SourcePrepState | null }>(
              `/api/sources/${encodeURIComponent(picked.sourceId)}/prepare`,
            ).then((prepRes) => {
              if (!prepRes.ok) {
                if (isMissingSourceNotFound(prepRes)) {
                  recoverFromStaleDraftSource(picked.sourceId);
                }
                return;
              }
              if (prepRes.data.prep) {
                setSourcePrep(prepRes.data.prep);
                if (Array.isArray(prepRes.data.prep.dubbingCues) && prepRes.data.prep.dubbingCues.length > 0) {
                  setDubbingCues(prepRes.data.prep.dubbingCues);
                  dubbingCuesSourceRef.current = `${picked.sourceId}:${prepRes.data.prep.lang}`;
                }
                lastPrepKeyRef.current = `${picked.sourceId}:${prepRes.data.prep.mode}:${prepRes.data.prep.lang}`;
              }
            });
          }
        });
      }
      if (urlJob) {
        setActiveJobId(urlJob);
        setSelectedJobEventsId(urlJob);
        setStep(3);
        void loadEvents(urlJob);
        void apiFetch<{ job: JobItem }>(`/api/jobs/${encodeURIComponent(urlJob)}`).then(
          (jRes) => {
            if (jRes.ok && jRes.data.job) {
              handleOpenJob(jRes.data.job);
            }
          },
        );
      }
    } catch {
      // ignore invalid draft storage
    } finally {
      draftHydratedRef.current = true;
    }

    void (async () => {
      const [fRes, pRes, meRes, cookieRes] = await Promise.all([
        apiFetch<{ fonts: FontOption[] }>("/api/fonts"),
        apiFetch<{ prefs: { look?: Look; voice?: string; aiProvider?: AiEngineChoice; preferAudio?: boolean } }>("/api/me/preferences"),
        apiFetch<{ wallet: WalletSnapshot | null }>("/api/auth/me"),
        apiFetch<{
          hasCookies: boolean;
          savedPlatforms?: {
            youtube: boolean;
            tiktok: boolean;
            bilibili: boolean;
            rednote: boolean;
          };
          envConfigured?: {
            youtube: boolean;
            tiktok: boolean;
            bilibili: boolean;
            rednote: boolean;
          };
        }>("/api/sources/cookies"),
      ]);
      if (fRes.ok) setFonts(fRes.data.fonts);
      if (pRes.ok) {
        if (pRes.data.prefs?.look && !window.localStorage.getItem(STUDIO_DRAFT_STORAGE_KEY)) {
          setLook({
            ...DEFAULT_LOOK,
            ...pRes.data.prefs.look,
            fbPoster: { ...DEFAULT_LOOK.fbPoster, ...(pRes.data.prefs.look.fbPoster ?? {}) },
            dubbingVoices: {
              ...DEFAULT_LOOK.dubbingVoices,
              ...(pRes.data.prefs.look.dubbingVoices ?? {}),
            },
          });
        }
        if (pRes.data.prefs?.voice && !window.localStorage.getItem(STUDIO_DRAFT_STORAGE_KEY)) {
          setVoiceId(pRes.data.prefs.voice);
        }
        if (!window.localStorage.getItem(STUDIO_DRAFT_STORAGE_KEY)) {
          setAiProvider(normalizeAiEngineChoice(pRes.data.prefs?.aiProvider));
          if (typeof pRes.data.prefs?.preferAudio === "boolean") {
            setPreferAudio(pRes.data.prefs.preferAudio);
          }
        }
      }
      if (meRes.ok && meRes.data.wallet) {
        setWallet(meRes.data.wallet);
      }
      if (cookieRes.ok) {
        setCookieSaved(Boolean(cookieRes.data.hasCookies));
        if (cookieRes.data.savedPlatforms) {
          setSavedCookiePlatforms(cookieRes.data.savedPlatforms);
        }
        if (cookieRes.data.envConfigured) {
          setEnvCookiePlatforms(cookieRes.data.envConfigured);
        }
      }
    })();
  }, [loadEvents, loadJobs, recoverFromStaleDraftSource]);

  useEffect(() => {
    if (!draftHydratedRef.current) return;
    if (skipNextDraftSaveRef.current) {
      skipNextDraftSaveRef.current = false;
      return;
    }
    try {
      window.localStorage.setItem(
        STUDIO_DRAFT_STORAGE_KEY,
        JSON.stringify({
          step,
          sourceTab,
          linkUrl,
          preparedSourceId: preparedSource?.sourceId ?? null,
          mode,
          lang,
          aiProvider,
          preferAudio,
          voiceId,
          ttsProvider,
          existingElevenLabsVoiceId,
          look,
          renderOverride,
          burmeseLexicon,
          keepNamesText,
          movieTitle,
          movieContext,
          activeJobId,
        }),
      );
    } catch {
      // ignore storage quota errors
    }
  }, [
    step,
    sourceTab,
    linkUrl,
    preparedSource?.sourceId,
    mode,
    lang,
    aiProvider,
    preferAudio,
    voiceId,
    ttsProvider,
    existingElevenLabsVoiceId,
    look,
    renderOverride,
    burmeseLexicon,
    keepNamesText,
    movieTitle,
    movieContext,
    activeJobId,
  ]);

  useEffect(() => {
    if (!preparedSource || preparedSource.status !== "DOWNLOADING") return;

    const timer = setInterval(() => {
      void apiFetch<{ source: PreparedSource; logs?: LinkDownloadLogEntry[] }>(
        `/api/sources/link/${encodeURIComponent(preparedSource.sourceId)}`,
      ).then((res) => {
        if (!res.ok) {
          if (isMissingSourceNotFound(res)) {
            recoverFromStaleDraftSource(preparedSource.sourceId);
          }
          return;
        }
        const src = res.data.source;
        const incomingLogs = src.logs ?? res.data.logs;
        if (Array.isArray(incomingLogs)) {
          setLinkLogs(incomingLogs);
        }
        setPreparedSource(src);
        const expandedUrl = src.resolvedUrl ?? src.url;
        if (expandedUrl && expandedUrl.startsWith("http")) {
          setLinkUrl((prev) => (prev !== expandedUrl ? expandedUrl : prev));
        }
        if (src.status === "READY") {
          if (src.durationSeconds) setProbedDuration(src.durationSeconds);
          if (src.title) {
            const cleaned = sanitizeMovieTitle(src.title);
            if (cleaned) setMovieTitle((prev) => prev || cleaned);
          }
          setInfoText(t["studio.linkDownloadedReady"]);
        } else if (src.status === "CANCELLED") {
          setInfoText(t["studio.linkCancelledStatus"]);
        } else if (src.status === "FAILED") {
          setLinkLogsOpen(true);
          setErrorText(
            formatApiError(
              src.errorCode ?? "LINK_UNREACHABLE",
              src.errorMessage ?? t.errors.LINK_UNREACHABLE,
            ),
          );
        }
      });
    }, 1000);

    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preparedSource?.sourceId, preparedSource?.status, recoverFromStaleDraftSource]);

  useEffect(() => {
    if (preparedSource?.status === "FAILED") {
      setLinkLogsOpen(true);
    }
  }, [preparedSource?.status]);

  useEffect(() => {
    if (linkLogsOpen && linkLogsViewportRef.current) {
      linkLogsViewportRef.current.scrollTop = linkLogsViewportRef.current.scrollHeight;
    }
  }, [linkLogs, linkLogsOpen]);

  const triggerSourcePrep = useCallback(
    async (
      srcId: string,
      prepMode: "MANUAL" | "SUBTITLE" | "AI" | "PRO" | "DUBBING",
      prepLang: "my" | "en",
      retry = false,
      titleHint?: string,
      prepEngine?: AiEngineChoice,
    ) => {
      const effectiveEngine = prepEngine ?? aiProvider;
      const key = `${srcId}:${prepMode}:${prepLang}:${effectiveEngine}:${narrativePov}`;
      if (!retry && lastPrepKeyRef.current === key) return;
      lastPrepKeyRef.current = key;
      const currentLocalByok = accountMode === "byok" || prepMode === "MANUAL" ? readLocalByokKeys() : undefined;
      appendClientProgressLog("prepare", `POST /api/sources/${srcId}/prepare started: mode=${prepMode}, lang=${prepLang}, retry=${retry}.`);
      const res = await apiFetch<{ prep: SourcePrepState | null }>(
        `/api/sources/${encodeURIComponent(srcId)}/prepare`,
        {
          method: "POST",
          body: JSON.stringify({
            mode: prepMode,
            lang: prepLang,
            aiProvider: effectiveEngine,
            narrativePov,
            retry,
            ...(titleHint?.trim() ? { movieTitle: titleHint.trim() } : {}),
            ...(currentLocalByok ? { localByokKeys: currentLocalByok } : {}),
          }),
        },
      );
      if (res.ok && res.data.prep) {
        appendClientProgressLog("prepare", `Preparation ${res.data.prep.status}: stage=${res.data.prep.stage}, progress=${res.data.prep.progressPct ?? 0}%.`, res.data.prep.status === "FAILED" ? "error" : "info");
        if (res.data.prep.status === "FAILED") {
          appendClientProgressLog("prepare-error", `Preparation failed: code=${res.data.prep.errorCode ?? "unknown"}; reason=${res.data.prep.errorMessage ?? "No error details returned."}`, "error");
        }
        setSourcePrep(res.data.prep);
        if (
          Array.isArray(res.data.prep.dubbingCues) &&
          res.data.prep.dubbingCues.length > 0 &&
          (retry || dubbingCuesSourceRef.current !== `${srcId}:${prepLang}`)
        ) {
          setDubbingCues(res.data.prep.dubbingCues);
          dubbingCuesSourceRef.current = `${srcId}:${prepLang}`;
        }
        if (res.data.prep.movieContext) {
          setMovieContext((prev) => prev ?? res.data.prep!.movieContext ?? null);
        }
      } else if (!res.ok) {
        lastPrepKeyRef.current = null;
        if (!activeJobId) {
          appendClientProgressLog("prepare-error", `POST /api/sources/${srcId}/prepare failed: HTTP ${res.status}; payload=${JSON.stringify(res.error)}`, "error");
        }
        if (res.status === 0) {
          // The POST may have reached Render even when its response socket closed.
          // Reconcile against the persisted manifest before telling the user to retry.
          const check = await apiFetch<{ prep: SourcePrepState | null }>(
            `/api/sources/${encodeURIComponent(srcId)}/prepare`,
          );
          if (check.ok && check.data.prep) {
            setSourcePrep(check.data.prep);
            return;
          }
          setErrorText("Connection to the server was interrupted before preparation started. Please retry preparation; your source file is still available.");
        } else if (isMissingSourceNotFound(res)) {
          recoverFromStaleDraftSource(srcId);
        }
      }
    },
    [accountMode, aiProvider, appendClientProgressLog, narrativePov, recoverFromStaleDraftSource],
  );

  // Step 2/3 automatic background preparation once Step 1 source is READY
  useEffect(() => {
    if (preparedSource?.status !== "READY" || step < 2) return;
    const timer = setTimeout(() => {
      void triggerSourcePrep(preparedSource.sourceId, mode, lang, false, movieTitle, aiProvider);
    }, 200);
    return () => clearTimeout(timer);
  }, [
    preparedSource?.sourceId,
    preparedSource?.status,
    step,
    mode,
    lang,
    aiProvider,
    movieTitle,
    triggerSourcePrep,
  ]);

  // Poll Step 2/3 background preparation status while RUNNING
  useEffect(() => {
    if (!preparedSource?.sourceId || sourcePrep?.status !== "RUNNING") return;
    const timer = setInterval(() => {
      void apiFetch<{ prep: SourcePrepState | null }>(
        `/api/sources/${encodeURIComponent(preparedSource.sourceId)}/prepare`,
      ).then((res) => {
        if (!res.ok) {
          if (isMissingSourceNotFound(res)) {
            recoverFromStaleDraftSource(preparedSource.sourceId);
          }
          return;
        }
        if (res.data.prep) {
          appendClientProgressLog("prepare-poll", `Preparation poll: status=${res.data.prep.status}, stage=${res.data.prep.stage}, progress=${res.data.prep.progressPct ?? 0}%.`, res.data.prep.status === "FAILED" ? "error" : "info");
          if (res.data.prep.status === "FAILED") {
            appendClientProgressLog("prepare-error", `Preparation failed: code=${res.data.prep.errorCode ?? "unknown"}; reason=${res.data.prep.errorMessage ?? "No error details returned."}`, "error");
          }
          setSourcePrep(res.data.prep);
          if (
            Array.isArray(res.data.prep.dubbingCues) &&
            res.data.prep.dubbingCues.length > 0 &&
            dubbingCuesSourceRef.current !== `${preparedSource.sourceId}:${res.data.prep.lang}`
          ) {
            setDubbingCues(res.data.prep.dubbingCues);
            dubbingCuesSourceRef.current = `${preparedSource.sourceId}:${res.data.prep.lang}`;
          }
          if (res.data.prep.movieContext) {
            setMovieContext((prev) => prev ?? res.data.prep!.movieContext ?? null);
          }
        }
      });
    }, 2000);
    return () => clearInterval(timer);
  }, [preparedSource?.sourceId, sourcePrep?.status, appendClientProgressLog, recoverFromStaleDraftSource]);

  useEffect(() => {
    void (async () => {
      const vRes = await apiFetch<{ voices: VoiceOption[]; voiceProfiles?: VoiceProfileOption[] }>(
        `/api/voices?lang=${lang}`,
      );
      if (vRes.ok) {
        if (Array.isArray(vRes.data.voiceProfiles)) {
          setVoiceProfiles(vRes.data.voiceProfiles);
        }
        if (vRes.data.voices.length > 0) {
          setVoices(vRes.data.voices);
          const firstVoice = vRes.data.voices[0];
          const profileIds = new Set((vRes.data.voiceProfiles ?? []).map((p) => p.id));
          if (
            firstVoice &&
            voiceId !== "none" &&
            !vRes.data.voices.some((v) => v.id === voiceId) &&
            !profileIds.has(voiceId)
          ) {
            setVoiceId(firstVoice.id);
          }

          // Keep Dubbing Male/Female default voices matched to language unless a custom profile is selected
          const maleDefault =
            vRes.data.voices.find((v) => v.gender.toLowerCase() === "male")?.id ??
            (lang === "en" ? "en-US-GuyNeural" : "my-MM-ThihaNeural");
          const femaleDefault =
            vRes.data.voices.find((v) => v.gender.toLowerCase() === "female")?.id ??
            (lang === "en" ? "en-US-JennyNeural" : "my-MM-NilarNeural");
          const resolveForLang = (id: string | undefined, fallbackId: string): string => {
            if (!id) return fallbackId;
            if (profileIds.has(id)) return id;
            const match = vRes.data.voices.find((v) => v.id === id || v.edgeVoice === id);
            if (match) return match.id;
            return fallbackId;
          };
          setLook((prev) => {
            const cur = prev.dubbingVoices ?? DEFAULT_LOOK.dubbingVoices;
            const nextMale = resolveForLang(cur.maleVoiceId, maleDefault);
            const nextFemale = resolveForLang(cur.femaleVoiceId, femaleDefault);
            if (nextMale === cur.maleVoiceId && nextFemale === cur.femaleVoiceId) return prev;
            return {
              ...prev,
              dubbingVoices: {
                ...cur,
                maleVoiceId: nextMale,
                femaleVoiceId: nextFemale,
              },
            };
          });
        }
      }
    })();
  }, [lang, voiceId]);

  useEffect(() => {
    if (preparedSource?.status !== "DOWNLOADING") {
      step1StartMsRef.current = null;
      if (typeof preparedSource?.elapsedSeconds === "number") {
        setStep1DownloadElapsedSec(preparedSource.elapsedSeconds);
      }
      return;
    }
    if (!step1StartMsRef.current) {
      const baseOffset = (preparedSource.elapsedSeconds ?? 0) * 1000;
      step1StartMsRef.current = Date.now() - baseOffset;
    }
    const sync = () => {
      if (!step1StartMsRef.current) return;
      const computed = Math.max(0, Math.round((Date.now() - step1StartMsRef.current) / 1000));
      setStep1DownloadElapsedSec(Math.max(computed, preparedSource.elapsedSeconds ?? 0));
    };
    sync();
    const timer = setInterval(sync, 1000);
    return () => clearInterval(timer);
  }, [preparedSource?.elapsedSeconds, preparedSource?.sourceId, preparedSource?.status]);

  useEffect(() => {
    if (sourcePrep?.status !== "RUNNING") {
      step2StartMsRef.current = null;
      if (typeof sourcePrep?.elapsedSeconds === "number") {
        setStep2PrepElapsedSec(sourcePrep.elapsedSeconds);
      }
      return;
    }
    if (!step2StartMsRef.current) {
      const startedMs = sourcePrep.startedAt ? Date.parse(sourcePrep.startedAt) : NaN;
      step2StartMsRef.current = !Number.isNaN(startedMs)
        ? startedMs
        : Date.now() - (sourcePrep.elapsedSeconds ?? 0) * 1000;
    }
    const sync = () => {
      if (!step2StartMsRef.current) return;
      const computed = Math.max(0, Math.round((Date.now() - step2StartMsRef.current) / 1000));
      setStep2PrepElapsedSec(Math.max(computed, sourcePrep.elapsedSeconds ?? 0));
    };
    sync();
    const timer = setInterval(sync, 1000);
    return () => clearInterval(timer);
  }, [sourcePrep?.elapsedSeconds, sourcePrep?.sourceId, sourcePrep?.startedAt, sourcePrep?.status]);

  useEffect(() => {
    const activeTarget =
      (activeJobId ? jobs.find((j) => j.id === activeJobId) : null) ??
      jobs.find((j) => ACTIVE_POLL_STATUSES.has(j.status)) ??
      null;
    const isRunningNow = Boolean(
      submitting ||
        uploading ||
        extracting ||
        (activeTarget && ACTIVE_POLL_STATUSES.has(activeTarget.status)),
    );

    if (!isRunningNow) {
      if (activeTarget && activeTarget.status === "DONE" && activeStartMsRef.current) {
        setActiveElapsedSec(
          Math.max(1, Math.round((Date.now() - activeStartMsRef.current) / 1000)),
        );
      }
      return;
    }

    if (!activeStartMsRef.current) {
      const createdMs = activeTarget?.createdAt
        ? new Date(activeTarget.createdAt).getTime()
        : Date.now();
      activeStartMsRef.current = Number.isNaN(createdMs) ? Date.now() : createdMs;
    }

    const syncElapsed = () => {
      if (!activeStartMsRef.current) return;
      setActiveElapsedSec(
        Math.max(0, Math.round((Date.now() - activeStartMsRef.current) / 1000)),
      );
    };
    syncElapsed();

    const timer = setInterval(syncElapsed, 1000);
    return () => clearInterval(timer);
  }, [activeJobId, extracting, jobs, submitting, uploading]);

  useEffect(() => {
    const activeTarget =
      (activeJobId ? jobs.find((j) => j.id === activeJobId) : null) ??
      jobs.find((j) => ACTIVE_POLL_STATUSES.has(j.status)) ??
      null;
    const hasActive =
      jobs.some((j) => ACTIVE_POLL_STATUSES.has(j.status)) ||
      Boolean(activeTarget && ACTIVE_POLL_STATUSES.has(activeTarget.status));
    if (!hasActive) return;

    const pollJobId = activeTarget?.id ?? selectedJobEventsId;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const scheduleNextPoll = (delayMs: number) => {
      if (!active) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void poll(), delayMs);
    };

    const poll = async () => {
      if (!active) return;
      if (activeJobPollInFlightRef.current) {
        scheduleNextPoll(1500);
        return;
      }
      if (typeof document !== "undefined" && document.hidden) {
        scheduleNextPoll(4000);
        return;
      }

      activeJobPollInFlightRef.current = true;
      const requests: Promise<unknown>[] = [loadJobs()];
      if (pollJobId) {
        requests.push(loadJobDetail(pollJobId), loadEvents(pollJobId));
      }
      if (selectedJobEventsId && selectedJobEventsId !== pollJobId) {
        requests.push(loadEvents(selectedJobEventsId));
      }
      try {
        await Promise.allSettled(requests);
      } finally {
        activeJobPollInFlightRef.current = false;
        if (active) {
          scheduleNextPoll(
            typeof document !== "undefined" && document.hidden ? 4000 : 1500,
          );
        }
      }
    };

    scheduleNextPoll(1500);
    return () => {
      active = false;
      if (timer) clearTimeout(timer);
    };
  }, [activeJobId, jobs, loadEvents, loadJobDetail, loadJobs, selectedJobEventsId]);

  useEffect(() => {
    for (const job of jobs) {
      if (
        job.status === "AWAITING_REVIEW" &&
        !autoOpenedReviewRef.current.has(job.id)
      ) {
        autoOpenedReviewRef.current.add(job.id);
        void openReviewModal(job);
      }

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
              mode: job.mode as RenderJobMode,
              isLinkIngested,
              preferServer: renderOverride === "server",
              preferredEngine: renderOverride,
              onStatus: (msg, pct) => {
                setRenderStatusByJob((prev) => ({
                  ...prev,
                  [job.id]: { label: msg, pct: pct ?? 50 },
                }));
                appendClientProgressLog(
                  "render",
                  pct !== undefined ? `${msg} (${Math.round(pct)}%)` : msg,
                  "info",
                );
              },
            });
          } catch (err) {
            const errMsg = err instanceof Error ? err.message : "Render fallback triggered";
            setRenderStatusByJob((prev) => ({
              ...prev,
              [job.id]: {
                label: errMsg,
                pct: 90,
              },
            }));
            appendClientProgressLog("render", errMsg, "warn");
          } finally {
            await loadJobs();
            await loadEvents(job.id);
          }
        })();
      }
    }
  }, [appendClientProgressLog, jobs, loadEvents, loadJobs, openReviewModal]);

  const reviewProsody = useMemo(() => {
    const jobLook =
      reviewJob?.look && typeof reviewJob.look === "object"
        ? (reviewJob.look as Partial<Look>)
        : undefined;
    return resolveVoiceProsody({
      voiceGenre: jobLook?.voiceGenre ?? look.voiceGenre,
      speechRate: reviewSpeechRate,
      movieTone: reviewMovieContext?.suggestedTone ?? movieContext?.suggestedTone,
      preserveExactRate: reviewDurationFitMode === "speed_up",
      lang: reviewJob?.lang ?? lang,
      voiceId: reviewVoiceId || reviewJob?.voiceId,
    });
  }, [
    lang,
    look.voiceGenre,
    movieContext?.suggestedTone,
    reviewDurationFitMode,
    reviewJob?.lang,
    reviewJob?.look,
    reviewJob?.voiceId,
    reviewMovieContext?.suggestedTone,
    reviewSpeechRate,
    reviewVoiceId,
  ]);

  const reviewEstSeconds = useMemo(() => {
    if (!reviewJob) return 0;
    const combined =
      reviewBeats.length > 0
        ? reviewBeats.map((b) => b.narration).join(" ")
        : reviewSegments.map((s) => s.text).join(" ");
    return estimateSpeechDurationSeconds(combined, reviewJob.lang, reviewProsody.effectiveRate);
  }, [reviewBeats, reviewJob, reviewProsody.effectiveRate, reviewSegments]);

  const reviewMismatch = useMemo(() => {
    if (!reviewJob || !reviewJob.sourceSeconds) return null;
    const clipSum =
      reviewJob.mode === "PRO" && reviewBeats.length > 0
        ? reviewBeats.reduce((sum, b) => sum + Math.max(0.5, b.end - b.start), 0)
        : 0;
    const targetVideoSec = clipSum > 0 ? clipSum : reviewJob.sourceSeconds;
    return analyzeDurationMismatch({
      sourceDurationSec: targetVideoSec,
      narrationDurationSec: reviewEstSeconds,
      currentSpeechRate: reviewProsody.effectiveRate,
      lang: reviewJob.lang,
    });
  }, [reviewBeats, reviewEstSeconds, reviewJob, reviewProsody.effectiveRate]);

  async function handleCondenseReviewScript() {
    if (!reviewJob) return;
    setErrorText(null);
    setCondenseBusy(true);
    const res = await apiFetch<{
      job: JobItem;
      segments: Array<{ start: number; end: number; text: string; translated?: string }>;
      recap: {
        title?: string;
        hook?: string;
        keep?: Array<{ start: number; end: number; narration?: string }>;
      } | null;
    }>(`/api/jobs/${encodeURIComponent(reviewJob.id)}/condense`, {
      method: "POST",
      body: JSON.stringify({
        targetDurationSec: reviewJob.sourceSeconds ?? undefined,
      }),
    });
    setCondenseBusy(false);
    if (!res.ok) {
      setErrorText(formatApiError(res.error.code, res.error.error, res.error.details));
      return;
    }
    setReviewJob(res.data.job);
    setReviewDurationFitMode("condense");
    if (res.data.recap) {
      setReviewTitle(res.data.recap.title ?? reviewTitle);
      setReviewHook(res.data.recap.hook ?? reviewHook);
      const beats = (res.data.recap.keep ?? [])
        .map((k, idx) => ({
          index: idx,
          start: k.start,
          end: k.end,
          narration: k.narration ?? "",
        }))
        .filter((b) => Boolean(b.narration.trim()));
      if (beats.length > 0) setReviewBeats(beats);
    }
    setReviewSegments(
      res.data.segments.map((s, idx) => ({
        index: idx,
        start: s.start,
        end: s.end,
        text: (s.translated ?? s.text ?? "").trim(),
      })),
    );
    setInfoText(t["studio.mismatchResolvedNote"]);
    await loadJobs();
  }

  function handleApplyCharReplace() {
    const from = charFrom.trim();
    if (!from) return;
    const reps = [{ from, to: charTo }];
    setReviewTitle((prev) => applyCharacterReplacements(prev, reps));
    setReviewHook((prev) => applyCharacterReplacements(prev, reps));
    setReviewBeats((prev) =>
      prev.map((b) => ({ ...b, narration: applyCharacterReplacements(b.narration, reps) })),
    );
    setReviewSegments((prev) =>
      prev.map((s) => ({ ...s, text: applyCharacterReplacements(s.text, reps) })),
    );
    setReviewDubbingCues((prev) =>
      prev.map((c) => ({
        ...c,
        translatedText: applyCharacterReplacements(c.translatedText, reps),
      })),
    );
    setCharFrom("");
    setCharTo("");
  }

  async function handleSubmitReview(
    action: "save" | "approve",
    overrides?: { speechRate?: number; durationFitMode?: Look["durationFitMode"] },
  ) {
    if (!reviewJob) return;
    setErrorText(null);
    setInfoText(null);
    setReviewBusy(true);

    const nextRate = overrides?.speechRate ?? reviewSpeechRate;
    const nextFit = overrides?.durationFitMode ?? reviewDurationFitMode;

    const payload: Record<string, unknown> = {
      title: reviewTitle.trim() || undefined,
      hook: reviewHook.trim(),
      voiceId: reviewVoiceId || undefined,
      speechRate: nextRate,
      durationFitMode: nextFit,
      action,
      partSpeechRates: Object.entries(reviewPartSpeechRates).map(([index, speechRate]) => ({ index: Number(index), speechRate })),
      ...(reviewCastEnabled ? { castVoices: reviewCastVoices } : {}),
    };

    if (reviewBeats.length > 0) {
      payload.beats = reviewBeats.map((b) => ({
        index: b.index,
        narration: b.narration,
      }));
    } else if (reviewDubbingCues.length > 0) {
      payload.dubbingCues = reviewDubbingCues;
    } else if (reviewSegments.length > 0) {
      payload.segments = reviewSegments.map((s) => ({
        index: s.index,
        text: s.text,
      }));
    }

    const res = await apiFetch<{ job: JobItem }>(
      `/api/jobs/${encodeURIComponent(reviewJob.id)}/review`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    );
    setReviewBusy(false);

    if (!res.ok) {
      setErrorText(formatApiError(res.error.code, res.error.error, res.error.details));
      return;
    }

    if (action === "save") {
      setInfoText(
        overrides?.durationFitMode === "extend_video"
          ? t["studio.mismatchExtendedNote"]
          : t["studio.reviewSaved"],
      );
      setReviewJob(res.data.job);
      await loadJobs();
      return;
    }

    const approvedId = reviewJob.id;
    setReviewJob(null);
    setSelectedJobEventsId(approvedId);
    await loadJobs();
    await loadEvents(approvedId);
    window.dispatchEvent(new Event("alice-auth-change"));
  }

  const costEstimate = useMemo(() => {
    if (wallet?.unlimited) {
      return `0 ${t["common.credits"]} (${t["admin.adminUnlimitedBadge"]})`;
    }
    const sec = Math.max(10, probedDuration || 60);
    if (mode === "MANUAL") {
      const q = estimateManualSelfCost(sec);
      return `0 ${t["common.credits"]} (~$${q.selfCostUsd})`;
    }
    const c = creditsForJob(sec, mode);
    return `${c} ${t["common.credits"]}`;
  }, [mode, probedDuration, t, wallet?.unlimited]);

  function formatApiError(code: string, fallbackMessage: string, details?: Record<string, unknown>) {
    if ((code === "LINK_UNREACHABLE" || code === "LINK_IP_BLOCKED") && fallbackMessage.trim()) {
      return fallbackMessage;
    }
    const vars: Record<string, string | number> = {};
    if (details) {
      for (const [k, v] of Object.entries(details)) {
        if (typeof v === "string" || typeof v === "number") vars[k] = v;
      }
    }
    const msg = translate(locale, `errors.${code}`, vars);
    return msg.startsWith("errors.") ? fallbackMessage : msg;
  }

  useEffect(() => {
    return () => {
      if (filePreviewUrl) URL.revokeObjectURL(filePreviewUrl);
    };
  }, [filePreviewUrl]);

  useEffect(() => {
    return () => {
      revokePreviewClipUrl(previewClipUrl);
    };
  }, [previewClipUrl]);

  async function handleGeneratePreview8s() {
    if (!file && !preparedSource?.sourceId) return;
    setPreviewClipBusy(true);
    setPreviewClipProgress(0);
    setErrorText(null);
    try {
      if (file) {
        const res = await generateBrowserPreviewClip({
          file,
          look,
          startSec: previewStartSec,
          durationSec: 8,
          onProgress: setPreviewClipProgress,
        });
        revokePreviewClipUrl(previewClipUrl);
        setPreviewClipUrl(res.url);
      } else if (preparedSource?.sourceId) {
        const csrf = await ensureCsrfToken();
        const res = await fetch("/api/studio/preview-clip", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-csrf-token": csrf,
          },
          body: JSON.stringify({
            sourceId: preparedSource.sourceId,
            startSec: previewStartSec,
            look,
          }),
        });
        if (!res.ok) {
          throw new Error(`Preview failed (HTTP ${res.status})`);
        }
        const blob = await res.blob();
        revokePreviewClipUrl(previewClipUrl);
        setPreviewClipUrl(URL.createObjectURL(blob));
        setPreviewClipProgress(100);
      }
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : "Failed to generate 8s preview.");
    } finally {
      setPreviewClipBusy(false);
    }
  }

  function sourceEndpointFor(src: PreparedSource | null | undefined): string {
    return src?.kind === "UPLOAD" ? "/api/sources/upload" : "/api/sources/link";
  }

  async function startStep1FileUpload(
    targetFile: File,
    durationSeconds: number,
    useAudioOnly: boolean,
  ): Promise<PreparedUploadSource | null> {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setUploading(true);
    setProgress(null);
    setErrorText(null);
    setInfoText(null);

    try {
      let payload: Blob = targetFile;
      let sourceKind: "AUDIO" | "VIDEO" = "VIDEO";

      if (useAudioOnly) {
        setExtracting(true);
        const wav = await extractAudioOnlyWav(targetFile);
        setExtracting(false);
        if (controller.signal.aborted) return null;
        if (wav) {
          payload = wav;
          sourceKind = "AUDIO";
        }
      }

      setActivePath(sourceKind);
      void saveLocalVideo("draft:active", targetFile);

      appendClientProgressLog("upload", `Upload initialization requested: name=${targetFile.name}, totalBytes=${payload.size}.`);
      const loggedUploadMilestones = new Set<number>();
      const done = await uploadSourcePrepared({
        sourceMeta: {
          name: targetFile.name,
          size: targetFile.size,
          lastModified: targetFile.lastModified,
        },
        payload,
        sourceKind,
        durationSeconds,
        signal: controller.signal,
        onSourceInit: (src) => {
          setPreparedSource({ ...src, errorCode: null, errorMessage: null });
          appendClientProgressLog("upload", `Source initialized: sourceId=${src.sourceId}, totalBytes=${payload.size}.`);
          void saveLocalVideoForSource(src.sourceId, targetFile);
        },
        onLifecycleLog: (entry) => appendClientProgressLog(entry.stage, entry.message, entry.level),
        onProgress: (p) => {
          for (const milestone of [25, 50, 75, 100]) {
            if (p.percent >= milestone && !loggedUploadMilestones.has(milestone)) {
              loggedUploadMilestones.add(milestone);
              appendClientProgressLog("upload", `Upload progress ${milestone}% (${p.received}/${p.total} bytes).`, milestone === 100 ? "ok" : "info");
            }
          }
          setProgress({
            jobId: p.sourceId,
            received: p.received,
            total: p.total,
            percent: p.percent,
            retrying: p.retrying,
          });
        },
      });

      if (controller.signal.aborted) return null;
      void saveLocalVideoForSource(done.sourceId, targetFile);
      setPreparedSource({ ...done, errorCode: null, errorMessage: null });
      setUploading(false);
      setInfoText(t["studio.fileUploadedReady"]);
      return done;
    } catch (err) {
      setExtracting(false);
      setUploading(false);
      if (err instanceof DOMException && err.name === "AbortError") {
        return null;
      }
      if (err instanceof Error && err.name === "AbortError") {
        return null;
      }
      if (err instanceof UploadClientError) {
        appendClientProgressLog("upload-error", `Upload failed: HTTP ${err.status}; code=${err.code}; message=${err.message}; details=${JSON.stringify(err.details ?? {})}`, "error");
        if (err.status === 404 || err.code === "NOT_FOUND") {
          recoverFromStaleDraftSource(preparedSource?.sourceId);
        } else {
          setErrorText(formatApiError(err.code, err.message, err.details));
        }
      } else {
        setErrorText(t.errors.INTERNAL);
      }
      return null;
    }
  }

  async function handleSelectFile(nextFile: File | null) {
    abortRef.current?.abort();
    if (filePreviewUrl) URL.revokeObjectURL(filePreviewUrl);
    if (
      preparedSource?.sourceId &&
      (!nextFile ||
        preparedSource.kind !== "UPLOAD" ||
        preparedSource.title !== nextFile.name ||
        preparedSource.totalBytes !== nextFile.size)
    ) {
      void removeLocalVideo(sourceVideoKey(preparedSource.sourceId));
      void apiFetch(
        `${sourceEndpointFor(preparedSource)}/${encodeURIComponent(preparedSource.sourceId)}`,
        { method: "DELETE" },
      );
      setPreparedSource(null);
      setSourcePrep(null);
      setDubbingCues([]);
      dubbingCuesSourceRef.current = null;
      lastPrepKeyRef.current = null;
    }

    setFile(nextFile);
    setFilePreviewUrl(nextFile ? URL.createObjectURL(nextFile) : null);
    setActiveJobId(null);
    setProgress(null);
    setActivePath(null);
    setErrorText(null);
    setInfoText(null);
    setPreviewThumbUrl(null);
    if (nextFile) {
      void saveLocalVideo("draft:active", nextFile);
      const cleaned = sanitizeMovieTitle(nextFile.name);
      if (cleaned) {
        setMovieTitle(cleaned);
        setMovieContext(null);
      }
      const [sec, thumb] = await Promise.all([
        probeVideoDurationSeconds(nextFile).catch(() => 60),
        captureVideoThumbnailDataUrl(nextFile).catch(() => null),
      ]);
      const resolvedSec = sec ?? 60;
      setProbedDuration(resolvedSec);
      if (thumb) setPreviewThumbUrl(thumb);
      void startStep1FileUpload(nextFile, resolvedSec, preferAudio);
    } else {
      void removeLocalVideo("draft:active");
    }
  }

  function handleSelectMode(nextMode: "MANUAL" | (typeof MODES)[number]) {
    setMode(nextMode);
    if (nextMode === "MANUAL") {
      const currentKeys = readLocalByokKeys();
      setByokDrawerOpen(!hasAnyLocalByokKey(currentKeys));
    } else {
      setCustomizeVoiceLookOpen(true);
    }
    const autoBlurSubs = defaultBlurSourceSubsForMode(nextMode);
    if (nextMode === "SUBTITLE") {
      setLook((prev) => ({
        ...prev,
        ...(!userEditedBlurSubsRef.current ? { blurSourceSubs: autoBlurSubs } : {}),
        originalAudio: "keep",
      }));
    } else if (nextMode === "AI" || nextMode === "PRO" || nextMode === "DUBBING") {
      setLook((prev) => ({
        ...prev,
        ...(!userEditedBlurSubsRef.current ? { blurSourceSubs: autoBlurSubs } : {}),
        originalAudio:
          nextMode === "DUBBING"
            ? prev.dubbingVoices?.duckOriginalAudio === false
              ? "mute"
              : "duck"
            : prev.originalAudio === "keep"
              ? "duck"
              : prev.originalAudio,
      }));
    } else {
      setLook((prev) => ({
        ...prev,
        ...(!userEditedBlurSubsRef.current ? { blurSourceSubs: autoBlurSubs } : {}),
      }));
    }
  }

  function handleResetDraft() {
    abortRef.current?.abort();
    if (filePreviewUrl) URL.revokeObjectURL(filePreviewUrl);
    void removeLocalVideo("draft:active");
    if (preparedSource?.sourceId) {
      void removeLocalVideo(sourceVideoKey(preparedSource.sourceId));
      void apiFetch(
        `${sourceEndpointFor(preparedSource)}/${encodeURIComponent(preparedSource.sourceId)}`,
        { method: "DELETE" },
      );
    }
    setFile(null);
    setFilePreviewUrl(null);
    setPreviewThumbUrl(null);
    setLinkUrl("");
    setLinkInspect(null);
    setLinkInspecting(false);
    setLinkLogs([]);
    setLinkLogsOpen(false);
    setLinkLogsCopied(false);
    setPreparedSource(null);
    setSourcePrep(null);
    setDubbingCues([]);
    dubbingCuesSourceRef.current = null;
    setMovieTitle("");
    setMovieContext(null);
    lastPrepKeyRef.current = null;
    stopVoicePreview();
    stopStep3BgmPreview();
    setActiveJobId(null);
    setRerenderJob(null);
    setReviewJob(null);
    setStep(1);
    setAdvancedSourceOpen(false);
    setCustomizeVoiceLookOpen(false);
    userEditedBlurSubsRef.current = false;
    setAdvancedExportOpen(false);
    setReviewLexiconOpen(false);
    setRenderOverride("auto");
    setUploading(false);
    setSubmitting(false);
    setProgress(null);
    setActivePath(null);
    setErrorText(null);
    setInfoText(null);
    setDraftRestored(false);
    skipNextDraftSaveRef.current = true;
    try {
      clearStaleSourceDraft(window.localStorage);
      if (window.location.search.includes("job=")) {
        window.history.replaceState(null, "", window.location.pathname);
      }
    } catch {
      // ignore
    }
  }

  function applyCookieStatusPayload(data: {
    hasCookies?: boolean;
    savedPlatforms?: {
      youtube: boolean;
      tiktok: boolean;
      bilibili: boolean;
      rednote: boolean;
    };
    envConfigured?: {
      youtube: boolean;
      tiktok: boolean;
      bilibili: boolean;
      rednote: boolean;
    };
  }) {
    setCookieSaved(Boolean(data.hasCookies));
    if (data.savedPlatforms) {
      setSavedCookiePlatforms(data.savedPlatforms);
    }
    if (data.envConfigured) {
      setEnvCookiePlatforms(data.envConfigured);
    }
  }

  async function handleSaveCookies() {
    const clean = cookieText.trim();
    if (!clean || cookieBusy) return;
    setErrorText(null);
    setCookieBusy(true);
    const res = await apiFetch<{
      hasCookies: boolean;
      persisted?: boolean;
      savedPlatforms?: {
        youtube: boolean;
        tiktok: boolean;
        bilibili: boolean;
        rednote: boolean;
      };
      envConfigured?: {
        youtube: boolean;
        tiktok: boolean;
        bilibili: boolean;
        rednote: boolean;
      };
    }>("/api/sources/cookies", {
      method: "POST",
      body: JSON.stringify({
        platform: "auto",
        cookieText: clean,
        persist: saveCookiesPermanently,
      }),
    });
    setCookieBusy(false);
    if (!res.ok) {
      setErrorText(formatApiError(res.error.code, res.error.error, res.error.details));
      return;
    }
    applyCookieStatusPayload(res.data);
    setCookieText("");
    setInfoText(
      saveCookiesPermanently
        ? t["studio.cookieSavedStatus"]
        : t["studio.cookieTempSavedStatus"],
    );
  }

  async function handleUploadCookiesFile(fileObj: File | null) {
    if (!fileObj || cookieBusy) return;
    setErrorText(null);
    setCookieBusy(true);
    try {
      const csrf = await ensureCsrfToken();
      const form = new FormData();
      form.append("file", fileObj);
      form.append("platform", "auto");
      form.append("persist", saveCookiesPermanently ? "true" : "false");
      const res = await fetch("/api/sources/cookies", {
        method: "POST",
        headers: csrf ? { [CSRF_HEADER]: csrf } : {},
        body: form,
      });
      const data = (await res.json().catch(() => ({}))) as {
        hasCookies?: boolean;
        savedPlatforms?: {
          youtube: boolean;
          tiktok: boolean;
          bilibili: boolean;
          rednote: boolean;
        };
        envConfigured?: {
          youtube: boolean;
          tiktok: boolean;
          bilibili: boolean;
          rednote: boolean;
        };
        error?: string;
      };
      if (!res.ok) {
        setErrorText(data.error ?? "Failed to upload cookies.txt");
        return;
      }
      applyCookieStatusPayload(data);
      setCookieText("");
      setInfoText(
        saveCookiesPermanently
          ? t["studio.cookieSavedStatus"]
          : t["studio.cookieTempSavedStatus"],
      );
    } finally {
      setCookieBusy(false);
    }
  }

  async function handleClearCookies() {
    if (cookieBusy) return;
    setErrorText(null);
    setCookieBusy(true);
    const res = await apiFetch<{
      hasCookies: boolean;
      savedPlatforms?: {
        youtube: boolean;
        tiktok: boolean;
        bilibili: boolean;
        rednote: boolean;
      };
      envConfigured?: {
        youtube: boolean;
        tiktok: boolean;
        bilibili: boolean;
        rednote: boolean;
      };
    }>("/api/sources/cookies", {
      method: "DELETE",
    });
    setCookieBusy(false);
    if (!res.ok) {
      setErrorText(formatApiError(res.error.code, res.error.error, res.error.details));
      return;
    }
    applyCookieStatusPayload(res.data);
    setCookieText("");
  }

  async function handleStartLinkDownload(overrideUrl?: string) {
    const targetUrl = (overrideUrl ?? linkInspect?.url ?? linkUrl).trim();
    if (!targetUrl || linkSubmitting) return;
    setErrorText(null);
    setInfoText(null);
    setLinkInspect(null);
    setLinkSubmitting(true);
    setLinkLogsOpen(true);
    setLinkLogsCopied(false);
    setLinkLogs([
      {
        ts: new Date().toISOString(),
        level: "info",
        step: "init",
        detail: "Queued extraction...",
      },
    ]);
    const inlineCookies = cookieText.trim();
    const res = await apiFetch<{
      sourceId?: string;
      status?: string;
      resolvedUrl?: string;
      logs?: LinkDownloadLogEntry[];
      source?: PreparedSource;
    }>("/api/sources/link", {
      method: "POST",
      body: JSON.stringify({
        url: targetUrl,
        action: "download",
        ...(inlineCookies ? { cookiesText: inlineCookies } : {}),
      }),
    });
    setLinkSubmitting(false);
    if (!res.ok) {
      const errLogs = Array.isArray(res.error.logs) ? res.error.logs : [];
      setLinkLogs((prev) =>
        errLogs.length > 0
          ? errLogs
          : [
              ...prev,
              {
                ts: new Date().toISOString(),
                level: "error",
                step: "error",
                detail: formatApiError(res.error.code, res.error.error, res.error.details),
              },
            ],
      );
      setLinkLogsOpen(true);
      setErrorText(formatApiError(res.error.code, res.error.error, res.error.details));
      return;
    }
    const src = res.data.source;
    if (src) {
      const initialLogs = src.logs ?? res.data.logs;
      if (Array.isArray(initialLogs) && initialLogs.length > 0) {
        setLinkLogs(initialLogs);
      }
      const expandedUrl = res.data.resolvedUrl ?? src.resolvedUrl ?? src.url;
      if (expandedUrl && expandedUrl !== linkUrl.trim()) {
        setLinkUrl(expandedUrl);
      }
      setPreparedSource(src);
    }
    if (inlineCookies) {
      setCookieText("");
    }
  }

  async function handleCancelLinkDownload(targetId?: string) {
    const id = targetId ?? preparedSource?.sourceId;
    if (!id || cancellingLink) return;
    setCancellingLink(true);
    setErrorText(null);
    // Optimistically release the URL field immediately; the cancellation API may
    // itself be delayed by storage/network activity on the server.
    setPreparedSource((prev) => (prev?.sourceId === id ? { ...prev, status: "CANCELLED" } : prev));
    const res = await apiFetch<{
      cancelled?: boolean;
      logs?: LinkDownloadLogEntry[];
      source?: PreparedSource;
    }>(`/api/sources/link/${encodeURIComponent(id)}/cancel`, {
      method: "POST",
    });
    setCancellingLink(false);
    if (!res.ok) {
      setPreparedSource((prev) => (prev ? { ...prev, status: "CANCELLED" } : null));
      setErrorText(formatApiError(res.error.code, res.error.error, res.error.details));
      return;
    }
    if (res.data.source) {
      setPreparedSource(res.data.source);
      if (Array.isArray(res.data.source.logs)) {
        setLinkLogs(res.data.source.logs);
      }
    } else {
      setPreparedSource((prev) => (prev ? { ...prev, status: "CANCELLED" } : null));
    }
    setInfoText(t["studio.linkCancelledStatus"]);
  }

  async function handleCancelAllLinkDownloads() {
    if (cancellingLink) return;
    setCancellingLink(true);
    setErrorText(null);
    try {
      const listRes = await apiFetch<{ sources: PreparedSource[] }>("/api/sources/upload");
      const targets = new Set<string>();
      if (preparedSource?.sourceId && preparedSource.status === "DOWNLOADING") {
        targets.add(preparedSource.sourceId);
      }
      if (listRes.ok) {
        for (const s of listRes.data.sources) {
          if (s.kind === "LINK" && s.status === "DOWNLOADING") {
            targets.add(s.sourceId);
          }
        }
      }
      await Promise.all(
        [...targets].map((id) =>
          apiFetch<{ source?: PreparedSource }>(
            `/api/sources/link/${encodeURIComponent(id)}/cancel`,
            { method: "POST" },
          ),
        ),
      );
      if (preparedSource?.sourceId && targets.has(preparedSource.sourceId)) {
        setPreparedSource((prev) =>
          prev
            ? {
                ...prev,
                status: "CANCELLED",
                errorCode: "JOB_CANCELLED",
                errorMessage: t["studio.linkCancelledStatus"],
              }
            : null,
        );
      }
      setInfoText(t["studio.linkCancelledStatus"]);
    } finally {
      setCancellingLink(false);
    }
  }

  async function handleInspectLink() {
    await handleStartLinkDownload();
  }

  async function handleConfirmDownloadLink() {
    await handleStartLinkDownload();
  }

  async function handleCopyLinkLogs() {
    if (linkLogs.length === 0) return;
    const text = linkLogs
      .map((entry) => {
        const hhmmss = entry.ts.slice(11, 19) || entry.ts;
        return `[${hhmmss}] [${entry.level.toUpperCase()}] [${entry.step}] ${entry.detail}`;
      })
      .join("\n");
    try {
      await navigator.clipboard.writeText(text);
      setLinkLogsCopied(true);
      setTimeout(() => setLinkLogsCopied(false), 2500);
    } catch {
      // ignore clipboard denial in non-HTTPS contexts
    }
  }

  async function copyTextToClipboard(text: string): Promise<boolean> {
    let copied = false;
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        copied = true;
      }
    } catch {
      // Graceful fallback when clipboard permission is denied
    }
    if (!copied && typeof document !== "undefined") {
      try {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.setAttribute("readonly", "");
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        copied = document.execCommand("copy");
        document.body.removeChild(ta);
      } catch {
        copied = false;
      }
    }
    return copied;
  }

  async function handleCopyYtDlpCommand() {
    const cmd = buildLocalYtDlpCommand(linkUrl);
    const copied = await copyTextToClipboard(cmd);
    if (copied) {
      setYtDlpCopied(true);
      if (ytDlpTimerRef.current) {
        clearTimeout(ytDlpTimerRef.current);
      }
      ytDlpTimerRef.current = setTimeout(() => {
        setYtDlpCopied(false);
      }, 5000);
    }
  }

  async function handleQuickLaunchExternalDownloader() {
    const raw = linkUrl.trim();
    if (!raw) return;
    const copied = await copyTextToClipboard(raw);
    if (copied) {
      setExtLinkCopied(true);
      if (extLinkTimerRef.current) {
        clearTimeout(extLinkTimerRef.current);
      }
      extLinkTimerRef.current = setTimeout(() => {
        setExtLinkCopied(false);
      }, 5000);
    }
  }

  async function handleSendToLocalBridge() {
    const rawUrl = linkUrl.trim();
    if (!rawUrl) {
      setBridgeError("Paste a video link first.");
      return;
    }
    const targetBase = bridgeUrl.trim().replace(/\/+$/, "") || "http://localhost:3000";
    try {
      window.localStorage.setItem("alice_local_bridge_url", targetBase);
    } catch {
      // ignore storage errors
    }
    setBridgeSending(true);
    setBridgeError(null);
    setBridgeResult(null);
    try {
      const res = await fetch(`${targetBase}/api/sources/bridge`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: rawUrl, mode, lang }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        sourceId?: string;
        studioUrl?: string;
        error?: string;
      };
      if (!res.ok || !json.ok || !json.sourceId) {
        setBridgeError(
          json.error ?? `Local PC Bridge returned HTTP ${res.status}. Make sure your local server is running.`,
        );
        return;
      }
      setBridgeResult({
        sourceId: json.sourceId,
        studioUrl:
          json.studioUrl ??
          `${targetBase}/studio?sourceTab=link&url=${encodeURIComponent(rawUrl)}`,
      });
    } catch (err) {
      setBridgeError(
        err instanceof Error
          ? `Could not reach Local PC Bridge at ${targetBase}: ${err.message}`
          : `Could not reach Local PC Bridge at ${targetBase}.`,
      );
    } finally {
      setBridgeSending(false);
    }
  }

  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const savedBridge = window.localStorage.getItem("alice_local_bridge_url");
      if (savedBridge) setBridgeUrl(savedBridge);
      setBatchItems(loadBatchQueue());
      setComputeTarget(loadComputeTarget());
      setLocalWorkerUrl(loadLocalWorkerUrl());
    } catch {
      // ignore
    }
    const host = window.location.hostname;
    const isLocalHost = host === "localhost" || host === "127.0.0.1" || host === "::1";
    if (!isLocalHost) {
      setPreferAudio(true);
      setRenderOverride((prev) => (prev === "auto" ? "webcodecs" : prev));
    }
    const params = new URLSearchParams(window.location.search);
    const qMode = params.get("mode")?.toUpperCase();
    if (qMode && (MODES as readonly string[]).includes(qMode)) {
      setMode(qMode as (typeof MODES)[number]);
    }
    const qPreset = params.get("preset");
    if (qPreset === "collage_3stack") {
      setLook((current) => applyStudioLookPreset(current, qPreset));
    }
    const qTab = params.get("sourceTab");
    if (qTab === "link" || qTab === "file") {
      setSourceTab(qTab);
    }
    const qUrl = params.get("url");
    if (qUrl) {
      setSourceTab("link");
      setLinkUrl(qUrl);
    }
  }, []);

  useEffect(() => {
    return () => {
      if (extLinkTimerRef.current) {
        clearTimeout(extLinkTimerRef.current);
      }
    };
  }, []);

  async function handleTestLocalWorker() {
    setWorkerProbing(true);
    saveLocalWorkerUrl(localWorkerUrl);
    try {
      const res = await probeLocalWorker(localWorkerUrl);
      setWorkerProbe(res);
    } finally {
      setWorkerProbing(false);
    }
  }

  function updateBatchItems(updater: (prev: BatchQueueItem[]) => BatchQueueItem[]) {
    setBatchItems((prev) => {
      const next = updater(prev);
      saveBatchQueue(next);
      return next;
    });
  }

  async function handleStartBatchQueue() {
    if (batchRunning) return;
    setBatchRunning(true);
    setBatchPaused(false);
    batchPausedRef.current = false;
    batchCancelledRef.current = false;
    const presetSnapshot = {
      mode,
      lang,
      aiProvider,
      voiceId,
      fontId: look.fontId,
      look,
    };

    try {
      await runBatchQueueSequential({
        getItems: () => batchItemsRef.current,
        updateItem: (id, patch) => {
          updateBatchItems((prev) =>
            prev.map((item) => (item.id === id ? { ...item, ...patch } : item)),
          );
        },
        isPaused: () => batchPausedRef.current,
        isCancelled: () => batchCancelledRef.current,
        onLog: (msg, level) => appendClientProgressLog("queue", msg, level ?? "info"),
        processItem: async (item, _idx, helpers) => {
          let preparedId: string | undefined;
          let sourceKind: "LINK" | "AUDIO" | "VIDEO" = "LINK";
          let sourceName = item.label;

          if (item.kind === "url" && item.url) {
            const linkRes = await apiFetch<{ source: { sourceId: string } }>(
              "/api/sources/link",
              {
                method: "POST",
                body: JSON.stringify({ url: item.url }),
              },
            );
            if (!linkRes.ok) {
              const err = new Error(linkRes.error.error) as Error & { code?: string };
              err.code = linkRes.error.code;
              throw err;
            }
            preparedId = linkRes.data.source.sourceId;
            sourceKind = "LINK";
          } else if (item.kind === "file") {
            const localFile = batchFileMap.get(item.id);
            if (!localFile) {
              const err = new Error(
                "Local file reference expired after reload — re-select file to retry",
              ) as Error & { code?: string };
              err.code = "FILE_EXPIRED";
              throw err;
            }
            const uploaded = await startStep1FileUpload(localFile, 60, preferAudio);
            if (!uploaded) {
              throw new Error("File upload failed.");
            }
            preparedId = uploaded.sourceId;
            sourceKind = uploaded.sourceKind === "AUDIO" ? "AUDIO" : "VIDEO";
          }

          helpers.setStatus("processing", 50);
          const jobRes = await apiFetch<{ job: JobItem }>("/api/jobs", {
            method: "POST",
            body: JSON.stringify({
              ...presetSnapshot,
              sourceKind,
              preparedSourceId: preparedId,
              sourceUrl: item.url,
              sourceName,
            }),
          });
          if (!jobRes.ok) {
            const err = new Error(jobRes.error.error) as Error & { code?: string };
            err.code = jobRes.error.code;
            throw err;
          }
          return { jobId: jobRes.data.job.id };
        },
      });
    } finally {
      setBatchRunning(false);
      setBatchPaused(false);
      await loadJobs();
    }
  }

  async function handleClearPreparedSource() {
    abortRef.current?.abort();
    if (filePreviewUrl) URL.revokeObjectURL(filePreviewUrl);
    void removeLocalVideo("draft:active");
    if (preparedSource?.sourceId) {
      void removeLocalVideo(sourceVideoKey(preparedSource.sourceId));
      await apiFetch(
        `${sourceEndpointFor(preparedSource)}/${encodeURIComponent(preparedSource.sourceId)}`,
        { method: "DELETE" },
      );
    }
    setFile(null);
    setFilePreviewUrl(null);
    setPreviewThumbUrl(null);
    setUploading(false);
    setExtracting(false);
    setProgress(null);
    setActivePath(null);
    setPreparedSource(null);
    setSourcePrep(null);
    setDubbingCues([]);
    dubbingCuesSourceRef.current = null;
    lastPrepKeyRef.current = null;
    setLinkInspect(null);
    setLinkLogs([]);
    setLinkLogsOpen(false);
    setLinkLogsCopied(false);
    setErrorText(null);
    setInfoText(null);
  }

  function handleOpenJob(job: JobItem) {
    setErrorText(null);
    setInfoText(null);
    setActiveJobId(job.id);
    setSelectedJobEventsId(job.id);
    if (
      job.mode === "MANUAL" ||
      job.mode === "SUBTITLE" ||
      job.mode === "AI" ||
      job.mode === "PRO" ||
      job.mode === "DUBBING"
    ) {
      setMode(job.mode);
    }
    if (job.lang === "my" || job.lang === "en") {
      setLang(job.lang);
    }
    if (job.voiceId) {
      setVoiceId(job.voiceId);
    }
    if (job.look && typeof job.look === "object") {
      const l = job.look as Partial<Look>;
      setLook({
        ...DEFAULT_LOOK,
        ...l,
        fbPoster: { ...DEFAULT_LOOK.fbPoster, ...(l.fbPoster ?? {}) },
        dubbingVoices: {
          ...DEFAULT_LOOK.dubbingVoices,
          ...(l.dubbingVoices ?? {}),
        },
      });
    }
    setStep(3);
    void loadEvents(job.id);
    if (job.status === "AWAITING_REVIEW") {
      void openReviewModal(job);
    } else if (job.status === "DONE") {
      setRerenderJob(job);
      setRerenderLook((job.look as Look) || DEFAULT_LOOK);
    }
    try {
      window.history.replaceState(null, "", `?job=${encodeURIComponent(job.id)}`);
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch {
      // ignore
    }
  }

  function stopVoicePreview() {
    voicePreviewAudioRef.current?.pause();
    voicePreviewAudioRef.current = null;
    setPreviewPlaying(false);
  }

  function stopCueAudioPreview() {
    cuePreviewAudioRef.current?.pause();
    cuePreviewAudioRef.current = null;
    if (cuePreviewAudioUrlRef.current) {
      URL.revokeObjectURL(cuePreviewAudioUrlRef.current);
      cuePreviewAudioUrlRef.current = null;
    }
    setCuePreviewId(null);
  }

  function stopStep3BgmPreview() {
    step3BgmAudioRef.current?.pause();
    step3BgmAudioRef.current = null;
    setStep3BgmPlaying(false);
  }

  function toggleStep3BgmPreview() {
    if (step3BgmPlaying) {
      stopStep3BgmPreview();
      return;
    }
    const preset = normalizeBgmPreset(look.bgm.preset);
    if (preset === "none") return;
    stopStep3BgmPreview();
    const audio = new Audio(`/api/bgm/preview?preset=${encodeURIComponent(preset)}`);
    audio.loop = true;
    audio.volume = Math.max(0.1, Math.min(1, look.bgm.volume || 0.25));
    audio.onended = () => setStep3BgmPlaying(false);
    audio.onerror = () => {
      setStep3BgmPlaying(false);
      setErrorText(t["studio.voicePreviewError"]);
    };
    step3BgmAudioRef.current = audio;
    setStep3BgmPlaying(true);
    void audio.play().catch(() => {
      setStep3BgmPlaying(false);
      setErrorText(t["studio.voicePreviewError"]);
    });
  }

  useEffect(() => {
    return () => {
      voicePreviewAudioRef.current?.pause();
      voicePreviewAudioRef.current = null;
      cuePreviewAudioRef.current?.pause();
      cuePreviewAudioRef.current = null;
      if (cuePreviewAudioUrlRef.current) {
        URL.revokeObjectURL(cuePreviewAudioUrlRef.current);
        cuePreviewAudioUrlRef.current = null;
      }
      step3BgmAudioRef.current?.pause();
      step3BgmAudioRef.current = null;
    };
  }, []);

  useEffect(() => {
    stopVoicePreview();
    setPreviewAudioUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
  }, [voiceId, lang, look.voiceGenre, look.speechRate]);

  async function handleLookupMovieContext() {
    const clean = sanitizeMovieTitle(movieTitle) || movieTitle.trim();
    if (!clean || movieLookupLoading) return;
    setErrorText(null);
    setMovieLookupLoading(true);
    const res = await apiFetch<{ movieContext: MovieContext }>("/api/sources/movie-context", {
      method: "POST",
      body: JSON.stringify({ title: clean, aiProvider }),
    });
    setMovieLookupLoading(false);
    if (!res.ok) {
      setErrorText(formatApiError(res.error.code, res.error.error, res.error.details));
      return;
    }
    const ctx = res.data.movieContext;
    setMovieTitle(ctx.title);
    setMovieContext(ctx);
    setLook((prev) => ({
      ...prev,
      ...(prev.voiceGenre === "auto" ? { voiceGenre: ctx.suggestedTone } : {}),
      ...(prev.bgm.preset === "none" && ctx.suggestedBgm !== "none"
        ? { bgm: { ...prev.bgm, preset: ctx.suggestedBgm } }
        : {}),
      fbPoster: {
        ...prev.fbPoster,
        titleTag:
          !prev.fbPoster.titleTag.trim() || prev.fbPoster.titleTag === "Movie Recap (2026)"
            ? ctx.title
            : prev.fbPoster.titleTag,
      },
    }));

    void apiFetch<{ titleTag?: string; hookLine1?: string; hookLine2?: string }>(
      "/api/studio/hooks",
      {
        method: "POST",
        body: JSON.stringify({
          title: ctx.title,
          movieContext: ctx,
          lang,
          variation: 0,
        }),
      },
    ).then((hookRes) => {
      if (!hookRes.ok) return;
      setLook((prev) => {
        const curTitle = prev.fbPoster.titleTag;
        const curHook1 = prev.fbPoster.hookLine1;
        const curHook2 = prev.fbPoster.hookLine2;
        const genericHook1 =
          !curHook1.trim() ||
          curHook1 === "YOU WON'T EXPECT THIS ENDING" ||
          curHook1 === "မထင်မှတ်ထားတဲ့ ဇာတ်သိမ်းပိုင်း";
        return {
          ...prev,
          fbPoster: {
            ...prev.fbPoster,
            titleTag:
              !curTitle.trim() || curTitle === "Movie Recap (2026)"
                ? hookRes.data.titleTag || ctx.title
                : curTitle,
            hookLine1: genericHook1 ? hookRes.data.hookLine1 || curHook1 : curHook1,
            hookLine2: !curHook2.trim() ? hookRes.data.hookLine2 || curHook2 : curHook2,
          },
        };
      });
    });
  }

  function clearReviewAudioDuration(cueId: string) {
    const durationKey = cueId.replace(/:regen$/, "");
    setReviewAudioDurations((prev) => {
      if (!(durationKey in prev)) return prev;
      const next = { ...prev };
      delete next[durationKey];
      return next;
    });
  }

  async function handlePlayCueAudio(
    cueId: string,
    rawText: string,
    overrideVoiceId?: string,
    voiceOffsets?: { pitchOffset?: number; rateOffset?: number },
    partSpeechRate?: number,
  ) {
    if (cuePreviewId === cueId) {
      stopCueAudioPreview();
      return;
    }
    const lineText = clampCuePreviewText(rawText, VOICE_CUE_MAX_CHARS);
    if (!lineText) return;
    const candidateVoice =
      overrideVoiceId && overrideVoiceId !== "none"
        ? overrideVoiceId
        : reviewVoiceId && reviewVoiceId !== "none"
          ? reviewVoiceId
          : voiceId && voiceId !== "none"
            ? voiceId
            : reviewVoices[0]?.id ?? voices[0]?.id ?? "my-nilar";

    stopVoicePreview();
    stopCueAudioPreview();
    setErrorText(null);
    setCuePreviewLoadingId(cueId);
    try {
      const csrf = await ensureCsrfToken();
      const result = await requestVoicePreviewBlob({
        csrfToken: csrf,
        payload: {
          voiceId: candidateVoice,
          lang: reviewJob?.lang === "en" || reviewJob?.lang === "my" ? reviewJob.lang : lang,
          text: lineText,
          voiceGenre: look.voiceGenre ?? "auto",
          speechRate: partSpeechRate ?? (reviewSpeechRate || look.speechRate || 1),
          rateOffset: voiceOffsets?.rateOffset,
          pitchOffset: voiceOffsets?.pitchOffset,
          movieTone: reviewMovieContext?.suggestedTone ?? movieContext?.suggestedTone,
        },
      });
      if (!result.ok) {
        setErrorText(formatApiError(result.code, result.error));
        return;
      }
      const url = URL.createObjectURL(result.blob);
      cuePreviewAudioUrlRef.current = url;
      const audio = new Audio(url);
      const durationKey = cueId.replace(/:regen$/, "");
      audio.onloadedmetadata = () => {
        if (Number.isFinite(audio.duration) && audio.duration > 0) {
          setReviewAudioDurations((prev) => ({ ...prev, [durationKey]: audio.duration }));
        }
      };
      audio.onended = () => setCuePreviewId(null);
      audio.onerror = () => {
        setCuePreviewId(null);
        setErrorText(t["studio.voicePreviewError"]);
      };
      cuePreviewAudioRef.current = audio;
      setCuePreviewId(cueId);
      await audio.play().catch(() => {
        setCuePreviewId(null);
        setErrorText(t["studio.voicePreviewError"]);
      });
    } catch {
      setErrorText(t["studio.voicePreviewError"]);
    } finally {
      setCuePreviewLoadingId(null);
    }
  }

  function handlePreviewCastSlot(slot: CastVoiceSlot) {
    const previewLang = reviewJob?.lang === "en" || reviewJob?.lang === "my" ? reviewJob.lang : lang;
    const sample = previewLang === "my"
      ? "မင်္ဂလာပါ၊ ကျွန်တော်တို့ ဇာတ်လမ်းရဲ့ အမှန်တရားကို အတူရှာဖွေကြရအောင်။"
      : "Hello, let us uncover the truth behind this story together.";
    void handlePlayCueAudio(`cast-${slot.id}`, sample, castVoiceModelForLanguage(slot, previewLang), {
      pitchOffset: slot.pitchOffset,
      rateOffset: slot.rateOffset,
    });
  }

  function handlePreviewDubbingLine(cue: DubbingCue, slot: CastVoiceSlot) {
    const previewLang = reviewJob?.lang === "en" || reviewJob?.lang === "my" ? reviewJob.lang : lang;
    void handlePlayCueAudio(`dub-line-${cue.index}`, cue.translatedText, castVoiceModelForLanguage(slot, previewLang), {
      pitchOffset: slot.pitchOffset,
      rateOffset: slot.rateOffset,
    }, reviewPartSpeechRates[String(cue.index)] ?? (reviewSpeechRate || look.speechRate || 1));
  }

  async function handlePreviewVoice(overrideVoiceId?: string, providerOverride?: "elevenlabs") {
    if (previewPlaying && !overrideVoiceId) {
      stopVoicePreview();
      return;
    }
    const targetVoiceId = overrideVoiceId ?? voiceId;
    if (!targetVoiceId || targetVoiceId === "none") return;
    stopVoicePreview();
    setErrorText(null);
    setPreviewLoading(true);
    try {
      const csrf = await ensureCsrfToken();
      const res = await fetch("/api/voices/preview", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-CSRF-Token": csrf,
        },
        body: JSON.stringify({
          voiceId: targetVoiceId,
          ...(providerOverride ? {
            provider: providerOverride,
            voiceIdOverride: overrideVoiceId,
            modelId: lang === "my" ? "eleven_v3" : "eleven_multilingual_v2",
          } : {}),
          lang,
          voiceGenre: look.voiceGenre ?? "auto",
          speechRate: look.speechRate ?? 1,
          movieTone: movieContext?.suggestedTone,
        }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => null)) as { code?: string; error?: string } | null;
        setErrorText(formatApiError(err?.code ?? "TTS_FAILED", err?.error ?? t.errors.TTS_FAILED));
        return;
      }
      const blob = await res.blob();
      if (previewAudioUrl) URL.revokeObjectURL(previewAudioUrl);
      const url = URL.createObjectURL(blob);
      setPreviewAudioUrl(url);
      const audio = new Audio(url);
      audio.onended = () => setPreviewPlaying(false);
      audio.onerror = () => {
        setPreviewPlaying(false);
        setErrorText(t["studio.voicePreviewError"]);
      };
      voicePreviewAudioRef.current = audio;
      setPreviewPlaying(true);
      await audio.play().catch(() => {
        setPreviewPlaying(false);
        setErrorText(t["studio.voicePreviewError"]);
      });
    } catch {
      setErrorText(t["studio.voicePreviewError"]);
    } finally {
      setPreviewLoading(false);
    }
  }

  async function handleSaveDefaults() {
    setErrorText(null);
    setInfoText(null);
    const res = await apiFetch("/api/me/preferences", {
      method: "PUT",
      body: JSON.stringify({
        font: look.fontId,
        voice: voiceId === "none" ? undefined : voiceId,
        quality: look.quality,
        aiProvider,
        preferAudio,
        look,
      }),
    });
    if (!res.ok) {
      setErrorText(formatApiError(res.error.code, res.error.error));
      return;
    }
    setInfoText(t["studio.defaultsSaved"]);
  }

  async function ensureStudioSubmitAccess(): Promise<boolean> {
    if (accountMode === "byok") {
      const configured = hasPrimaryAiByokKey(readLocalByokKeys());
      setHasPrimaryByokKey(configured);
      if (!configured) {
        setByokDrawerOpen(true);
        setErrorText(t["studio.access.keysRequired"]);
      }
      return configured;
    }
    const latest = await apiFetch<{ wallet: WalletSnapshot | null }>("/api/auth/me");
    if (latest.ok && latest.data.wallet) setWallet(latest.data.wallet);
    const currentWallet = latest.ok ? latest.data.wallet : wallet;
    const allowed = Boolean(currentWallet?.unlimited || (currentWallet && currentWallet.credits >= 1));
    if (!allowed) {
      setErrorText(t["studio.access.creditsRequired"]);
      setAccountMode("credits");
    }
    return allowed;
  }

  async function submitPreparedJob(src: PreparedSource) {
    if (!(await ensureStudioSubmitAccess())) return;
    setErrorText(null);
    setInfoText(null);
    setPipelinePanelError(null);
    setSubmitting(true);
    activeStartMsRef.current = Date.now();
    setActiveElapsedSec(0);
    setClientProgressLogs([
      {
        id: `init-${Date.now()}`,
        at: new Date().toISOString(),
        stage: "upload",
        level: "info",
        message: "Submitting media job to pipeline…",
      },
    ]);
    const resolvedVoice =
      mode === "DUBBING"
        ? look.dubbingVoices.maleVoiceId
        : mode === "AI" || mode === "PRO"
          ? voiceId
          : mode === "MANUAL" && voiceId && voiceId !== "none"
            ? voiceId
            : undefined;

    const cleanName = src.title
      ? src.kind === "UPLOAD"
        ? src.title
        : `${src.title}.mp4`
      : src.url || undefined;

    const retainedLocalFile =
      src.kind === "UPLOAD"
        ? file ?? (await getLocalVideoFileForSource(src.sourceId))
        : null;
    const hasLocalBrowserFile = Boolean(retainedLocalFile);

    const cleanLexicon = sanitizeBurmeseLexiconRules(burmeseLexicon);
    const localKeys = accountMode === "byok" || mode === "MANUAL" ? readLocalByokKeys() : undefined;
    appendClientProgressLog("submit", `POST /api/jobs request payload summary: ${JSON.stringify({ mode, sourceKind: src.sourceKind === "AUDIO" ? "AUDIO" : "VIDEO", preparedSourceId: src.sourceId, sourceBytes: src.bytes, hasLocalBrowserFile, preferServer: renderOverride === "server", lang, aiProvider, sourceSeconds: src.durationSeconds ?? probedDuration })}`);
    const res = await apiFetch<{ job: JobItem }>("/api/jobs", {
      method: "POST",
      body: JSON.stringify({
        mode,
        accountMode,
        sourceKind: src.sourceKind === "AUDIO" ? "AUDIO" : "VIDEO",
        preparedSourceId: src.sourceId,
        hasLocalBrowserFile,
        ...(renderOverride === "server" ? { preferServer: true } : {}),
        ...(cleanLexicon.length > 0 ? { burmeseLexicon: cleanLexicon } : {}),
        ...(parsedKeepNames.length > 0 ? { keepNames: parsedKeepNames } : {}),
        ...(localKeys ? { localByokKeys: localKeys } : {}),
        sourceUrl: src.url || undefined,
        sourceName: cleanName,
        sourceSeconds: src.durationSeconds ?? probedDuration,
        lang,
        narrativePov,
        aiProvider,
        voiceId: resolvedVoice,
        fontId: look.fontId,
        look: { ...look, narrativePov },
        ...(mode === "DUBBING" ? { dubbingVoices: look.dubbingVoices } : {}),
        ...(mode === "DUBBING" && dubbingCues.length > 0 ? { dubbingCues } : {}),
        ...(movieTitle.trim() ? { movieTitle: movieTitle.trim() } : {}),
        ...(movieContext ? { movieContext } : {}),
      }),
    });
    appendClientProgressLog(
      res.ok ? "submit" : "submit-error",
      res.ok
        ? `HTTP ${res.status} · jobId=${res.data.job.id} · mode=${res.data.job.mode} · stage=${res.data.job.stage ?? "queued"}`
        : `HTTP ${res.status} · error=${res.error.code}: ${res.error.error}`,
      res.ok ? "ok" : "error",
    );
    setSubmitting(false);

    if (!res.ok) {
      if (res.status === 0) {
        const check = await apiFetch<{ items: JobItem[] }>("/api/jobs?limit=20");
        const createdAfter = (activeStartMsRef.current ?? Date.now()) - 30_000;
        const existing = check.ok
          ? check.data.items.find((job) =>
              (job.sourceName === cleanName || job.sourceUrl === src.url) &&
              Date.parse(job.createdAt) >= createdAfter,
            )
          : undefined;
        if (existing) {
          setActiveJobId(existing.id);
          setSelectedJobEventsId(existing.id);
          appendClientProgressLog("probe", `Job ${existing.id} was created; reconnecting to its progress…`, "ok");
          await loadJobs();
          await loadEvents(existing.id);
          return;
        }
        setErrorText("The connection closed before the job could be confirmed. Your prepared source is safe; please retry starting the pipeline.");
        appendClientProgressLog("error", "Connection lost while starting the job. Retry is safe because no matching job was found.", "error");
        return;
      }
      if (isMissingSourceNotFound(res)) {
        recoverFromStaleDraftSource(src.sourceId);
        return;
      }
      const formatted = formatApiError(res.error.code, res.error.error, res.error.details);
      const diag = `HTTP ${res.status} (${res.error.code}): ${formatted}`;
      setErrorText(diag);
      setPipelinePanelError({
        status: res.status,
        code: res.error.code,
        message: diag,
      });
      appendClientProgressLog("error", `${diag}\nServer error payload: ${JSON.stringify(res.error)}`, "error");
      return;
    }

    if (hasLocalBrowserFile) {
      await bindLocalVideoToJob(src.sourceId, res.data.job.id, retainedLocalFile);
    }
    void removeLocalVideo("draft:active");
    void removeLocalVideo(sourceVideoKey(src.sourceId));

    if (filePreviewUrl) URL.revokeObjectURL(filePreviewUrl);
    setFile(null);
    setFilePreviewUrl(null);
    setProgress(null);
    setActivePath(null);
    setLinkUrl("");
    setLinkInspect(null);
    setPreparedSource(null);
    setSourcePrep(null);
    setDubbingCues([]);
    dubbingCuesSourceRef.current = null;
    lastPrepKeyRef.current = null;
    appendClientProgressLog("submit", `POST /api/jobs succeeded: jobId=${res.data.job.id}, status=${res.data.job.status}.`, "ok");
    setActiveJobId(res.data.job.id);
    setSelectedJobEventsId(res.data.job.id);
    appendClientProgressLog("probe", `Job ${res.data.job.id} queued — polling live telemetry…`, "ok");
    await loadJobs();
    await loadEvents(res.data.job.id);
    window.dispatchEvent(new Event("alice-auth-change"));
  }

  async function handleStart() {
    if (preparedSource?.status === "READY") {
      await submitPreparedJob(preparedSource);
      return;
    }
    if (file) {
      activeStartMsRef.current = Date.now();
      setActiveElapsedSec(0);
      setClientProgressLogs([
        {
          id: `upl-${Date.now()}`,
          at: new Date().toISOString(),
          stage: "upload",
          level: "info",
          message: `Uploading ${file.name}…`,
        },
      ]);
      const done = await startStep1FileUpload(
        file,
        probedDuration,
        preferAudio,
      );
      if (done?.status === "READY") {
        await submitPreparedJob({ ...done, errorCode: null, errorMessage: null });
      }
      return;
    }
    await handleSubmitLink();
  }

  function handleAddLexiconRule() {
    const from = lexiconFrom.trim();
    if (!from) return;
    setBurmeseLexicon((prev) =>
      sanitizeBurmeseLexiconRules([...prev, { from, to: lexiconTo.trim() }]),
    );
    setLexiconFrom("");
    setLexiconTo("");
  }

  function handleRemoveLexiconRule(idx: number) {
    setBurmeseLexicon((prev) => prev.filter((_, i) => i !== idx));
  }

  async function handleSubmitLink() {
    if (!(await ensureStudioSubmitAccess())) return;
    if (preparedSource?.status === "READY") {
      await submitPreparedJob(preparedSource);
      return;
    }
    const cleanUrl = (preparedSource?.url ?? linkUrl).trim();
    if (!cleanUrl) return;
    setErrorText(null);
    setInfoText(null);
    setPipelinePanelError(null);
    setSubmitting(true);
    activeStartMsRef.current = Date.now();
    setActiveElapsedSec(0);
    setClientProgressLogs([
      {
        id: `link-${Date.now()}`,
        at: new Date().toISOString(),
        stage: "upload",
        level: "info",
        message: "Starting link pipeline…",
      },
    ]);
    const resolvedVoice =
      mode === "DUBBING"
        ? look.dubbingVoices.maleVoiceId
        : mode === "AI" || mode === "PRO"
          ? voiceId
          : mode === "MANUAL" && voiceId && voiceId !== "none"
            ? voiceId
            : undefined;
    const cleanLexicon = sanitizeBurmeseLexiconRules(burmeseLexicon);
    const localKeys = accountMode === "byok" || mode === "MANUAL" ? readLocalByokKeys() : undefined;
    appendClientProgressLog("submit", `POST /api/jobs request payload summary: ${JSON.stringify({ mode, sourceKind: "LINK", sourceUrl: cleanUrl, sourceName: cleanUrl, lang, aiProvider, preferServer: renderOverride === "server" })}`);
    const res = await apiFetch<{ job: JobItem }>("/api/jobs", {
      method: "POST",
      body: JSON.stringify({
        mode,
        accountMode,
        sourceKind: "LINK",
        sourceUrl: cleanUrl,
        sourceName: cleanUrl,
        ...(renderOverride === "server" ? { preferServer: true } : {}),
        ...(cleanLexicon.length > 0 ? { burmeseLexicon: cleanLexicon } : {}),
        ...(parsedKeepNames.length > 0 ? { keepNames: parsedKeepNames } : {}),
        ...(localKeys ? { localByokKeys: localKeys } : {}),
        lang,
        narrativePov,
        aiProvider,
        voiceId: resolvedVoice,
        fontId: look.fontId,
        look: { ...look, narrativePov },
        ...(mode === "DUBBING" ? { dubbingVoices: look.dubbingVoices } : {}),
        ...(mode === "DUBBING" && dubbingCues.length > 0 ? { dubbingCues } : {}),
        ...(movieTitle.trim() ? { movieTitle: movieTitle.trim() } : {}),
        ...(movieContext ? { movieContext } : {}),
      }),
    });
    appendClientProgressLog(
      res.ok ? "submit" : "submit-error",
      res.ok
        ? `HTTP ${res.status} · jobId=${res.data.job.id} · mode=${res.data.job.mode} · stage=${res.data.job.stage ?? "queued"}`
        : `HTTP ${res.status} · error=${res.error.code}: ${res.error.error}`,
      res.ok ? "ok" : "error",
    );
    setSubmitting(false);

    if (!res.ok) {
      if (res.status === 0) {
        const check = await apiFetch<{ items: JobItem[] }>("/api/jobs?limit=20");
        const createdAfter = (activeStartMsRef.current ?? Date.now()) - 30_000;
        const existing = check.ok
          ? check.data.items.find((job) =>
              (job.sourceName === cleanUrl || job.sourceUrl === cleanUrl) &&
              Date.parse(job.createdAt) >= createdAfter,
            )
          : undefined;
        if (existing) {
          setActiveJobId(existing.id);
          setSelectedJobEventsId(existing.id);
          appendClientProgressLog("probe", `Job ${existing.id} was created; reconnecting to its progress…`, "ok");
          await loadJobs();
          await loadEvents(existing.id);
          return;
        }
        setErrorText("The connection closed before the job could be confirmed. Please retry starting the pipeline; no matching job was found.");
        appendClientProgressLog("error", "Connection lost while starting the job. Retry is safe because no matching job was found.", "error");
        return;
      }
      const formatted = formatApiError(res.error.code, res.error.error, res.error.details);
      const diag = `HTTP ${res.status} (${res.error.code}): ${formatted}`;
      setErrorText(diag);
      setPipelinePanelError({
        status: res.status,
        code: res.error.code,
        message: diag,
      });
      appendClientProgressLog("error", `${diag}\nServer error payload: ${JSON.stringify(res.error)}`, "error");
      return;
    }

    appendClientProgressLog("submit", `POST /api/jobs succeeded: jobId=${res.data.job.id}, status=${res.data.job.status}.`, "ok");
    setLinkUrl("");
    setLinkInspect(null);
    setPreparedSource(null);
    setActiveJobId(res.data.job.id);
    setSelectedJobEventsId(res.data.job.id);
    await loadJobs();
    await loadEvents(res.data.job.id);
    window.dispatchEvent(new Event("alice-auth-change"));
  }

  async function handleApplyRerender() {
    if (!rerenderJob) return;
    setErrorText(null);
    setRerenderBusy(true);
    const hasLocal = await hasLocalVideoFileForJob(rerenderJob.id);
    const res = await apiFetch<{ job: JobItem; async?: boolean }>(
      `/api/jobs/${encodeURIComponent(rerenderJob.id)}/rerender`,
      {
        method: "POST",
        body: JSON.stringify({
          look: rerenderLook,
          browserRerender: hasLocal,
          async: !hasLocal,
        }),
      },
    );
    setRerenderBusy(false);

    if (!res.ok) {
      setErrorText(formatApiError(res.error.code, res.error.error));
      return;
    }
    const targetId = rerenderJob.id;
    renderingJobsRef.current.delete(targetId);
    setRerenderJob(null);
    setSelectedJobEventsId(targetId);
    await loadJobs();
    await loadEvents(targetId);
  }

  async function handleRenderVideoNow(job: JobItem) {
    setErrorText(null);
    const hasLocal = await hasLocalVideoFileForJob(job.id);
    const res = await apiFetch<{ job: JobItem }>(
      `/api/jobs/${encodeURIComponent(job.id)}/rerender`,
      {
        method: "POST",
        body: JSON.stringify({
          look: (job.look as Look) || look,
          browserRerender: hasLocal,
          async: !hasLocal,
        }),
      },
    );
    if (!res.ok) {
      setErrorText(formatApiError(res.error.code, res.error.error));
      return;
    }
    renderingJobsRef.current.delete(job.id);
    setSelectedJobEventsId(job.id);
    await loadJobs();
    await loadEvents(job.id);
  }

  async function handleCancelJob(id: string) {
    if (busyJobIds[id]) return;
    setBusyJobIds((prev) => ({ ...prev, [id]: true }));
    void removeLocalVideoForJob(id);
    if (typeof localStorage !== "undefined") {
      try {
        for (let i = localStorage.length - 1; i >= 0; i -= 1) {
          const k = localStorage.key(i);
          if (k && k.startsWith("alice_upl:") && localStorage.getItem(k) === id) {
            localStorage.removeItem(k);
          }
        }
      } catch {
        // ignore storage errors
      }
    }
    try {
      await apiFetch(`/api/jobs/${encodeURIComponent(id)}/cancel`, { method: "POST" });
      await loadJobs();
      window.dispatchEvent(new Event("alice-auth-change"));
    } finally {
      setBusyJobIds((prev) => ({ ...prev, [id]: false }));
    }
  }

  async function handleDeleteJob(id: string) {
    if (busyJobIds[id]) return;
    setBusyJobIds((prev) => ({ ...prev, [id]: true }));
    setErrorText(null);
    void removeLocalVideoForJob(id);
    if (typeof localStorage !== "undefined") {
      try {
        for (let i = localStorage.length - 1; i >= 0; i -= 1) {
          const k = localStorage.key(i);
          if (k && k.startsWith("alice_upl:") && localStorage.getItem(k) === id) {
            localStorage.removeItem(k);
          }
        }
      } catch {
        // ignore storage errors
      }
    }
    try {
      const res = await apiFetch(`/api/jobs/${encodeURIComponent(id)}`, { method: "DELETE" });
      if (!res.ok) {
        setErrorText(formatApiError(res.error.code, res.error.error, res.error.details));
        return;
      }
      setJobs((prev) => prev.filter((j) => j.id !== id));
      if (selectedJobEventsId === id) setSelectedJobEventsId(null);
      window.dispatchEvent(new Event("alice-auth-change"));
    } finally {
      setBusyJobIds((prev) => ({ ...prev, [id]: false }));
    }
  }

  async function handleCleanupFailedJobs() {
    setErrorText(null);
    setCleanupBusy(true);
    const res = await apiFetch<{ deleted: number }>("/api/jobs/bulk-delete", {
      method: "POST",
      body: JSON.stringify({ cleanupFailedCancelled: true }),
    });
    setCleanupBusy(false);
    if (!res.ok) {
      setErrorText(formatApiError(res.error.code, res.error.error, res.error.details));
      return;
    }
    await loadJobs();
    window.dispatchEvent(new Event("alice-auth-change"));
  }

  async function handleRetryJob(id: string) {
    if (busyJobIds[id]) return;
    setBusyJobIds((prev) => ({ ...prev, [id]: true }));
    setErrorText(null);
    activeStartMsRef.current = Date.now();
    setActiveElapsedSec(0);
    setClientProgressLogs([
      {
        id: `retry-${Date.now()}`,
        at: new Date().toISOString(),
        stage: "probe",
        level: "info",
        message: `Retrying job ${id}…`,
      },
    ]);
    try {
      const res = await apiFetch<{ job: JobItem }>(`/api/jobs/${encodeURIComponent(id)}/retry`, {
        method: "POST",
      });
      if (!res.ok) {
        setErrorText(formatApiError(res.error.code, res.error.error, res.error.details));
      } else {
        setJobs((prev) => prev.map((item) => (item.id === id ? res.data.job : item)));
        renderingJobsRef.current.delete(id);
        setActiveJobId(id);
        setSelectedJobEventsId(id);
        await loadEvents(id);
      }
      await loadJobs();
      window.dispatchEvent(new Event("alice-auth-change"));
    } finally {
      setBusyJobIds((prev) => ({ ...prev, [id]: false }));
    }
  }

  async function handleResumeJob(job: JobItem) {
    if (busyJobIds[job.id]) return;
    setBusyJobIds((prev) => ({ ...prev, [job.id]: true }));
    setErrorText(null);
    setInfoText(null);
    activeStartMsRef.current = Date.now();
    setActiveElapsedSec(0);
    setClientProgressLogs([
      {
        id: `resume-${Date.now()}`,
        at: new Date().toISOString(),
        stage: job.stage ?? "probe",
        level: "info",
        message: `Resuming job ${job.id} from saved checkpoint…`,
      },
    ]);
    try {
      const payload =
        job.mode === "MANUAL" ? { localByokKeys: readLocalByokKeys() } : {};
      const res = await apiFetch<{
        job: JobItem;
        resumedFromStage?: string;
        reusedCheckpoints?: string[];
      }>(`/api/jobs/${encodeURIComponent(job.id)}/resume`, {
        method: "POST",
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        setErrorText(formatApiError(res.error.code, res.error.error, res.error.details));
      } else {
        setJobs((prev) => prev.map((item) => (item.id === job.id ? res.data.job : item)));
        renderingJobsRef.current.delete(job.id);
        setActiveJobId(job.id);
        setSelectedJobEventsId(job.id);
        if (res.data.resumedFromStage) {
          setInfoText(
            `${t["studio.resumingJob"]} (${res.data.resumedFromStage})`,
          );
        }
        await loadEvents(job.id);
      }
      await loadJobs();
      window.dispatchEvent(new Event("alice-auth-change"));
    } finally {
      setBusyJobIds((prev) => ({ ...prev, [job.id]: false }));
    }
  }

  async function handleForceServerRender(id: string) {
    renderingJobsRef.current.add(id);
    const res = await apiFetch<{ ok: boolean }>(`/api/jobs/${encodeURIComponent(id)}/render/fallback`, {
      method: "POST",
      body: JSON.stringify({ reason: "USER_REQUESTED_SERVER", failedPath: "unknown" }),
    });
    if (!res.ok) {
      setErrorText(formatApiError(res.error.code, res.error.error, res.error.details));
    }
    await loadJobs();
    await loadEvents(id);
  }

  async function handleDownloadArtifact(
    id: string,
    kind: "srt" | "video" | "thumb" | "postkit" | "part" | "narration",
    part?: number,
  ) {
    const query =
      kind === "part" && part
        ? `kind=part&part=${encodeURIComponent(String(part))}`
        : `kind=${kind}`;
    const res = await apiFetch<{ url: string }>(
      `/api/jobs/${encodeURIComponent(id)}/download-url?${query}`,
    );
    if (!res.ok) {
      setErrorText(formatApiError(res.error.code, res.error.error, res.error.details));
      return;
    }
    window.location.assign(res.data.url);
  }

  async function handleOpenPostKit(id: string) {
    setPostKitJobId(id);
    setPostKitLoading(true);
    setPostKitData(null);
    const urlRes = await apiFetch<{ url: string }>(
      `/api/jobs/${encodeURIComponent(id)}/download-url?kind=postkit`,
    );
    if (!urlRes.ok) {
      setPostKitLoading(false);
      setErrorText(formatApiError(urlRes.error.code, urlRes.error.error, urlRes.error.details));
      return;
    }
    try {
      const resp = await fetch(urlRes.data.url);
      if (resp.ok) {
        const parsed = (await resp.json()) as {
          titles?: string[];
          captions?: string[];
          hashtags?: string[];
          description?: string;
          title?: string;
          hook?: string;
        };
        setPostKitData(parsed);
      }
    } catch {
      setErrorText("Failed to load PostKit");
    } finally {
      setPostKitLoading(false);
    }
  }

  async function toggleEvents(id: string) {
    if (selectedJobEventsId === id) {
      setSelectedJobEventsId(null);
      return;
    }
    setSelectedJobEventsId(id);
    await loadEvents(id);
  }

  const stepsMeta = [
    { num: 1 as const, label: t["studio.wizardStep1"], icon: IconFilm },
    { num: 2 as const, label: t["studio.wizardStep2"], icon: IconSparkles },
    { num: 3 as const, label: t["studio.wizardStep3"], icon: IconPlay },
  ];

  const modeIcons = {
    MANUAL: IconKey,
    SUBTITLE: IconLayers,
    AI: IconSparkles,
    PRO: IconFilm,
    DUBBING: IconMic,
  } as const;

  const activeJob = useMemo(
    () => (activeJobId ? jobs.find((j) => j.id === activeJobId) ?? null : null),
    [jobs, activeJobId],
  );

  const trackedProgressJob = useMemo(
    () => activeJob ?? jobs.find((j) => ACTIVE_POLL_STATUSES.has(j.status)) ?? null,
    [activeJob, jobs],
  );

  const mergedPanelLogs = useMemo<PipelineLogLine[]>(() => {
    const serverEvents = trackedProgressJob
      ? (eventsByJob[trackedProgressJob.id] ?? []).map((ev): PipelineLogLine => ({
          id: ev.id,
          at: ev.at,
          stage: ev.stage ?? ev.status ?? "job",
          level:
            ev.level === "error"
              ? "error"
              : ev.level === "warn"
                ? "warn"
                : ev.level === "ok"
                  ? "ok"
                  : "info",
          message: ev.message ?? ev.status ?? "Processing…",
        }))
      : [];
    const combined = [...serverEvents, ...clientProgressLogs];
    combined.sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime());
    return combined;
  }, [clientProgressLogs, eventsByJob, trackedProgressJob]);

  const showPipelineProgressPanel = Boolean(
    step === 3 || submitting || uploading || extracting || trackedProgressJob || pipelinePanelError,
  );

  const persistentPreviewUrl = useMemo(() => {
    if (filePreviewUrl) return filePreviewUrl;
    if (preparedSource?.status === "READY") {
      const route = preparedSource.kind === "UPLOAD" ? "upload" : "link";
      return `/api/sources/${route}/${encodeURIComponent(preparedSource.sourceId)}?preview=1`;
    }
    if (
      activeJob &&
      activeJob.sourceKind !== "LINK" &&
      activeJob.status !== "AWAITING_VIDEO" &&
      activeJob.status !== "EXPIRED"
    ) {
      return `/api/jobs/${encodeURIComponent(activeJob.id)}/source?preview=1`;
    }
    return null;
  }, [
    activeJob,
    filePreviewUrl,
    preparedSource?.kind,
    preparedSource?.sourceId,
    preparedSource?.status,
  ]);

  const persistentPreviewTitle =
    file?.name ??
    preparedSource?.title ??
    preparedSource?.url ??
    activeJob?.sourceName ??
    (linkUrl.trim() || null);

  const displayUploadPct = useMemo(() => {
    if (progress) return progress.percent;
    if (preparedSource?.kind === "UPLOAD" && preparedSource.totalBytes) {
      return Math.min(
        100,
        Math.round(((preparedSource.receivedBytes ?? 0) / preparedSource.totalBytes) * 100),
      );
    }
    return 0;
  }, [progress, preparedSource]);

  const step5Mismatch = useMemo(() => {
    const srcSec = sourcePrep?.durationSeconds ?? preparedSource?.durationSeconds ?? probedDuration;
    const rawNarrSec = sourcePrep?.estimatedNarrationSeconds ?? null;
    if (!srcSec || !rawNarrSec || mode === "PRO" || mode === "SUBTITLE" || mode === "DUBBING") {
      return null;
    }
    const prosody = resolveVoiceProsody({
      voiceGenre: look.voiceGenre,
      speechRate: look.speechRate,
      movieTone: movieContext?.suggestedTone,
      preserveExactRate: look.durationFitMode === "speed_up",
      lang,
      voiceId,
    });
    const scaledNarrSec = Number((rawNarrSec / Math.max(0.5, prosody.effectiveRate)).toFixed(2));
    return analyzeDurationMismatch({
      sourceDurationSec: srcSec,
      narrationDurationSec: scaledNarrSec,
      currentSpeechRate: prosody.effectiveRate,
      lang,
    });
  }, [
    lang,
    look.durationFitMode,
    look.speechRate,
    look.voiceGenre,
    mode,
    movieContext?.suggestedTone,
    preparedSource?.durationSeconds,
    probedDuration,
    sourcePrep?.durationSeconds,
    sourcePrep?.estimatedNarrationSeconds,
    voiceId,
  ]);

  const prepPct = sourcePrep
    ? sourcePrep.status === "READY"
      ? 100
      : Math.max(
          0,
          Math.min(
            99,
            sourcePrep.progressPct ?? Math.round((sourcePrep.completedStages.length / 5) * 100),
          ),
        )
    : 0;
  const prepEtaInfo = sourcePrep
    ? computePipelineEta({
        progressPct: prepPct,
        elapsedSec: step2PrepElapsedSec,
        sourceSeconds: sourcePrep.durationSeconds ?? preparedSource?.durationSeconds,
        status:
          sourcePrep.status === "READY"
            ? "DONE"
            : sourcePrep.status === "FAILED"
              ? "FAILED"
              : "RUNNING",
      })
    : null;

  const prepStatusBanner =
    preparedSource?.status === "READY" && sourcePrep ? (
      <div className="studio-subcard space-y-2.5 border-white/15 p-3.5 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            {sourcePrep.status === "RUNNING" ? (
              <IconSparkles className="h-4 w-4 animate-spin text-[var(--alice-link)]" />
            ) : sourcePrep.status === "FAILED" ? (
              <IconAlert className="h-4 w-4 text-[var(--alice-link)]" />
            ) : (
              <IconCheck className="h-4 w-4 text-[var(--alice-link)]" />
            )}
            <span className="font-medium text-brand-foreground">
              {sourcePrep.status === "RUNNING"
                ? translate(locale, "studio.prepRunning", {
                    stage: translate(locale, `studio.stage.${sourcePrep.stage}`).startsWith("studio.stage.")
                      ? sourcePrep.stage
                      : translate(locale, `studio.stage.${sourcePrep.stage}`),
                  })
                : sourcePrep.status === "FAILED"
                  ? translate(locale, "studio.prepFailed", { stage: sourcePrep.stage })
                  : sourcePrep.lineCount > 0
                    ? translate(locale, "studio.prepReady", { count: sourcePrep.lineCount })
                    : t["studio.prepAudioReady"]}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span
              data-testid="step2-prep-elapsed"
              className="rounded-md border border-white/15 bg-black/35 px-2 py-0.5 text-[11px] tabular-nums text-brand-muted"
            >
              {t["studio.step1ElapsedLabel"]} {formatClockMmSs(step2PrepElapsedSec)}
            </span>
            {prepEtaInfo ? (
              <span
                data-testid="step2-prep-eta"
                className="rounded-md border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-2 py-0.5 text-[11px] tabular-nums text-[var(--alice-link)]"
              >
                {prepEtaInfo.statusKind === "done"
                  ? t["studio.progressEtaDone"]
                  : prepEtaInfo.statusKind === "error"
                    ? `${t["studio.step1EtaLabel"]} --:--`
                    : prepEtaInfo.statusKind === "starting"
                      ? translate(locale, "studio.prepRunning", {
                          stage: translate(locale, `studio.stage.${sourcePrep.stage}`).startsWith("studio.stage.")
                            ? sourcePrep.stage
                            : translate(locale, `studio.stage.${sourcePrep.stage}`),
                        })
                      : `${t["studio.step1EtaLabel"]} ~Est. ${prepEtaInfo.formattedMmSs}`}
              </span>
            ) : null}
            <span
              data-testid="step2-prep-pct"
              className="rounded-md border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-2 py-0.5 text-[11px] font-semibold tabular-nums text-brand-foreground"
            >
              {prepPct}%
            </span>
            {mode === "PRO" && typeof sourcePrep.clipCount === "number" && sourcePrep.clipCount > 0 ? (
              <span className="rounded-full border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-2.5 py-0.5 text-[11px] font-medium text-[var(--alice-link)]">
                {translate(locale, "studio.proClipCount", { count: sourcePrep.clipCount })}
              </span>
            ) : null}
            {sourcePrep.hasSrt ? (
              <a
                href={`/api/sources/${encodeURIComponent(preparedSource.sourceId)}/prepare?download=srt`}
                className="studio-btn-secondary !px-2.5 !py-1 !text-[11px]"
              >
                <IconDownload className="h-3.5 w-3.5 text-[var(--alice-link)]" />
                {t["studio.prepDownloadSrt"]}
              </a>
            ) : null}
            {sourcePrep.status === "FAILED" ? (
              <button
                type="button"
                onClick={() =>
                  void triggerSourcePrep(preparedSource.sourceId, mode, lang, true, movieTitle, aiProvider)
                }
                className="studio-btn-primary !px-2.5 !py-1 !text-[11px]"
              >
                {t["studio.prepResumeBtn"]}
              </button>
            ) : null}
          </div>
        </div>
        <div
          role="progressbar"
          data-testid="step2-prep-progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={prepPct}
          aria-label={t["studio.prepProgressLabel"]}
          className="h-2 overflow-hidden rounded-full bg-white/10"
        >
          <div
            className={`h-full rounded-full transition-all duration-300 ${
              sourcePrep.status === "FAILED"
                ? "bg-gradient-to-r from-rose-600 to-rose-400"
                : sourcePrep.status === "READY"
                  ? "bg-gradient-to-r from-emerald-500 to-teal-400"
                  : "bg-gradient-to-r from-rose-500 via-fuchsia-500 to-sky-400"
            }`}
            style={{ width: `${Math.max(prepPct, sourcePrep.status === "READY" ? 100 : 2)}%` }}
          />
        </div>
        {sourcePrep.completedStages.length > 0 ? (
          <div className="flex flex-wrap gap-1.5 text-[10px]">
            {sourcePrep.completedStages.map((st) => (
              <span
                key={st}
                className="rounded-full border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-2 py-0.5 text-[var(--alice-link)]"
              >
                ✓ {st}
              </span>
            ))}
          </div>
        ) : null}
        {sourcePrep.providerNote ? (
          <p className="text-[11px] text-[var(--alice-link)]">{sourcePrep.providerNote}</p>
        ) : null}
        {sourcePrep.status === "FAILED" && sourcePrep.errorMessage ? (
          <p className="text-[11px] text-[var(--alice-link)]">{sourcePrep.errorMessage}</p>
        ) : null}
      </div>
    ) : null;

  const accountPlanPanel = (
    <section className="studio-card space-y-3 border-[var(--alice-primary)]/40 p-4" aria-label={t["studio.access.title"]}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-brand-foreground">{t["studio.access.title"]}</h2>
          <p className="mt-1 text-xs text-brand-muted">
            {accountMode === "byok" ? t["studio.access.freeDesc"] : t["studio.access.paidDesc"]}
          </p>
        </div>
        {accountMode === "credits" ? (
          <span className="rounded-full border border-white/15 bg-black/25 px-2.5 py-1 text-[11px] text-brand-muted">
            {t["studio.access.balance"]}: {wallet?.unlimited ? "∞" : wallet?.credits ?? "—"}
          </span>
        ) : (
          <span className={`rounded-full border px-2.5 py-1 text-[11px] ${hasPrimaryByokKey ? "border-emerald-500/40 bg-emerald-500/10 text-brand-foreground" : "border-[var(--alice-accent)]/55 bg-[var(--alice-accent)]/15 text-brand-foreground"}`}>
            {hasPrimaryByokKey ? t["studio.access.keysReady"] : t["studio.access.keysRequired"]}
          </span>
        )}
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <button type="button" aria-pressed={accountMode === "byok"} onClick={() => { setAccountMode("byok"); if (!hasPrimaryByokKey) setByokDrawerOpen(true); }} className={`rounded-xl border p-3 text-left text-xs transition ${accountMode === "byok" ? "border-[var(--alice-primary)] bg-[var(--alice-primary)]/10" : "border-white/10 bg-black/15 hover:border-white/25"}`}>
          <span className="block font-semibold text-brand-foreground">{t["studio.access.freeTitle"]}</span>
          <span className="mt-1 block text-brand-muted">{t["studio.access.freeDesc"]}</span>
        </button>
        <button type="button" aria-pressed={accountMode === "credits"} onClick={() => setAccountMode("credits")} className={`rounded-xl border p-3 text-left text-xs transition ${accountMode === "credits" ? "border-[var(--alice-primary)] bg-[var(--alice-primary)]/10" : "border-white/10 bg-black/15 hover:border-white/25"}`}>
          <span className="block font-semibold text-brand-foreground">{t["studio.access.paidTitle"]}</span>
          <span className="mt-1 block text-brand-muted">{t["studio.access.paidDesc"]}</span>
        </button>
      </div>
      {!studioAccess.allowed ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--alice-accent)]/55 bg-[var(--alice-accent)]/15 p-3 text-xs text-brand-foreground">
          <span>{studioAccess.reason === "keys_required" ? t["studio.access.keysRequired"] : t["studio.access.creditsRequired"]}</span>
          {studioAccess.reason === "keys_required" ? (
            <button type="button" onClick={() => setByokDrawerOpen(true)} className="studio-btn-primary !px-3 !py-1.5 !text-xs"><IconKey className="h-3.5 w-3.5" />{t["studio.access.keysSetup"]}</button>
          ) : (
            <a href="/plans" className="studio-btn-primary !px-3 !py-1.5 !text-xs">{t["studio.access.topUp"]}</a>
          )}
        </div>
      ) : null}
      {accountMode === "byok" ? <a href="/manual" className="inline-flex text-xs text-brand-muted underline decoration-white/30 underline-offset-4 hover:text-brand-foreground">{t["studio.access.manualLink"]}</a> : null}
    </section>
  );

  return (
    <div className="studio-workbench-root space-y-5 pt-4 sm:space-y-8 sm:pt-6">
      {accountPlanPanel}
      {!studioAccess.allowed && accountMode === "byok" ? (
        <ByokLocalDrawer
          locale={locale}
          open={byokDrawerOpen || !hasPrimaryByokKey}
          onToggle={() => setByokDrawerOpen((v) => !v)}
          onKeysChange={(keys) => setHasPrimaryByokKey(hasPrimaryAiByokKey(keys))}
        />
      ) : null}
      <div hidden={!studioAccess.allowed} inert={!studioAccess.allowed} aria-hidden={!studioAccess.allowed}>
      {isInAppBrowser ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--alice-accent)]/55 bg-[var(--alice-accent)]/20 px-4 py-2.5 text-xs text-[var(--alice-link)]">
          <span className="flex items-center gap-2">
            <IconAlert className="h-4 w-4 text-[var(--alice-link)]" />
            {t["inapp.notice"]}
          </span>
          <button
            type="button"
            onClick={() => void navigator.clipboard?.writeText(window.location.href)}
            className="rounded-lg border border-[var(--alice-accent)]/55 px-2.5 py-1 text-xs hover:bg-[var(--alice-accent)]/20"
          >
            {t["common.copy"]}
          </button>
        </div>
      ) : null}

      <header className="studio-workbench-actionbar">
        <div className="min-w-0">
          <h1 className="truncate text-base font-semibold text-brand-foreground">{persistentPreviewTitle || t["studio.title"]}</h1>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-brand-muted">
            <span className="studio-workbench-engine">{isLocalHost ? "Local PC" : "Cloud Audio Fast-Path"}</span>
            {uploading || extracting ? <span>{extracting ? "Extracting 16 kHz audio…" : `${displayUploadPct}% uploaded`}</span> : null}
          </div>
        </div>
        <span className="rounded-full border border-white/10 bg-black/20 px-2.5 py-1 text-[11px] text-brand-muted">
          {mode === "MANUAL" ? t["studio.modeManualNotice"] : t[`studio.modeTitle.${mode}`]}
        </span>
        <button type="button" data-testid="studio-quick-modes-trigger" onClick={() => setQuickModesOpen(true)} className="studio-btn-secondary !px-3 !py-2 !text-xs"><IconSparkles className="h-3.5 w-3.5" />{t["quickModes.navLabel"]}</button>
        <button type="button" className="studio-btn-primary !px-4 !py-2 !text-xs" disabled={submitting || uploading || extracting || (!file && !linkUrl.trim() && preparedSource?.status !== "READY" && activeJob?.status !== "DONE")} onClick={() => {
          if (activeJob?.status === "DONE") {
            if (activeJob.hasVideo) void handleDownloadArtifact(activeJob.id, "video");
            else document.getElementById("studio-jobs")?.scrollIntoView({ behavior: "smooth", block: "start" });
          } else { setStep(2); void handleStart(); }
        }}>{activeJob?.status === "DONE" ? "Download Outputs" : submitting ? t["studio.startingPipeline"] : t["studio.startProcessing"]}</button>
      </header>

      <section className="studio-workbench-inspector studio-card min-w-0 space-y-4 p-3.5 sm:space-y-6 sm:p-5 lg:p-7">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-brand-foreground">{t["studio.title"]}</h1>
            <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-brand-muted">
              <span>{t["studio.cloudFirstTagline"]}</span>
              {draftRestored ? (
                <>
                  <span className="rounded-full border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-2 py-0.5 text-[10px] text-[var(--alice-link)]">
                    Draft auto-saved
                  </span>
                  <button
                    type="button"
                    onClick={handleResetDraft}
                    className="rounded-full border border-white/15 bg-white/5 px-2 py-0.5 text-[10px] text-brand-muted hover:border-[var(--alice-primary)]/40 hover:text-brand-foreground"
                  >
                    {t["studio.newDraftBtn"]}
                  </button>
                </>
              ) : null}
            </div>
          </div>
          {wallet ? (
            <a
              href="/wallet"
              className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-black/40 px-3.5 py-1.5 text-xs text-brand-muted hover:border-[var(--alice-primary)]/40"
            >
              <span>{t["credit.balance"]}:</span>
              {wallet.unlimited ? (
                <strong className="text-[var(--alice-link)]">∞ {t["common.unlimited"]}</strong>
              ) : (
                <strong className="tabular-nums text-brand-foreground">{wallet.credits}</strong>
              )}
              <span className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] uppercase text-brand-muted">
                {wallet.unlimited ? "ADMIN" : wallet.planId}
              </span>
            </a>
          ) : null}
        </div>

        {/* Split-Pane Studio Workbench: Left Inspector (6 cols) + Right Sticky Preview (6 cols) */}
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 lg:items-start">
          <div className="order-1 lg:order-2 lg:col-span-6 min-w-0 lg:sticky lg:top-20 z-10">
            <StudioPreviewStage
              locale={locale}
              filePreviewUrl={filePreviewUrl}
              previewThumbUrl={previewThumbUrl}
              sourceTab={sourceTab}
              linkUrl={linkUrl}
              movieTitle={movieTitle}
              look={look}
              onChangeLook={setLook}
              activeJob={activeJob}
              progressPercent={progress?.percent ?? null}
              clientProgressLogs={clientProgressLogs}
              activeElapsedSec={activeElapsedSec}
              renderStatus={activeJob ? renderStatusByJob[activeJob.id] ?? null : null}
              onResumeJob={() => { if (activeJob) void handleResumeJob(activeJob); }}
              resumingJob={Boolean(activeJob && busyJobIds[activeJob.id])}
              canPreview8s={Boolean(file || preparedSource?.sourceId)}
              previewClipUrl={previewClipUrl}
              previewClipBusy={previewClipBusy}
              previewClipProgress={previewClipProgress}
              previewStartSec={previewStartSec}
              onChangePreviewStartSec={setPreviewStartSec}
              onGeneratePreview8s={() => void handleGeneratePreview8s()}
              onClearPreviewClip={() => {
                revokePreviewClipUrl(previewClipUrl);
                setPreviewClipUrl(null);
              }}
              hideActivityLog={showPipelineProgressPanel}
            />
            {!showPipelineProgressPanel ? (
              <div className="studio-subcard mt-3 space-y-2 p-3.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-brand-foreground">
                    Quick Workflow &amp; Output Summary
                  </span>
                  <span className="rounded-full border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-2 py-0.5 text-[10px] font-medium text-[var(--alice-link)]">
                    {mode}
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-2 text-[11px] text-brand-muted">
                  <div className="rounded-lg border border-white/10 bg-black/25 px-2 py-1.5">
                    <span className="block text-[10px] uppercase tracking-wide">Export</span>
                    <strong className="text-brand-foreground">{look.exportMode ?? "full_mp4"}</strong>
                  </div>
                  <div className="rounded-lg border border-white/10 bg-black/25 px-2 py-1.5">
                    <span className="block text-[10px] uppercase tracking-wide">Sync</span>
                    <strong className="text-brand-foreground">{look.syncMode ?? "freeze"}</strong>
                  </div>
                  <div className="rounded-lg border border-white/10 bg-black/25 px-2 py-1.5">
                    <span className="block text-[10px] uppercase tracking-wide">Ratio</span>
                    <strong className="text-brand-foreground">{look.ratio}</strong>
                  </div>
                </div>
              </div>
            ) : null}
          </div>
          <div className="order-2 lg:order-1 lg:col-span-6 min-w-0 space-y-4">

        {/* Streamlined 3-step Cloud-First stepper */}
        <div data-testid="studio-wizard-steps" className="grid grid-cols-3 gap-1 border-b border-white/10 pb-3 sm:gap-2 sm:pb-4">
          {stepsMeta.map((s) => {
            const Icon = s.icon;
            const active = step === s.num;
            const passed = step > s.num;
            return (
              <button
                key={s.num}
                type="button"
                onClick={() => setStep(s.num)}
                aria-label={s.label}
                title={s.label}
                className={`flex min-w-0 items-center justify-center gap-1.5 rounded-xl border px-1.5 py-2.5 text-center text-[10px] font-medium transition sm:justify-start sm:gap-2 sm:px-3 sm:py-2 sm:text-left sm:text-sm ${
                  active
                    ? "border-[var(--alice-primary)]/40 bg-gradient-to-r from-rose-500/20 to-fuchsia-500/10 text-brand-foreground shadow-sm shadow-rose-500/15"
                    : passed
                      ? "border-[var(--alice-primary)]/40 bg-[var(--alice-surface-raised)] text-[var(--alice-link)] hover:border-[var(--alice-primary)]/40"
                      : "border-white/10 bg-black/30 text-brand-muted hover:border-white/25 hover:text-white"
                }`}
              >
                <span
                  className={`hidden sm:flex h-6 w-6 shrink-0 items-center justify-center rounded-lg ${
                    active
                      ? "bg-[var(--alice-primary)]/15 text-brand-foreground"
                      : passed
                        ? "bg-[var(--alice-primary)]/15 text-[var(--alice-link)]"
                        : "bg-white/10 text-brand-muted"
                  }`}
                >
                  {passed ? <IconCheck className="h-3.5 w-3.5" /> : <Icon className="h-3.5 w-3.5" />}
                </span>
                <span className="min-w-0 whitespace-nowrap leading-tight">{s.label}</span>
              </button>
            );
          })}
        </div>

        {errorText ? (
          <div className="flex items-center gap-2 rounded-xl border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-4 py-2.5 text-sm text-[var(--alice-link)]">
            <IconAlert className="h-4 w-4 shrink-0 text-[var(--alice-link)]" />
            <span>{errorText}</span>
          </div>
        ) : null}
        {infoText ? (
          <div className="flex items-center gap-2 rounded-xl border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-4 py-2.5 text-sm text-[var(--alice-link)]">
            <IconCheck className="h-4 w-4 shrink-0 text-[var(--alice-link)]" />
            <span>{infoText}</span>
          </div>
        ) : null}

        {/* Compact Source Status Strip on Steps 2 and 3 */}
        {step !== 1 && (persistentPreviewTitle || uploading || extracting) ? (
          <div className="studio-subcard space-y-2 border-[var(--alice-primary)]/40 px-3.5 py-2.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 text-brand-muted">
              <span className="flex items-center gap-2 truncate font-medium text-[var(--alice-link)]">
                <IconFilm className="h-3.5 w-3.5 shrink-0 text-[var(--alice-link)]" />
                <span className="truncate">{persistentPreviewTitle}</span>
                {uploading ? (
                  <span className="rounded-full bg-[var(--alice-primary)]/15 px-2 py-0.5 text-[10px] text-[var(--alice-link)] tabular-nums">
                    {displayUploadPct}%
                  </span>
                ) : preparedSource?.status === "READY" ? (
                  <span className="rounded-full bg-[var(--alice-primary)]/15 px-2 py-0.5 text-[10px] text-[var(--alice-link)]">
                    ✓ Ready
                  </span>
                ) : null}
              </span>
              <button
                type="button"
                onClick={() => setStep(1)}
                className="rounded-lg border border-white/15 px-2 py-0.5 text-[11px] text-brand-muted hover:border-[var(--alice-primary)]/40 hover:text-brand-foreground"
              >
                {t["studio.wizardStep1"]}
              </button>
            </div>
            {uploading && progress ? (
              <div className="space-y-1">
                <div className="h-1.5 overflow-hidden rounded-full bg-white/10">
                  <div
                    className="h-full bg-gradient-to-r from-rose-500 to-fuchsia-500 transition-all"
                    style={{ width: `${progress.percent}%` }}
                  />
                </div>
                <p className="text-[11px] text-brand-muted">{t["studio.fileUploadingBackground"]}</p>
              </div>
            ) : null}
          </div>
        ) : null}

        {/* STEP 1: Upload file | Video link switcher + collapsed Advanced Cookies & Movie Vibe */}
        {step === 1 ? (
          <div className="space-y-4">
            <AliceMascotGuideCard step={1} mode={mode} locale={locale} />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex rounded-xl border border-white/15 bg-black/45 p-1">
                <button
                  type="button"
                  onClick={() => setSourceEntryMode("single")}
                  className={`rounded-lg px-3 py-1 text-xs font-semibold transition ${
                    sourceEntryMode === "single"
                      ? "bg-[var(--alice-primary)]/15 text-brand-foreground"
                      : "text-brand-muted hover:text-brand-foreground"
                  }`}
                >
                  Single Video
                </button>
                <button
                  type="button"
                  data-testid="source-mode-batch-btn"
                  onClick={() => setSourceEntryMode("batch")}
                  className={`rounded-lg px-3 py-1 text-xs font-semibold transition ${
                    sourceEntryMode === "batch"
                      ? "bg-[var(--alice-primary)]/15 text-brand-foreground"
                      : "text-brand-muted hover:text-brand-foreground"
                  }`}
                >
                  Batch Queue (Up to 5)
                </button>
              </div>
            </div>

            {/* Optional Collapsible Card: Local PC Worker (Hidden by default for normal users) */}
            <div className="rounded-xl border border-white/10 bg-black/25 p-2.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="font-medium text-brand-foreground">
                    Local PC Worker
                  </span>
                  <span className="rounded-full border border-white/10 bg-white/5 px-2 py-0.5 text-[10px] text-brand-muted">
                    {computeTarget === "local_pc" ? "Active (PC)" : "Optional · Cloud Default"}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setShowLocalWorkerCard((prev) => !prev)}
                  className="rounded-lg border border-white/15 bg-white/5 px-2.5 py-1 text-[11px] font-medium text-brand-muted hover:text-brand-foreground"
                >
                  {showLocalWorkerCard ? "Hide" : "Show"}
                </button>
              </div>

              {showLocalWorkerCard ? (
                <div className="mt-2.5 space-y-2.5 border-t border-white/10 pt-2.5">
                  <div className="rounded-lg border border-white/10 bg-black/35 p-2.5 text-[11px] leading-relaxed text-brand-muted">
                    <p className="font-semibold text-brand-foreground">
                      အလွယ်တကူ အသုံးပြုနည်း (PC စက်စွမ်းအား တွဲသုံးလိုသူများအတွက်သာ)
                    </p>
                    <ol className="mt-1 list-decimal space-y-0.5 pl-4">
                      <li>
                        သာမန်အသုံးပြုသူများ ဘာမှပြောင်းရန်မလိုပါ — <strong>Cloud Lightweight</strong> ဖြင့် အလိုအလျောက် အလုပ်လုပ်ပါသည်။
                      </li>
                      <li>
                        ကိုယ်ပိုင် Windows PC သုံးလိုပါက Project ဖိုဒါထဲတွင်{" "}
                        <code className="rounded bg-white/10 px-1 py-0.5 text-[10px] text-brand-foreground">
                          .\scripts\start-local-worker.ps1
                        </code>{" "}
                        ကို Run ပါ။
                      </li>
                      <li>
                        အောက်တွင် <strong>Local PC Worker</strong> ကို ရွေးပြီး{" "}
                        <strong>Test Connection</strong> နှိပ်ပါ (အပြင်မှ ဖုန်းဖြင့် သုံးလိုပါက{" "}
                        <code className="rounded bg-white/10 px-1 py-0.5 text-[10px] text-brand-foreground">
                          cloudflared tunnel --url http://localhost:3000
                        </code>{" "}
                        URL ထည့်ပါ)။
                      </li>
                    </ol>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] text-brand-muted">Compute Mode</span>
                    <div className="inline-flex rounded-lg border border-white/15 bg-black/45 p-0.5">
                      <button
                        type="button"
                        onClick={() => {
                          setComputeTarget("cloud");
                          saveComputeTarget("cloud");
                        }}
                        className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition ${
                          computeTarget === "cloud"
                            ? "bg-[var(--alice-primary)]/20 text-brand-foreground"
                            : "text-brand-muted hover:text-brand-foreground"
                        }`}
                      >
                        Cloud Lightweight (Default)
                      </button>
                      <button
                        type="button"
                        data-testid="compute-target-local-btn"
                        onClick={() => {
                          setComputeTarget("local_pc");
                          saveComputeTarget("local_pc");
                        }}
                        className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition ${
                          computeTarget === "local_pc"
                            ? "bg-[var(--alice-primary)]/20 text-brand-foreground"
                            : "text-brand-muted hover:text-brand-foreground"
                        }`}
                      >
                        Local PC Worker
                      </button>
                    </div>
                  </div>

                  {computeTarget === "local_pc" ? (
                    <div className="space-y-2">
                      <div className="flex flex-col gap-2 sm:flex-row">
                        <input
                          type="url"
                          value={localWorkerUrl}
                          onChange={(e) => setLocalWorkerUrl(e.target.value)}
                          placeholder="http://localhost:3000"
                          aria-label="Local Worker URL"
                          className="studio-input flex-1 !py-1.5 text-xs"
                        />
                        <button
                          type="button"
                          data-testid="test-local-worker-btn"
                          disabled={workerProbing}
                          onClick={() => void handleTestLocalWorker()}
                          className="studio-btn-secondary shrink-0 !px-3 !py-1.5 !text-xs"
                        >
                          {workerProbing ? "Testing…" : "Test Connection"}
                        </button>
                      </div>

                      {workerProbe ? (
                        workerProbe.reachable && workerProbe.capabilities ? (
                          <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-emerald-300">
                            <span className="rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5">
                              Connected ({workerProbe.latencyMs}ms)
                            </span>
                            {workerProbe.capabilities.hasYtDlp ? (
                              <span className="rounded border border-white/10 bg-white/5 px-1.5 py-0.5 text-brand-foreground">
                                yt-dlp
                              </span>
                            ) : null}
                            {workerProbe.capabilities.hasFfmpeg ? (
                              <span className="rounded border border-white/10 bg-white/5 px-1.5 py-0.5 text-brand-foreground">
                                FFmpeg
                              </span>
                            ) : null}
                            {workerProbe.capabilities.hasGpuNvenc ? (
                              <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-emerald-300">
                                NVENC
                              </span>
                            ) : null}
                          </div>
                        ) : (
                          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-200">
                            <span>Offline — Fallback to Cloud Fast-Path</span>
                            <button
                              type="button"
                              onClick={() => {
                                setComputeTarget("cloud");
                                saveComputeTarget("cloud");
                                setPreferAudio(true);
                              }}
                              className="rounded border border-amber-400/50 bg-amber-500/20 px-2 py-0.5 text-[10px] font-semibold text-amber-100"
                            >
                              Switch to Cloud Audio Fast-Path
                            </button>
                          </div>
                        )
                      ) : null}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>

            {sourceEntryMode === "batch" ? (
              <BatchQueuePanel
                items={batchItems}
                running={batchRunning}
                paused={batchPaused}
                onAddUrls={(raw) =>
                  updateBatchItems((prev) => [...prev, ...createBatchUrlItems(raw, prev)])
                }
                onAddFiles={(files) =>
                  updateBatchItems((prev) => [...prev, ...createBatchFileItems(files, prev)])
                }
                onStart={() => void handleStartBatchQueue()}
                onPause={() => {
                  batchPausedRef.current = true;
                  setBatchPaused(true);
                }}
                onResume={() => {
                  batchPausedRef.current = false;
                  setBatchPaused(false);
                }}
                onClearDone={() =>
                  updateBatchItems((prev) =>
                    prev.filter((i) => i.status !== "completed" && i.status !== "failed"),
                  )
                }
                onRetryItem={(id) =>
                  updateBatchItems((prev) =>
                    prev.map((i) =>
                      i.id === id
                        ? { ...i, status: "queued", progressPct: 0, errorCode: undefined, errorMessage: undefined }
                        : i,
                    ),
                  )
                }
                onRemoveItem={(id) => {
                  batchFileMap.delete(id);
                  updateBatchItems((prev) => prev.filter((i) => i.id !== id));
                }}
              />
            ) : null}

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div
                role="tablist"
                aria-label="Source type"
                className="inline-flex rounded-xl border border-white/15 bg-black/45 p-1"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={sourceTab === "file"}
                  data-testid="source-tab-file"
                  onClick={() => setSourceTab("file")}
                  className={`rounded-lg px-4 py-1.5 text-xs font-semibold transition ${
                    sourceTab === "file"
                      ? "bg-[var(--alice-primary)]/15 text-brand-foreground shadow-sm shadow-rose-600/30"
                      : "text-brand-muted hover:text-brand-foreground"
                  }`}
                >
                  {t["studio.sourceFileTab"]}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={sourceTab === "link"}
                  data-testid="source-tab-link"
                  onClick={() => setSourceTab("link")}
                  className={`rounded-lg px-4 py-1.5 text-xs font-semibold transition ${
                    sourceTab === "link"
                      ? "bg-[var(--alice-primary)]/15 text-brand-foreground shadow-sm shadow-rose-600/30"
                      : "text-brand-muted hover:text-brand-foreground"
                  }`}
                >
                  {t["studio.sourceLinkTab"]}
                </button>
              </div>
              {sourceTab === "link" && preparedSource?.kind === "LINK" ? (
                <span className="rounded-full border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-2.5 py-0.5 text-[11px] text-[var(--alice-link)]">
                  {preparedSource.platform}
                </span>
              ) : null}
            </div>

            {sourceTab === "file" ? (
              <div className="space-y-4">
                <label className="group block cursor-pointer rounded-2xl border border-dashed border-white/20 bg-black/35 p-6 text-center transition hover:border-[var(--alice-primary)]/40 hover:bg-[var(--alice-surface-raised)]">
                  <span className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-2xl bg-white/[0.06] text-[var(--alice-link)] transition group-hover:scale-105">
                    <IconUpload className="h-5 w-5" />
                  </span>
                  <span className="block text-sm font-medium text-brand-foreground">
                    {t["studio.selectFile"]}
                  </span>
                  <span className="mt-1 block text-xs text-brand-muted">MP4 · MOV · MKV · WebM</span>
                  <input
                    type="file"
                    accept="video/mp4,video/quicktime,video/webm,video/x-matroska,.mp4,.mov,.mkv,.webm"
                    onChange={(e) => void handleSelectFile(e.target.files?.[0] ?? null)}
                    className="sr-only"
                  />
                </label>

                {preparedSource?.kind === "UPLOAD" &&
                preparedSource.status === "UPLOADING" &&
                !file &&
                !uploading ? (
                  <div className="studio-subcard flex flex-wrap items-center justify-between gap-2 border-[var(--alice-accent)]/55 bg-[var(--alice-accent)]/20 p-3.5 text-xs text-[var(--alice-link)]">
                    <span>
                      {translate(locale, "studio.fileResumeHint", {
                        pct: displayUploadPct,
                        name: preparedSource.title ?? "video",
                      })}
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleClearPreparedSource()}
                      className="studio-btn-secondary !px-2.5 !py-1 !text-[11px]"
                    >
                      {t["studio.fileChangeBtn"]}
                    </button>
                  </div>
                ) : null}

                {extracting ? (
                  <div className="studio-subcard border-[var(--alice-accent)]/55 bg-[var(--alice-accent)]/20 p-3 text-xs text-[var(--alice-link)]">
                    {t["studio.extractingAudio"]}
                  </div>
                ) : null}

                {uploading && progress ? (
                  <div className="studio-subcard space-y-2 border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 p-3.5 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[var(--alice-link)]">
                      <span className="flex items-center gap-2 font-medium">
                        <IconUpload className="h-4 w-4 animate-bounce text-[var(--alice-link)]" />
                        {t["studio.fileUploadingStep1"]}
                      </span>
                      <div className="flex items-center gap-2">
                        <span className="tabular-nums text-brand-muted">
                          {progress.percent}% ({(progress.received / (1024 * 1024)).toFixed(1)} /{" "}
                          {(progress.total / (1024 * 1024)).toFixed(1)} MB)
                        </span>
                        {progress.retrying ? (
                          <span className="text-[var(--alice-link)]">{t["common.retry"]}</span>
                        ) : null}
                        <button
                          type="button"
                          onClick={() => abortRef.current?.abort()}
                          className="studio-btn-secondary !px-2 !py-0.5 !text-[11px]"
                        >
                          {t["studio.pauseUpload"]}
                        </button>
                      </div>
                    </div>
                    <div className="h-2 overflow-hidden rounded-full bg-white/10">
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-rose-500 to-fuchsia-500 transition-all"
                        style={{ width: `${progress.percent}%` }}
                      />
                    </div>
                    <p className="text-[11px] text-brand-muted">
                      {activePath === "AUDIO" ? t["studio.pathAudio"] : t["studio.pathVideo"]} ·{" "}
                      {t["studio.fileUploadingBackground"]}
                    </p>
                  </div>
                ) : null}

                {file || persistentPreviewUrl ? (
                  <div className="studio-subcard space-y-3 border-[var(--alice-primary)]/40 p-3.5 text-xs text-[var(--alice-link)]">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="flex items-center gap-2 truncate font-medium">
                        {preparedSource?.kind === "UPLOAD" && preparedSource.status === "READY" ? (
                          <IconCheck className="h-4 w-4 shrink-0 text-[var(--alice-link)]" />
                        ) : null}
                        <span className="truncate">{file?.name ?? persistentPreviewTitle}</span>
                      </span>
                      <div className="flex items-center gap-2">
                        {file ? (
                          <span className="shrink-0 tabular-nums text-brand-muted">
                            {(file.size / (1024 * 1024)).toFixed(1)} MB · ~{Math.round(probedDuration)}s
                          </span>
                        ) : preparedSource?.bytes ? (
                          <span className="shrink-0 tabular-nums text-brand-muted">
                            {(preparedSource.bytes / (1024 * 1024)).toFixed(1)} MB
                            {preparedSource.durationSeconds
                              ? ` · ~${Math.round(preparedSource.durationSeconds)}s`
                              : ""}
                          </span>
                        ) : null}
                        {preparedSource?.kind === "UPLOAD" || file ? (
                          <button
                            type="button"
                            onClick={() => void handleClearPreparedSource()}
                            className="studio-btn-secondary !px-2 !py-0.5 !text-[11px]"
                          >
                            {t["studio.fileChangeBtn"]}
                          </button>
                        ) : null}
                      </div>
                    </div>
                    {persistentPreviewUrl ? (
                      preparedSource?.sourceKind === "AUDIO" && !filePreviewUrl ? (
                        <audio src={persistentPreviewUrl} controls className="h-10 w-full" />
                      ) : (
                        <video
                          src={persistentPreviewUrl}
                          controls
                          playsInline
                          preload="metadata"
                          className="max-h-60 w-full rounded-xl bg-black object-contain"
                        />
                      )
                    ) : null}
                    {preparedSource?.kind === "UPLOAD" && preparedSource.status === "READY" ? (
                      <div className="space-y-1">
                        <p className="text-[11px] text-[var(--alice-link)]">{t["studio.fileUploadedReady"]}</p>
                        {preparedSource.sourceKind === "AUDIO" && file ? (
                          <p className="text-[11px] text-[var(--alice-link)]">{t["studio.localVideoKept"]}</p>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : (
              <div className="space-y-4">
                <div className="flex flex-col gap-2.5 sm:flex-row sm:items-end">
                  <div className="min-w-0 flex-1 space-y-1.5 text-sm">
                    <div className="flex items-center justify-between gap-2">
                      <label htmlFor="studio-link-url-input" className="text-xs font-medium text-brand-muted">
                        {t["studio.linkUrlLabel"]}
                      </label>
                      {linkUrl.trim() && preparedSource?.status !== "DOWNLOADING" ? (
                        <button
                          type="button"
                          onClick={() => {
                            setLinkUrl("");
                            setLinkInspect(null);
                            setErrorText(null);
                            if (preparedSource && preparedSource.status !== "READY") {
                              setPreparedSource(null);
                            }
                          }}
                          className="cursor-pointer text-[11px] font-medium text-[var(--alice-link)] hover:underline"
                        >
                          Clear
                        </button>
                      ) : null}
                    </div>
                    <input
                      id="studio-link-url-input"
                      type="url"
                      value={linkUrl}
                      disabled={preparedSource?.status === "DOWNLOADING"}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && linkUrl.trim() && preparedSource?.status !== "DOWNLOADING") {
                          e.preventDefault();
                          void handleStartLinkDownload();
                        }
                      }}
                      onChange={(e) => {
                        setLinkUrl(e.target.value);
                        setLinkInspect(null);
                        setErrorText(null);
                      }}
                      placeholder={t["studio.linkUrlPlaceholder"]}
                      className="studio-input w-full"
                    />
                  </div>

                  {preparedSource?.status === "READY" ? (
                    <button
                      type="button"
                      onClick={() => void handleClearPreparedSource()}
                      className="studio-btn-secondary shrink-0 !text-xs"
                    >
                      {t["studio.linkChangeBtn"]}
                    </button>
                  ) : preparedSource?.status === "DOWNLOADING" ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={cancellingLink}
                        onClick={() => void handleCancelLinkDownload()}
                        className="rounded-xl border border-[var(--alice-accent)]/55 bg-[var(--alice-accent)]/20 px-3.5 py-2 text-xs font-semibold text-[var(--alice-link)] hover:bg-[var(--alice-accent)]/20 disabled:opacity-50"
                      >
                        {t["studio.linkCancelBtn"]}
                      </button>
                      <button
                        type="button"
                        disabled={cancellingLink}
                        onClick={() => void handleCancelAllLinkDownloads()}
                        className="studio-btn-secondary shrink-0 !text-xs"
                      >
                        {t["studio.linkCancelAllBtn"]}
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      disabled={!linkUrl.trim() || linkSubmitting || linkInspecting}
                      onClick={() => void handleStartLinkDownload()}
                      className="studio-btn-primary shrink-0 !text-xs"
                    >
                      <IconDownload className="h-4 w-4" />
                      {linkSubmitting
                        ? t["studio.linkInspecting"]
                        : t["studio.linkCheckDownloadBtn"]}
                    </button>
                  )}
                </div>

                {/* Step 1 Download progress (real 0-100% + speed + Elapsed + ETA) */}
                {preparedSource?.status === "DOWNLOADING" ? (() => {
                  const dlDisplay = resolveStep1DownloadDisplay({
                    downloadPercent: preparedSource.downloadPercent,
                    downloadSpeed: preparedSource.downloadSpeed,
                    downloadEta: preparedSource.downloadEta,
                    elapsedSeconds: preparedSource.elapsedSeconds,
                    durationSeconds: preparedSource.durationSeconds,
                    localElapsedSec: step1DownloadElapsedSec,
                    logs: linkLogs,
                  });
                  const dlPct = dlDisplay.percent;
                  const dlEtaDisplay = dlDisplay.etaDisplay;
                  const dlSpeed = dlDisplay.speed;
                  return (
                    <div
                      data-testid="step1-download-card"
                      className="studio-subcard space-y-2.5 border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 p-4 text-xs"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[var(--alice-link)]">
                        <span className="flex items-center gap-2 font-medium">
                          <IconDownload className="h-4 w-4 text-[var(--alice-link)]" />
                          {t["studio.linkDownloading"]} ({preparedSource.platform})
                        </span>
                        <div className="flex flex-wrap items-center gap-1.5 tabular-nums">
                          {dlSpeed ? (
                            <span
                              data-testid="step1-download-speed"
                              className="rounded-md border border-white/15 bg-black/35 px-2 py-0.5 text-[11px] text-brand-muted"
                            >
                              {t["studio.step1DownloadSpeed"]} {dlSpeed}
                            </span>
                          ) : null}
                          <span
                            data-testid="step1-download-elapsed"
                            className="rounded-md border border-white/15 bg-black/35 px-2 py-0.5 text-[11px] text-brand-muted"
                          >
                            {t["studio.step1ElapsedLabel"]} {formatClockMmSs(dlDisplay.elapsedSec)}
                          </span>
                          <span
                            data-testid="step1-download-eta"
                            className="rounded-md border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-2 py-0.5 text-[11px] text-[var(--alice-link)]"
                          >
                            {t["studio.step1EtaLabel"]} {dlEtaDisplay}
                          </span>
                          <span
                            data-testid="step1-download-pct"
                            className="rounded-md border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-2 py-0.5 text-[11px] font-bold text-brand-foreground"
                          >
                            {dlDisplay.percentLabel}
                          </span>
                        </div>
                      </div>
                      <div
                        role="progressbar"
                        data-testid="step1-download-progressbar"
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={dlPct}
                        aria-label={t["studio.linkDownloading"]}
                        className="h-2.5 overflow-hidden rounded-full bg-white/10"
                      >
                        <div
                          className="h-full rounded-full bg-gradient-to-r from-rose-500 via-fuchsia-500 to-sky-400 transition-all duration-300"
                          style={{ width: `${Math.max(dlPct, 2)}%` }}
                        />
                      </div>
                      {linkLogs.length > 0 ? (
                        <p className="truncate font-mono text-[11px] text-[var(--alice-link)]">
                          {linkLogs[linkLogs.length - 1]?.detail}
                        </p>
                      ) : null}
                    </div>
                  );
                })() : null}

                {/* Step 1 Downloaded Video Ready + Playable Preview */}
                {preparedSource?.status === "READY" ? (
                  <div className="studio-subcard space-y-3 border-[var(--alice-primary)]/40 p-4 text-xs text-[var(--alice-link)]">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="flex items-center gap-2 font-semibold text-[var(--alice-link)]">
                        <IconCheck className="h-4 w-4 text-[var(--alice-link)]" />
                        {preparedSource.title ?? preparedSource.platform}
                      </span>
                      <span className="shrink-0 tabular-nums text-brand-muted">
                        {preparedSource.bytes
                          ? `${(preparedSource.bytes / (1024 * 1024)).toFixed(1)} MB`
                          : ""}
                        {preparedSource.durationSeconds
                          ? ` · ~${Math.round(preparedSource.durationSeconds)}s`
                          : ""}
                      </span>
                    </div>
                    <video
                      src={`/api/sources/link/${encodeURIComponent(preparedSource.sourceId)}?preview=1`}
                      controls
                      playsInline
                      preload="metadata"
                      className="max-h-60 w-full rounded-xl bg-black object-contain"
                    />
                    <p className="text-[11px] text-[var(--alice-link)]">
                      {t["studio.linkDownloadedReady"]}
                    </p>
                  </div>
                ) : null}

                {/* Step 1 Download Error / Cancelled */}
                {preparedSource?.status === "FAILED" || preparedSource?.status === "CANCELLED" ? (
                  <div className="studio-subcard space-y-2 border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 p-3.5 text-xs text-[var(--alice-link)]">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <p className="flex items-center gap-2 font-medium">
                        <IconAlert className="h-4 w-4 shrink-0 text-[var(--alice-link)]" />
                        <span>
                          {preparedSource.status === "CANCELLED"
                            ? t["studio.linkCancelledStatus"]
                            : formatApiError(
                                preparedSource.errorCode ?? "LINK_UNREACHABLE",
                                preparedSource.errorMessage ?? t.errors.LINK_UNREACHABLE,
                              )}
                        </span>
                      </p>
                      {preparedSource.errorReason ? (
                        <span className="rounded bg-[var(--alice-primary)]/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[var(--alice-link)]">
                          {preparedSource.errorReason}
                        </span>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => void handleStartLinkDownload(preparedSource.url)}
                        className="studio-btn-secondary !px-2.5 !py-1 !text-[11px]"
                      >
                        {t["common.retry"]}
                      </button>
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => void handleSubmitLink()}
                        className="rounded-lg border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-2.5 py-1 text-[11px] text-[var(--alice-link)] hover:bg-[var(--alice-primary)]/15"
                      >
                        {t["studio.submitLink"]}
                      </button>
                      <button
                        type="button"
                        onClick={() => setSourceTab("file")}
                        className="studio-btn-secondary !px-2.5 !py-1 !text-[11px]"
                      >
                        {t["studio.sourceFileTab"]}
                      </button>
                    </div>
                  </div>
                ) : null}

                {/* Always-Mounted Live Extraction & Download Logs Box */}
                <div
                  data-testid="link-logs-box"
                  className="studio-subcard overflow-hidden border-white/10 bg-black/55 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 px-3 py-2">
                    <button
                      type="button"
                      onClick={() => setLinkLogsOpen((v) => !v)}
                      className="flex items-center gap-2 text-left font-medium text-brand-muted hover:text-brand-foreground"
                    >
                      <span className="font-mono text-[11px] text-[var(--alice-link)]">&gt;_</span>
                      <span>{t["studio.linkLogsTitle"]}</span>
                      <span className="rounded bg-white/10 px-1.5 py-0.5 font-mono text-[10px] text-brand-muted">
                        {linkLogs.length}
                      </span>
                      <span className="text-[11px] text-brand-muted">
                        ({linkLogsOpen ? t["studio.linkLogsHide"] : t["studio.linkLogsShow"]})
                      </span>
                    </button>
                    <button
                      type="button"
                      disabled={linkLogs.length === 0}
                      onClick={() => void handleCopyLinkLogs()}
                      className="studio-btn-secondary !px-2.5 !py-1 !text-[11px] disabled:opacity-40"
                    >
                      {linkLogsCopied ? t["studio.linkLogsCopied"] : t["studio.linkLogsCopy"]}
                    </button>
                  </div>
                  {linkLogsOpen ? (
                    <div
                      ref={linkLogsViewportRef}
                      className="min-h-[260px] max-h-[420px] space-y-1.5 overflow-y-auto bg-black/80 p-4 font-mono text-xs leading-6"
                    >
                      {linkLogs.length === 0 ? (
                        <div className="text-brand-muted">{t["studio.linkLogsEmpty"]}</div>
                      ) : (
                        linkLogs.map((entry, idx) => {
                          const hhmmss = entry.ts.slice(11, 19) || entry.ts;
                          const levelCls =
                            entry.level === "error"
                              ? "text-[var(--alice-link)]"
                              : entry.level === "warn"
                                ? "text-[var(--alice-link)]"
                                : entry.level === "ok"
                                  ? "text-[var(--alice-link)]"
                                  : "text-[var(--alice-link)]";
                          return (
                            <div
                              key={`${entry.ts}-${idx}`}
                              className="flex items-start gap-2 break-words"
                            >
                              <span className="shrink-0 text-brand-muted">[{hhmmss}]</span>
                              <span className={`shrink-0 font-semibold ${levelCls}`}>
                                [{entry.step}]
                              </span>
                              <span className="min-w-0 flex-1 text-brand-muted">{entry.detail}</span>
                            </div>
                          );
                        })
                      )}
                    </div>
                  ) : null}
                </div>

                {/* Local / External Download Options (1-click yt-dlp CLI + SnapTik) */}
                <div
                  data-testid="external-downloader-bar"
                  className="studio-subcard space-y-3 border-[var(--alice-primary)]/40 bg-[var(--alice-surface-raised)] p-3.5 text-xs"
                >
                  <div className="space-y-1">
                    <div className="flex items-center gap-2 font-semibold text-[var(--alice-link)]">
                      <IconDownload className="h-3.5 w-3.5 shrink-0 text-[var(--alice-link)]" />
                      <span>{t["studio.extDownloaderTitle"]}</span>
                    </div>
                    <p className="leading-relaxed text-brand-muted">{t["studio.extDownloaderDesc"]}</p>
                  </div>

                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <button
                      type="button"
                      data-testid="copy-ytdlp-cmd-btn"
                      onClick={() => void handleCopyYtDlpCommand()}
                      className="flex min-h-[48px] w-full cursor-pointer items-center justify-between gap-2 rounded-xl border border-[var(--alice-primary)]/50 bg-[var(--alice-primary)]/15 px-3.5 py-2.5 text-left transition hover:bg-[var(--alice-primary)]/25 active:scale-[0.99]"
                    >
                      <span className="min-w-0">
                        <span className="block truncate font-semibold text-brand-foreground">
                          {ytDlpCopied ? "Copied ✓ — Paste in Terminal" : t["studio.extDownloaderYtDlp"]}
                        </span>
                        <span className="block truncate text-[11px] text-[var(--alice-link)]">
                          {t["studio.extDownloaderYtDlpHint"]}
                        </span>
                      </span>
                      {ytDlpCopied ? (
                        <IconCheck className="h-4 w-4 shrink-0 text-[var(--alice-link)]" />
                      ) : (
                        <IconDownload className="h-4 w-4 shrink-0 text-[var(--alice-link)]" />
                      )}
                    </button>

                    <a
                      href="https://snapwc.com/"
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => void handleQuickLaunchExternalDownloader()}
                      className="flex min-h-[48px] w-full items-center justify-between gap-2 rounded-xl border border-[var(--alice-border)] bg-[var(--alice-surface-raised)] px-3.5 py-2.5 text-left transition hover:border-[var(--alice-primary)]"
                    >
                      <span className="min-w-0">
                        <span className="block truncate font-semibold text-brand-foreground">
                          Open SnapWC (YouTube / IG / FB)
                        </span>
                        <span className="block truncate text-[11px] text-brand-muted">
                          Free YouTube / Instagram / Facebook MP4
                        </span>
                      </span>
                      <IconExternalLink className="h-4 w-4 shrink-0 text-[var(--alice-link)]" />
                    </a>

                    <a
                      href="https://snaptik.app/"
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => void handleQuickLaunchExternalDownloader()}
                      className="flex min-h-[48px] w-full items-center justify-between gap-2 rounded-xl border border-[var(--alice-border)] bg-[var(--alice-surface-raised)] px-3.5 py-2.5 text-left transition hover:border-[var(--alice-primary)]"
                    >
                      <span className="min-w-0">
                        <span className="block truncate font-semibold text-brand-foreground">
                          {t["studio.extDownloaderSnapTik"]}
                        </span>
                        <span className="block truncate text-[11px] text-brand-muted">
                          {t["studio.extDownloaderSnapTikHint"]}
                        </span>
                      </span>
                      <IconExternalLink className="h-4 w-4 shrink-0 text-[var(--alice-link)]" />
                    </a>

                    <a
                      href="https://snapsave.app/"
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => void handleQuickLaunchExternalDownloader()}
                      className="flex min-h-[48px] w-full items-center justify-between gap-2 rounded-xl border border-[var(--alice-border)] bg-[var(--alice-surface-raised)] px-3.5 py-2.5 text-left transition hover:border-[var(--alice-primary)]"
                    >
                      <span className="min-w-0">
                        <span className="block truncate font-semibold text-brand-foreground">
                          Open SnapSave (FB / IG)
                        </span>
                        <span className="block truncate text-[11px] text-brand-muted">
                          Facebook & Instagram HD MP4
                        </span>
                      </span>
                      <IconExternalLink className="h-4 w-4 shrink-0 text-[var(--alice-link)]" />
                    </a>
                  </div>

                  <div className="rounded-lg border border-white/10 bg-black/50 px-2.5 py-1.5 font-mono text-[11px] text-[var(--alice-link)] break-all">
                    {buildLocalYtDlpCommand(linkUrl)}
                  </div>

                  {/* Local PC Bridge handoff */}
                  <div className="space-y-2 rounded-xl border border-white/10 bg-black/30 p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-brand-foreground">
                        Local PC Bridge Handoff
                      </span>
                      <span className="text-[10px] text-brand-muted">
                        Send this link to your local PC&apos;s Alice server
                      </span>
                    </div>
                    <div className="flex flex-col gap-2 sm:flex-row">
                      <input
                        type="url"
                        value={bridgeUrl}
                        onChange={(e) => setBridgeUrl(e.target.value)}
                        placeholder="http://localhost:3000"
                        aria-label="Local PC Bridge URL"
                        className="studio-input flex-1 !py-1.5 text-xs"
                      />
                      <button
                        type="button"
                        data-testid="send-to-local-bridge-btn"
                        disabled={bridgeSending || !linkUrl.trim()}
                        onClick={() => void handleSendToLocalBridge()}
                        className="studio-btn-secondary shrink-0 !border-[var(--alice-primary)]/40 !px-3 !py-1.5 !text-xs !text-[var(--alice-link)] disabled:opacity-50"
                      >
                        {bridgeSending ? "Sending…" : "Send to Local PC Bridge"}
                      </button>
                    </div>
                    {bridgeError ? (
                      <p className="text-[11px] text-rose-400">{bridgeError}</p>
                    ) : null}
                    {bridgeResult ? (
                      <p className="flex flex-wrap items-center gap-2 text-[11px] text-emerald-400">
                        <span>✓ Sent to Local PC Bridge ({bridgeResult.sourceId}).</span>
                        <a
                          href={bridgeResult.studioUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="underline"
                        >
                          Open Local Studio →
                        </a>
                      </p>
                    ) : null}
                  </div>

                  <p className="text-[11px] text-[var(--alice-link)]">
                    {t["studio.extDownloaderLocalNote"]}
                  </p>

                  {ytDlpCopied ? (
                    <p
                      data-testid="ytdlp-command-copied"
                      role="status"
                      className="flex items-center gap-1.5 rounded-lg border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-2.5 py-1.5 text-[11px] font-medium text-[var(--alice-link)]"
                    >
                      <IconCheck className="h-3.5 w-3.5 shrink-0 text-[var(--alice-link)]" />
                      <span>{t["studio.extDownloaderYtDlpCopied"]}</span>
                    </p>
                  ) : null}

                  {extLinkCopied ? (
                    <p
                      data-testid="external-downloader-copied"
                      role="status"
                      className="flex items-center gap-1.5 rounded-lg border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-2.5 py-1.5 text-[11px] font-medium text-[var(--alice-link)]"
                    >
                      <IconCheck className="h-3.5 w-3.5 shrink-0 text-[var(--alice-link)]" />
                      <span>{t["studio.extDownloaderCopied"]}</span>
                    </p>
                  ) : null}
                </div>

                {/* Cloud Mode notice */}
                <div className="studio-subcard flex flex-wrap items-center justify-between gap-3 border-[var(--alice-primary)]/40 bg-[var(--alice-surface-raised)] p-3.5 text-xs">
                  <div className="space-y-1">
                    <span className="inline-flex items-center rounded-full border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-[var(--alice-link)]">
                      {t["studio.linkCloudBadge"]}
                    </span>
                    <p className="leading-relaxed text-brand-muted">{t["studio.linkCloudHint"]}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSourceTab("file")}
                    className="studio-btn-secondary shrink-0 !border-[var(--alice-primary)]/40 !text-xs !text-[var(--alice-link)]"
                  >
                    {t["studio.linkUseUploadInsteadBtn"]}
                  </button>
                </div>
              </div>
            )}

            {/* Collapsed-by-default Advanced: Platform Cookies & Movie Vibe */}
            <div className="studio-subcard overflow-hidden border-white/10">
              <button
                type="button"
                data-testid="advanced-source-toggle"
                aria-expanded={advancedSourceOpen}
                onClick={() => setAdvancedSourceOpen((v) => !v)}
                className="flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left text-xs font-medium text-brand-muted hover:text-brand-foreground"
              >
                <span className="flex flex-wrap items-center gap-2">
                  <IconSliders className="h-3.5 w-3.5 text-brand-muted" />
                  <span>{t["studio.linkCookiesAdvancedToggle"]}</span>
                  {cookieSaved ? (
                    <span className="rounded-full border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-2 py-0.5 text-[10px] text-[var(--alice-link)]">
                      ✓ Cookie saved
                    </span>
                  ) : null}
                </span>
                <span className="text-[11px] text-brand-muted">
                  {advancedSourceOpen ? "▲" : "▼"}
                </span>
              </button>

              {advancedSourceOpen ? (
                <div className="space-y-4 border-t border-white/10 p-4 text-xs">
                  {sourceTab === "file" ? (
                    <div className="studio-subcard space-y-1.5 p-3.5">
                      <label className="flex items-center gap-2.5 text-sm text-brand-muted">
                        <input
                          type="checkbox"
                          checked={preferAudio}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            setPreferAudio(checked);
                            if (file) {
                              void startStep1FileUpload(file, probedDuration, checked);
                            }
                          }}
                          className="h-4 w-4 accent-rose-500"
                        />
                        <span>{t["studio.preferAudio"]}</span>
                      </label>
                      <p className="pl-6 text-xs text-brand-muted">
                        {preferAudio ? t["upload.audioOnly"] : t["upload.fullVideo"]}
                      </p>
                      <p className="pl-6 text-[11px] text-[var(--alice-link)]">
                        {t["studio.renderPathCloudFirst"]}
                      </p>
                    </div>
                  ) : null}

                  {/* Platform Cookies Helper (YouTube, TikTok, Bilibili & RedNote) */}
                  <div className="studio-subcard overflow-hidden">
                    <button
                      type="button"
                      onClick={() => setCookiePanelOpen((v) => !v)}
                      className="flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left text-xs font-medium text-brand-muted hover:text-brand-foreground"
                    >
                      <span className="flex flex-wrap items-center gap-1.5">
                        <span>{t["studio.linkBrowsePanelTitle"]}</span>
                        {(
                          [
                            { key: "youtube", label: "YouTube" },
                            { key: "tiktok", label: "TikTok" },
                            { key: "bilibili", label: "Bilibili" },
                            { key: "rednote", label: "RedNote" },
                          ] as const
                        ).map(({ key, label }) => {
                          const isSaved = savedCookiePlatforms[key];
                          const isEnv = envCookiePlatforms[key];
                          if (!isSaved && !isEnv) return null;
                          return (
                            <span
                              key={key}
                              title={
                                isSaved
                                  ? t["studio.cookieSavedStatus"]
                                  : t["studio.cookieServerBadgeNote"]
                              }
                              className={`rounded-full border px-2 py-0.5 text-[10px] ${
                                isSaved
                                  ? "border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 text-[var(--alice-link)]"
                                  : "border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 text-[var(--alice-link)]"
                              }`}
                            >
                              {label} ✓
                            </span>
                          );
                        })}
                      </span>
                      <span className="text-[11px] text-brand-muted">
                        {cookiePanelOpen ? "▲" : "▼"}
                      </span>
                    </button>

                    {cookiePanelOpen ? (
                      <div className="space-y-3 border-t border-white/10 p-3.5 text-xs">
                        <p className="leading-relaxed text-brand-muted">
                          {t["studio.linkCookiesHelperDetail"]}
                        </p>
                        <p className="leading-relaxed text-brand-muted">
                          {t["studio.cookieHelperHint"]}
                        </p>

                        <div className="flex flex-wrap items-center gap-2">
                          <a
                            href="https://www.youtube.com/"
                            target="_blank"
                            rel="noopener noreferrer"
                            className="studio-btn-secondary !px-3 !py-1.5 !text-xs"
                          >
                            {t["studio.openYouTubeBtn"]}
                          </a>
                          <a
                            href="https://www.tiktok.com/"
                            target="_blank"
                            rel="noopener noreferrer"
                            className="studio-btn-secondary !px-3 !py-1.5 !text-xs"
                          >
                            {t["studio.openTikTokBtn"]}
                          </a>
                          <a
                            href="https://www.bilibili.com/"
                            target="_blank"
                            rel="noopener noreferrer"
                            className="studio-btn-secondary !px-3 !py-1.5 !text-xs"
                          >
                            {t["studio.openBilibiliBtn"]}
                          </a>
                          <a
                            href="https://www.xiaohongshu.com/"
                            target="_blank"
                            rel="noopener noreferrer"
                            className="studio-btn-secondary !px-3 !py-1.5 !text-xs"
                          >
                            {t["studio.openRedNoteBtn"]}
                          </a>
                        </div>

                        <label className="block space-y-1">
                          <span className="font-medium text-brand-muted">
                            {t["studio.cookieInputLabel"]}
                          </span>
                          <textarea
                            rows={2}
                            value={cookieText}
                            onChange={(e) => setCookieText(e.target.value)}
                            placeholder={t["studio.cookieInputPlaceholder"]}
                            className="studio-input font-mono text-[11px]"
                          />
                        </label>

                        <label className="flex cursor-pointer items-center gap-2 text-[11px] text-brand-muted">
                          <input
                            type="checkbox"
                            checked={saveCookiesPermanently}
                            onChange={(e) => setSaveCookiesPermanently(e.target.checked)}
                            className="h-3.5 w-3.5 rounded border-white/30 bg-white/10 accent-emerald-500"
                          />
                          <span>{t["studio.cookieSavePermanentLabel"]}</span>
                        </label>

                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            disabled={!cookieText.trim() || cookieBusy}
                            onClick={() => void handleSaveCookies()}
                            className="studio-btn-primary !px-3 !py-1.5 !text-xs disabled:opacity-45"
                          >
                            {cookieBusy ? t["common.loading"] : t["studio.cookieSaveBtn"]}
                          </button>
                          <label className="studio-btn-secondary cursor-pointer !px-3 !py-1.5 !text-xs">
                            <IconUpload className="h-3.5 w-3.5" />
                            <span>{t["studio.cookieUploadBtn"]}</span>
                            <input
                              type="file"
                              accept=".txt,text/plain"
                              disabled={cookieBusy}
                              onChange={(e) => {
                                const picked = e.target.files?.[0] ?? null;
                                e.target.value = "";
                                void handleUploadCookiesFile(picked);
                              }}
                              className="hidden"
                            />
                          </label>
                          {cookieSaved ? (
                            <button
                              type="button"
                              disabled={cookieBusy}
                              onClick={() => void handleClearCookies()}
                              className="rounded-lg border border-[var(--alice-primary)]/40 px-2.5 py-1.5 text-xs text-[var(--alice-link)] hover:bg-[var(--alice-primary)]/15"
                            >
                              {t["studio.cookieClearBtn"]}
                            </button>
                          ) : null}
                        </div>
                      </div>
                    ) : null}
                  </div>

                  {/* Movie Title & AI Vibe / Context Analyzer (optional) */}
                  <div className="studio-subcard space-y-3 p-3.5 text-xs">
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
                      <label className="block flex-1 space-y-1">
                        <span className="font-medium text-brand-muted">{t["studio.movieTitleLabel"]}</span>
                        <input
                          type="text"
                          maxLength={200}
                          value={movieTitle}
                          onChange={(e) => {
                            setMovieTitle(e.target.value);
                            if (!e.target.value.trim()) setMovieContext(null);
                          }}
                          placeholder={t["studio.movieTitlePlaceholder"]}
                          className="studio-input !py-1.5 text-xs"
                        />
                      </label>
                      <button
                        type="button"
                        disabled={!movieTitle.trim() || movieLookupLoading}
                        onClick={() => void handleLookupMovieContext()}
                        className="studio-btn-secondary shrink-0 !px-3 !py-1.5 !text-xs disabled:opacity-45"
                      >
                        <IconSparkles className="h-3.5 w-3.5 text-[var(--alice-link)]" />
                        {movieLookupLoading ? t["studio.movieLookingUp"] : t["studio.movieLookupBtn"]}
                      </button>
                    </div>

                    {movieContext ? (
                      <div className="space-y-2 rounded-xl border border-[var(--alice-primary)]/40 bg-[var(--alice-surface-raised)] p-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-semibold text-[var(--alice-link)]">
                            {t["studio.movieVibeReady"]}: {movieContext.title}
                          </span>
                          <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                            <span className="rounded-full bg-[var(--alice-primary)]/15 px-2 py-0.5 uppercase text-[var(--alice-link)]">
                              {movieContext.genre}
                            </span>
                            <span className="rounded-full bg-[var(--alice-accent)]/20 px-2 py-0.5 text-[var(--alice-link)]">
                              {t["studio.movieSuggestedTone"]}: {movieContext.suggestedTone} · {movieContext.suggestedBgm}
                            </span>
                          </div>
                        </div>
                        {movieContext.vibeSummary ? (
                          <p className="text-brand-muted">{movieContext.vibeSummary}</p>
                        ) : null}
                        {movieContext.plotContext ? (
                          <p className="text-[11px] leading-relaxed text-brand-muted">
                            <strong className="text-brand-muted">{t["studio.moviePlotLabel"]}:</strong>{" "}
                            {movieContext.plotContext}
                          </p>
                        ) : null}
                        {movieContext.characters.length > 0 ? (
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-[11px] text-brand-muted">
                              {t["studio.movieCharactersLabel"]}:
                            </span>
                            {movieContext.characters.map((ch) => (
                              <span
                                key={ch}
                                className="rounded-full border border-white/15 bg-black/40 px-2 py-0.5 text-[10px] text-brand-muted"
                              >
                                {ch}
                              </span>
                            ))}
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                </div>
              ) : null}
            </div>

            <p className="text-xs text-brand-muted">{t["studio.copyright"]}</p>
          </div>
        ) : null}

        {/* STEP 2: Mode */}
        {step === 2 ? (
          <div className="space-y-4">
            <AliceMascotGuideCard step={2} mode={mode} locale={locale} />
            <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
              {STUDIO_MODE_METADATA.map(({ mode: m }) => {
                const locked = false;
                const Icon = modeIcons[m];
                return (
                  <button
                    key={m}
                    type="button"
                    aria-pressed={mode === m}
                    data-testid={`studio-mode-${m.toLowerCase()}`}
                    onClick={() => handleSelectMode(m)}
                    className={`studio-card w-full min-w-0 rounded-2xl p-4 text-left transition hover:border-[var(--alice-primary)] ${
                      mode === m ? "ring-2 ring-[var(--alice-primary)]" : ""
                    }`}
                  >
                    <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
                      <span className="inline-flex min-w-0 flex-1 flex-wrap items-center gap-2 font-semibold leading-relaxed text-[var(--alice-fg)]">
                        <Icon className={`h-4 w-4 shrink-0 ${mode === m ? "text-[var(--alice-primary)]" : "text-[var(--alice-muted)]"}`} />
                        <span className="min-w-0 break-words">{t[`studio.modeTitle.${m}`]}</span>
                      </span>
                      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                        <span className="alice-status-pill min-w-0 whitespace-normal break-words rounded-full px-2 py-0.5 text-[10px] font-medium leading-relaxed">
                          {m === "PRO"
                            ? "Visual Recap + Cuts"
                            : m === "AI"
                              ? "Narration Recap"
                              : m === "DUBBING"
                                ? "Multi-Speaker Dub"
                                : m === "SUBTITLE"
                                  ? "Video + Captions"
                                  : "BYOK / SRT"}
                        </span>
                        {m === "PRO" &&
                        mode === "PRO" &&
                        typeof sourcePrep?.clipCount === "number" &&
                        sourcePrep.clipCount > 0 ? (
                          <span className="studio-subcard rounded-full px-2 py-0.5 text-[10px] font-medium">
                            {translate(locale, "studio.proClipCount", {
                              count: sourcePrep.clipCount,
                            })}
                          </span>
                        ) : null}
                        {locked ? (
                          <span className="alice-accent-chip rounded-full px-2.5 py-0.5 text-[10px] font-medium">
                            {t["plans.buy"]}
                          </span>
                        ) : null}
                      </div>
                    </div>
                    <p className="mt-2 text-xs leading-relaxed text-[var(--alice-muted)]">
                      {t[`studio.modeDesc.${m}`]}
                    </p>
                  </button>
                );
              })}
            </div>
            {studioAccess.allowed && accountMode === "byok" ? (
              <ByokLocalDrawer
                locale={locale}
                open={byokDrawerOpen}
                onToggle={() => setByokDrawerOpen((v) => !v)}
                onKeysChange={(next) => {
                  setHasPrimaryByokKey(hasPrimaryAiByokKey(next));
                  if (preparedSource?.status === "READY" && hasPrimaryAiByokKey(next)) {
                    lastPrepKeyRef.current = null;
                    void triggerSourcePrep(
                      preparedSource.sourceId,
                      "MANUAL",
                      lang,
                      true,
                      movieTitle,
                      aiProvider,
                    );
                  }
                }}
              />
            ) : null}
            <div
              data-testid="step2-ai-engine-picker"
              className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-xl border border-white/10 bg-black/25 px-3 py-2 text-xs sm:px-3.5"
            >
              <span className="font-medium text-brand-muted">{t["studio.aiEngineLabel"]}</span>
              <select
                aria-label={t["studio.aiEngineLabel"]}
                value={aiProvider}
                onChange={(e) => {
                  const nextEngine = normalizeAiEngineChoice(e.target.value);
                  setAiProvider(nextEngine);
                  if (preparedSource?.status === "READY") {
                    lastPrepKeyRef.current = null;
                    if (sourcePrep?.status === "FAILED") {
                      void triggerSourcePrep(
                        preparedSource.sourceId,
                        mode,
                        lang,
                        true,
                        movieTitle,
                        nextEngine,
                      );
                    }
                  }
                }}
                className="studio-input !w-full min-w-0 !py-1.5 !text-xs sm:!w-auto sm:min-w-[200px]"
              >
                <option value="auto">{t["studio.aiEngineAuto"]}</option>
                <option value="gemini">{t["studio.aiEngineGemini"]}</option>
                <option value="groq">{t["studio.aiEngineGroq"]}</option>
                <option value="openrouter">{t["studio.aiEngineOpenRouter"]}</option>
                <option value="openai">{t["studio.aiEngineOpenAI"]}</option>
              </select>
            </div>
            {prepStatusBanner}

            {/* Collapsed-by-default Voice, BGM & Look (Optional) drawer */}
            <div className="studio-subcard overflow-hidden border-white/10">
              <button
                type="button"
                data-testid="customize-voice-look-toggle"
                aria-expanded={customizeVoiceLookOpen}
                onClick={() => setCustomizeVoiceLookOpen((v) => !v)}
                className="flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left text-xs font-medium text-brand-muted hover:text-brand-foreground"
              >
                <span className="flex flex-wrap items-center gap-2">
                  <IconSliders className="h-3.5 w-3.5 text-[var(--alice-link)]" />
                  <span>{t["studio.customizeVoiceLookToggle"]}</span>
                  <span className="rounded-full border border-white/15 bg-white/5 px-2 py-0.5 text-[10px] text-brand-muted">
                    {lang.toUpperCase()} · {look.ratio} · {look.quality}
                  </span>
                </span>
                <span className="text-[11px] text-brand-muted">
                  {customizeVoiceLookOpen ? "▲" : "▼"}
                </span>
              </button>

              {customizeVoiceLookOpen ? (
                <div className="space-y-5 border-t border-white/10 p-4">
                  <div
                    className={`rounded-xl border px-3.5 py-2.5 text-xs ${
                      mode === "PRO"
                        ? "border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 text-[var(--alice-link)]"
                        : mode === "AI"
                          ? "border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 text-[var(--alice-link)]"
                          : mode === "DUBBING"
                            ? "border-violet-500/35 bg-violet-500/10 text-violet-100"
                            : mode === "SUBTITLE"
                              ? "border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 text-[var(--alice-link)]"
                              : "border-white/15 bg-white/[0.04] text-brand-muted"
                    }`}
                  >
                    {mode === "SUBTITLE"
                      ? t["studio.modeSubtitleNotice"]
                      : mode === "MANUAL"
                        ? t["studio.modeManualNotice"]
                        : mode === "DUBBING"
                          ? t["studio.modeDesc.DUBBING"]
                          : mode === "PRO"
                            ? t["studio.modeProNote"]
                            : t["studio.modeAiNote"]}
                  </div>

                  <div className="grid gap-4 sm:grid-cols-2">
              <label className="block space-y-1.5 text-xs">
                <span className="font-medium text-brand-muted">{t["studio.langLabel"]}</span>
                <select
                  value={lang}
                  onChange={(e) => setLang(e.target.value as typeof lang)}
                  className="studio-input"
                >
                  <option value="my">Burmese (my)</option>
                  <option value="en">English (en)</option>
                </select>
              </label>

              {mode !== "SUBTITLE" ? (
                <label className="block space-y-1.5 text-xs">
                  <span className="font-medium text-brand-muted">{t["studio.povLabel"]}</span>
                  <select
                    value={narrativePov}
                    onChange={(e) => {
                      const next = e.target.value as NarrativePov;
                      setNarrativePov(next);
                      setLook((prev) => ({ ...prev, narrativePov: next }));
                    }}
                    className="studio-input"
                  >
                    <option value="third_person">{t["studio.pov.third_person"]}</option>
                    <option value="first_person">{t["studio.pov.first_person"]}</option>
                    <option value="multi_character">{t["studio.pov.multi_character"]}</option>
                  </select>
                </label>
              ) : null}

              <label className="block space-y-1.5 text-xs">
                <span className="font-medium text-brand-muted">{t["studio.subLangLabel"]}</span>
                <select
                  value={look.subtitleLang ?? "same"}
                  onChange={(e) =>
                    setLook((prev) => ({
                      ...prev,
                      subtitleLang: e.target.value as Look["subtitleLang"],
                    }))
                  }
                  className="studio-input"
                >
                  {SUBTITLE_LANGUAGES.map((sub) => (
                    <option key={sub} value={sub}>
                      {sub === "my"
                        ? t["studio.subLangMy"]
                        : sub === "en"
                          ? t["studio.subLangEn"]
                          : sub === "dual"
                            ? t["studio.subLangDual"]
                            : sub === "none"
                              ? t["studio.subLangNone"]
                              : t["studio.subLangSame"]}
                    </option>
                  ))}
                </select>
              </label>

              {mode === "AI" || mode === "PRO" ? (
                <label className="block space-y-1.5 text-xs">
                  <span className="font-medium text-brand-muted">{t["studio.voiceLabel"]}</span>
                  <select
                    value={voiceId}
                    onChange={(e) => setVoiceId(e.target.value)}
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
                      {voices.map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.name} ({v.gender})
                        </option>
                      ))}
                    </optgroup>
                  </select>
                </label>
              ) : mode === "MANUAL" ? (
                <label className="block space-y-1.5 text-xs">
                  <span className="font-medium text-brand-muted">{t["studio.modeManualVoiceLabel"]}</span>
                  <select
                    value={voiceId}
                    onChange={(e) => {
                      const nextV = e.target.value;
                      setVoiceId(nextV);
                      if (nextV !== "none") setPreferAudio(false);
                    }}
                    className="studio-input"
                  >
                    <option value="none">{t["studio.noVoiceSubtitlesOnly"]}</option>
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
                      {voices.map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.name} ({v.gender})
                        </option>
                      ))}
                    </optgroup>
                  </select>
                </label>
              ) : null}

              {mode !== "SUBTITLE" ? (
                <div className="space-y-2">
                  <label className="block space-y-1.5 text-xs">
                    <span className="font-medium text-brand-muted">TTS provider</span>
                    <select
                      value={ttsProvider}
                      onChange={(event) => setTtsProvider(event.target.value as "auto" | "elevenlabs")}
                      className="studio-input"
                    >
                      <option value="auto">Automatic / saved voice</option>
                      <option value="elevenlabs">ElevenLabs existing voice</option>
                    </select>
                  </label>
                  {ttsProvider === "elevenlabs" ? (
                    <div className="flex items-end gap-2">
                      <label className="block min-w-0 flex-1 space-y-1.5 text-xs">
                        <span className="font-medium text-brand-muted">Existing Voice ID</span>
                        <input
                          value={existingElevenLabsVoiceId}
                          onChange={(event) => setExistingElevenLabsVoiceId(event.target.value.trim())}
                          placeholder="Paste your ElevenLabs Voice ID"
                          maxLength={64}
                          autoComplete="off"
                          className="studio-input w-full font-mono"
                        />
                      </label>
                      <button
                        type="button"
                        onClick={() => void handlePreviewVoice(existingElevenLabsVoiceId, "elevenlabs")}
                        disabled={!/^[a-zA-Z0-9_-]{10,64}$/.test(existingElevenLabsVoiceId) || previewLoading}
                        className="studio-btn-secondary shrink-0 !px-3 !py-2 !text-xs disabled:opacity-50"
                      >
                        {previewLoading ? "Testing…" : "Test Voice"}
                      </button>
                    </div>
                  ) : null}
                </div>
              ) : null}

              {mode === "PRO" ? (
                <label className="block space-y-1.5 text-xs">
                  <span className="font-medium text-brand-muted">{t["studio.targetLengthLabel"]}</span>
                  <select
                    value={look.targetLength ?? "standard"}
                    onChange={(e) =>
                      setLook((prev) => ({
                        ...prev,
                        targetLength: e.target.value as Look["targetLength"],
                      }))
                    }
                    className="studio-input"
                  >
                    {TARGET_LENGTHS.map((tl) => (
                      <option key={tl} value={tl}>
                        {tl === "short"
                          ? t["studio.targetLengthShort"]
                          : tl === "extended"
                            ? t["studio.targetLengthExtended"]
                            : t["studio.targetLengthStandard"]}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
            </div>

            {mode === "DUBBING" ? (
              <div className="studio-subcard space-y-4 border-violet-500/35 p-4 text-xs">
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <span className="block font-medium text-[var(--alice-link)]">
                      {t["studio.dubbing.maleVoiceLabel"]}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <select
                        value={look.dubbingVoices.maleVoiceId}
                        onChange={(e) =>
                          setLook((prev) => ({
                            ...prev,
                            dubbingVoices: {
                              ...prev.dubbingVoices,
                              maleVoiceId: e.target.value,
                            },
                          }))
                        }
                        className="studio-input !py-1.5 flex-1"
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
                          {voices.map((v) => (
                            <option key={v.id} value={v.id}>
                              {v.name} ({v.gender})
                            </option>
                          ))}
                        </optgroup>
                      </select>
                      <button
                        type="button"
                        disabled={previewLoading}
                        onClick={() => void handlePreviewVoice(look.dubbingVoices.maleVoiceId)}
                        className="studio-btn-secondary shrink-0 !px-2.5 !py-1.5 !text-[11px]"
                        title={t["studio.previewVoice"]}
                      >
                        <IconPlay className="h-3.5 w-3.5 text-[var(--alice-link)]" />
                      </button>
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <span className="block font-medium text-[var(--alice-link)]">
                      {t["studio.dubbing.femaleVoiceLabel"]}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <select
                        value={look.dubbingVoices.femaleVoiceId}
                        onChange={(e) =>
                          setLook((prev) => ({
                            ...prev,
                            dubbingVoices: {
                              ...prev.dubbingVoices,
                              femaleVoiceId: e.target.value,
                            },
                          }))
                        }
                        className="studio-input !py-1.5 flex-1"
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
                          {voices.map((v) => (
                            <option key={v.id} value={v.id}>
                              {v.name} ({v.gender})
                            </option>
                          ))}
                        </optgroup>
                      </select>
                      <button
                        type="button"
                        disabled={previewLoading}
                        onClick={() => void handlePreviewVoice(look.dubbingVoices.femaleVoiceId)}
                        className="studio-btn-secondary shrink-0 !px-2.5 !py-1.5 !text-[11px]"
                        title={t["studio.previewVoice"]}
                      >
                        <IconPlay className="h-3.5 w-3.5 text-[var(--alice-link)]" />
                      </button>
                    </div>
                  </div>
                </div>

                <div className="grid items-center gap-3 sm:grid-cols-2">
                  <label className="block space-y-1.5">
                    <span className="font-medium text-brand-muted">
                      {t["studio.dubbing.narratorVoiceLabel"]}
                    </span>
                    <select
                      value={look.dubbingVoices.narratorVoiceId ?? ""}
                      onChange={(e) =>
                        setLook((prev) => ({
                          ...prev,
                          dubbingVoices: {
                            ...prev.dubbingVoices,
                            narratorVoiceId: e.target.value || undefined,
                          },
                        }))
                      }
                      className="studio-input !py-1.5"
                    >
                      <option value="">{t["studio.dubbing.speakerMale"]} (default)</option>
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
                        {voices.map((v) => (
                          <option key={v.id} value={v.id}>
                            {v.name} ({v.gender})
                          </option>
                        ))}
                      </optgroup>
                    </select>
                  </label>

                  <label className="flex items-center gap-2 pt-4 text-xs text-brand-muted">
                    <input
                      type="checkbox"
                      checked={look.dubbingVoices.duckOriginalAudio !== false}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setLook((prev) => ({
                          ...prev,
                          originalAudio: checked ? "duck" : "mute",
                          dubbingVoices: {
                            ...prev.dubbingVoices,
                            duckOriginalAudio: checked,
                          },
                        }));
                      }}
                      className="h-4 w-4 accent-violet-500"
                    />
                    <span>{t["studio.dubbing.ambienceLabel"]}</span>
                  </label>
                </div>

                {/* Dialogue Speaker Cue List */}
                <div className="space-y-2 border-t border-white/10 pt-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-violet-200">
                      {translate(locale, "studio.dubbing.previewTitle", {
                        count: dubbingCues.length,
                      })}
                    </span>
                    {previewAudioUrl && !previewPlaying ? (
                      <audio controls src={previewAudioUrl} className="h-7 max-w-xs" />
                    ) : null}
                  </div>
                  {dubbingCues.length === 0 ? (
                    <p className="text-[11px] text-brand-muted">{t["studio.dubbing.previewEmpty"]}</p>
                  ) : (
                    <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
                      {dubbingCues.map((cue, idx) => {
                        const nextSpeaker = (): DubbingSpeaker =>
                          cue.speaker === "MALE"
                            ? "FEMALE"
                            : cue.speaker === "FEMALE"
                              ? "NARRATOR"
                              : "MALE";
                        const speakerBadgeClass =
                          cue.speaker === "FEMALE"
                            ? "border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 text-[var(--alice-link)] hover:bg-[var(--alice-primary)]/15"
                            : cue.speaker === "NARRATOR"
                              ? "border-[var(--alice-accent)]/55 bg-[var(--alice-accent)]/20 text-[var(--alice-link)] hover:bg-[var(--alice-accent)]/20"
                              : "border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 text-[var(--alice-link)] hover:bg-[var(--alice-primary)]/15";
                        return (
                          <div
                            key={`${cue.index}-${idx}`}
                            className="space-y-1.5 rounded-xl border border-white/10 bg-black/35 p-2.5"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setDubbingCues((prev) =>
                                      prev.map((item, i) =>
                                        i === idx ? { ...item, speaker: nextSpeaker() } : item,
                                      ),
                                    )
                                  }
                                  className={`rounded-md border px-2 py-0.5 text-[10px] font-semibold transition ${speakerBadgeClass}`}
                                >
                                  {t[`studio.dubbing.speaker${cue.speaker === "FEMALE" ? "Female" : cue.speaker === "NARRATOR" ? "Narrator" : "Male"}`]}
                                </button>
                                <span className="font-mono text-[10px] tabular-nums text-brand-muted">
                                  {cue.start.toFixed(1)}s → {cue.end.toFixed(1)}s
                                </span>
                              </div>
                              <span className="max-w-[260px] truncate text-[10px] text-brand-muted">
                                {cue.originalText}
                              </span>
                            </div>
                            <input
                              type="text"
                              value={cue.translatedText}
                              onChange={(e) =>
                                setDubbingCues((prev) =>
                                  prev.map((item, i) =>
                                    i === idx ? { ...item, translatedText: e.target.value } : item,
                                  ),
                                )
                              }
                              className="studio-input !py-1 text-xs"
                            />
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            ) : null}

            {(mode === "AI" || mode === "PRO" || mode === "DUBBING" || (mode === "MANUAL" && voiceId !== "none")) ? (
              <div className="studio-subcard space-y-3.5 p-3.5 text-xs">
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="block space-y-1.5">
                    <span className="font-medium text-brand-muted">{t["studio.voiceGenreLabel"]}</span>
                    <select
                      value={look.voiceGenre ?? "auto"}
                      onChange={(e) =>
                        setLook((prev) => ({
                          ...prev,
                          voiceGenre: e.target.value as Look["voiceGenre"],
                        }))
                      }
                      className="studio-input !py-1.5"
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

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="font-medium text-brand-muted">{t["studio.speechRateLabel"]}</span>
                      <span className="font-mono text-[11px] tabular-nums text-[var(--alice-link)]">
                        {(look.speechRate ?? 1).toFixed(2)}x
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {SPEECH_SPEED_PRESETS.map((sp) => (
                        <button
                          key={sp.id}
                          type="button"
                          onClick={() =>
                            setLook((prev) => ({ ...prev, speechRate: sp.rate }))
                          }
                          className={`rounded-lg border px-2 py-1 text-[11px] font-medium transition ${
                            Math.abs((look.speechRate ?? 1) - sp.rate) < 0.03
                              ? "border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 text-brand-foreground"
                              : "border-white/15 bg-black/40 text-brand-muted hover:text-white"
                          }`}
                        >
                          {sp.label}
                        </button>
                      ))}
                    </div>
                    <input
                      type="range"
                      min={0.85}
                      max={1.3}
                      step={0.05}
                      value={Math.max(0.85, Math.min(1.3, look.speechRate ?? 1))}
                      onChange={(e) =>
                        setLook((prev) => ({
                          ...prev,
                          speechRate: Number(e.target.value),
                        }))
                      }
                      className="w-full accent-rose-500"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-3 border-t border-white/10 pt-3">
                  <button
                    type="button"
                    disabled={previewLoading}
                    onClick={() => void handlePreviewVoice()}
                    className={`studio-btn-secondary !text-xs ${
                      previewPlaying ? "!border-[var(--alice-primary)]/40 !bg-[var(--alice-primary)]/15 !text-[var(--alice-link)]" : ""
                    }`}
                  >
                    <IconPlay className="h-3.5 w-3.5 text-[var(--alice-link)]" />
                    {previewLoading
                      ? t["studio.previewing"]
                      : previewPlaying
                        ? t["studio.previewPlaying"]
                        : t["studio.previewVoice"]}
                  </button>
                  {previewAudioUrl && !previewPlaying ? (
                    <audio controls src={previewAudioUrl} className="h-8 max-w-xs" />
                  ) : null}
                </div>

                <div className="grid gap-3 border-t border-white/10 pt-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-brand-muted">{t["studio.bgmFreeLabel"]}</span>
                      {movieContext?.suggestedBgm && movieContext.suggestedBgm !== "none" ? (
                        <span className="rounded bg-[var(--alice-accent)]/20 px-1.5 py-0.5 text-[10px] text-[var(--alice-link)]">
                          {t["studio.bgmSuggestedBadge"]}
                        </span>
                      ) : null}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <select
                        value={normalizeBgmPreset(look.bgm.preset)}
                        onChange={(e) => {
                          stopStep3BgmPreview();
                          setLook((prev) => ({
                            ...prev,
                            bgm: {
                              ...prev.bgm,
                              preset: e.target.value as Look["bgm"]["preset"],
                            },
                          }));
                        }}
                        className="studio-input !py-1.5 flex-1"
                      >
                        {GENRE_BGM_PRESETS.map((b) => (
                          <option key={b} value={b}>
                            {b === "horror-ambient"
                              ? t["studio.bgmPresetHorror"]
                              : b === "romance-piano"
                                ? t["studio.bgmPresetRomance"]
                                : b === "action-pulse"
                                  ? t["studio.bgmPresetAction"]
                                  : b === "mystery-pad"
                                    ? t["studio.bgmPresetMystery"]
                                    : t["studio.bgmPresetNone"]}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        disabled={normalizeBgmPreset(look.bgm.preset) === "none"}
                        onClick={toggleStep3BgmPreview}
                        className="shrink-0 rounded-lg border border-white/15 bg-black/50 px-2.5 py-1.5 text-[11px] font-medium text-brand-muted hover:border-[var(--alice-primary)]/40 disabled:opacity-40"
                      >
                        {step3BgmPlaying ? `■ ${t["studio.bgmStopBtn"]}` : `▶ ${t["studio.bgmPreviewBtn"]}`}
                      </button>
                    </div>
                  </div>

                  {normalizeBgmPreset(look.bgm.preset) !== "none" ? (
                    <div className="space-y-1.5">
                      <span className="block text-brand-muted">
                        {t["studio.bgmVolumeLabel"]} ({Math.round(look.bgm.volume * 100)}%)
                      </span>
                      <input
                        type="range"
                        min={0}
                        max={0.6}
                        step={0.05}
                        value={look.bgm.volume}
                        onChange={(e) =>
                          setLook((prev) => ({
                            ...prev,
                            bgm: { ...prev.bgm, volume: Number(e.target.value) },
                          }))
                        }
                        className="w-full accent-rose-500"
                      />
                      <label className="flex items-center gap-2 text-[11px] text-brand-muted">
                        <input
                          type="checkbox"
                          checked={look.bgm.autoDuck !== false}
                          onChange={(e) =>
                            setLook((prev) => ({
                              ...prev,
                              bgm: { ...prev.bgm, autoDuck: e.target.checked },
                            }))
                          }
                          className="h-3.5 w-3.5 accent-rose-500"
                        />
                        <span>{t["studio.bgmAutoDuckLabel"]}</span>
                      </label>
                    </div>
                  ) : null}
                </div>
              </div>
            ) : null}
                  <LookEditor
                    locale={locale}
                    lang={lang}
                    look={look}
                    onChange={(nextLook) => {
                      if (nextLook.blurSourceSubs !== look.blurSourceSubs) {
                        userEditedBlurSubsRef.current = true;
                      }
                      setLook(nextLook);
                    }}
                    fonts={fonts}
                    mode={mode}
                    suggestedBgm={movieContext?.suggestedBgm ?? null}
                    movieTitle={movieTitle}
                    movieContext={movieContext}
                    proClipCount={
                      mode === "PRO" ? (sourcePrep?.clipCount ?? activeJob?.clipCount ?? null) : null
                    }
                  />
                  <div>
                    <button
                      type="button"
                      onClick={() => void handleSaveDefaults()}
                      className="studio-btn-secondary !text-xs"
                    >
                      {t["studio.saveDefaults"]}
                    </button>
                  </div>
                </div>
              ) : null}
            </div>

            {/* Collapsed-by-default Advanced / Translation Glossary (Keep Names lock) */}
            <div className="studio-subcard overflow-hidden border-white/10">
              <button
                type="button"
                data-testid="step2-glossary-toggle"
                aria-expanded={step2GlossaryOpen}
                onClick={() => setStep2GlossaryOpen((v) => !v)}
                className="flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left text-xs font-medium text-brand-muted hover:text-brand-foreground"
              >
                <span className="flex flex-wrap items-center gap-2">
                  <IconSliders className="h-3.5 w-3.5 text-[var(--alice-link)]" />
                  <span>{t["studio.step2GlossaryToggle"]}</span>
                  {parsedKeepNames.length > 0 ? (
                    <span className="rounded-full border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-2 py-0.5 text-[10px] text-[var(--alice-link)]">
                      {parsedKeepNames.length} locked
                    </span>
                  ) : null}
                </span>
                <span className="text-[11px] text-brand-muted">
                  {step2GlossaryOpen ? "▲" : "▼"}
                </span>
              </button>

              {step2GlossaryOpen ? (
                <div className="space-y-2.5 border-t border-white/10 p-4 text-xs">
                  <label className="block space-y-1">
                    <span className="font-medium text-brand-muted">
                      {t["studio.keepNamesTitle"]}
                    </span>
                    <p className="text-[11px] text-brand-muted">{t["studio.keepNamesHint"]}</p>
                    <input
                      type="text"
                      data-testid="studio-keep-names-input"
                      value={keepNamesText}
                      onChange={(e) => setKeepNamesText(e.target.value)}
                      placeholder={t["studio.keepNamesPlaceholder"]}
                      className="studio-input !py-1.5 text-xs"
                    />
                  </label>
                  {parsedKeepNames.length === 0 ? (
                    <p className="text-[11px] text-brand-muted">{t["studio.keepNamesEmpty"]}</p>
                  ) : (
                    <div className="flex flex-wrap gap-1.5">
                      {parsedKeepNames.map((term) => (
                        <span
                          key={term}
                          className="rounded-full border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-2.5 py-0.5 text-[11px] font-medium text-[var(--alice-link)]"
                        >
                          {term}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              ) : null}
            </div>
          </div>
        ) : null}

        {/* STEP 3: Export */}
        {step === 3 ? (
          <div className="space-y-4">
            <AliceMascotGuideCard step={3} mode={mode} locale={locale} />
            <section className="studio-subcard space-y-2.5 p-3.5" aria-label={t["studio.doNotDisturbTitle"]}>
              <div>
                <h3 className="text-xs font-semibold text-brand-foreground">{t["studio.doNotDisturbTitle"]}</h3>
                <p className="mt-0.5 text-[11px] text-brand-muted">{t["studio.doNotDisturbDesc"]}</p>
              </div>
              <label className="flex items-center gap-2 text-xs text-brand-foreground">
                <input type="checkbox" checked={look.doNotDisturbAutoRetry} onChange={(e) => setLook((prev) => ({ ...prev, doNotDisturbAutoRetry: e.target.checked }))} />
                {t["studio.doNotDisturbEnabled"]}
              </label>
              <label className="flex items-center gap-2 text-xs text-brand-foreground">
                <input type="checkbox" checked={look.skipSilentOrBgmSegments} onChange={(e) => setLook((prev) => ({ ...prev, skipSilentOrBgmSegments: e.target.checked }))} />
                {t["studio.skipBgmSegments"]}
              </label>
            </section>
            {prepStatusBanner}

            {step5Mismatch?.exceedsThreshold && look.durationFitMode !== "extend_video" ? (
              <div className="studio-subcard space-y-2.5 border-[var(--alice-accent)]/55 bg-[var(--alice-accent)]/20 p-4 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="flex items-center gap-2 font-semibold text-[var(--alice-link)]">
                    <IconAlert className="h-4 w-4 text-[var(--alice-link)]" />
                    {t["studio.mismatchTitle"]} (+{step5Mismatch.excessPercent}%)
                  </span>
                  <span className="font-mono text-[11px] text-brand-muted">
                    {t["studio.mismatchSourceLabel"]}: {Math.round(step5Mismatch.sourceDurationSec)}s ·{" "}
                    {t["studio.mismatchNarrationLabel"]}: ~{Math.round(step5Mismatch.narrationDurationSec)}s
                  </span>
                </div>
                <p className="text-[var(--alice-link)]">
                  {translate(locale, "studio.mismatchDesc", { pct: step5Mismatch.excessPercent })}
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setLook((prev) => ({
                        ...prev,
                        speechRate: step5Mismatch.recommendedSpeechRate,
                        durationFitMode: "speed_up",
                      }))
                    }
                    className="studio-btn-secondary !border-[var(--alice-accent)]/55 !px-2.5 !py-1 !text-[11px] !text-[var(--alice-link)]"
                  >
                    {translate(locale, "studio.mismatchSpeedUpBtn", {
                      rate: step5Mismatch.recommendedSpeechRate,
                    })}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setLook((prev) => ({
                        ...prev,
                        durationFitMode: "extend_video",
                      }))
                    }
                    className="studio-btn-secondary !border-[var(--alice-primary)]/40 !px-2.5 !py-1 !text-[11px] !text-[var(--alice-link)]"
                  >
                    {t["studio.mismatchExtendBtn"]}
                  </button>
                </div>
              </div>
            ) : look.durationFitMode === "extend_video" ? (
              <div className="rounded-xl border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-3.5 py-2 text-xs text-[var(--alice-link)]">
                {t["studio.mismatchExtendedNote"]}
              </div>
            ) : null}
            <div className="studio-subcard grid gap-3 p-4 text-xs sm:grid-cols-2 lg:grid-cols-5">
              <div>
                <span className="text-brand-muted">{t["studio.modeLabel"]}</span>
                <p className="mt-0.5 font-semibold text-brand-foreground">{mode}</p>
              </div>
              <div>
                <span className="text-brand-muted">{t["studio.langLabel"]}</span>
                <p className="mt-0.5 font-semibold uppercase text-brand-foreground">{lang}</p>
              </div>
              <div>
                <span className="text-brand-muted">{t["studio.voiceLabel"]}</span>
                <p className="mt-0.5 truncate font-semibold text-brand-foreground">
                  {mode === "DUBBING"
                    ? `M: ${
                        voiceProfiles.find((p) => p.id === look.dubbingVoices.maleVoiceId)?.name ??
                        voices.find((v) => v.id === look.dubbingVoices.maleVoiceId)?.name ??
                        look.dubbingVoices.maleVoiceId
                      } / F: ${
                        voiceProfiles.find((p) => p.id === look.dubbingVoices.femaleVoiceId)?.name ??
                        voices.find((v) => v.id === look.dubbingVoices.femaleVoiceId)?.name ??
                        look.dubbingVoices.femaleVoiceId
                      }`
                    : mode === "AI" || mode === "PRO" || (mode === "MANUAL" && voiceId !== "none")
                      ? voiceProfiles.find((p) => p.id === voiceId)?.name ??
                        voices.find((v) => v.id === voiceId)?.name ??
                        voiceId
                      : t["studio.origAudioKeep"]}
                </p>
              </div>
              <div>
                <span className="text-brand-muted">{t["studio.ratioLabel"]}</span>
                <p className="mt-0.5 font-semibold text-brand-foreground">
                  {look.ratio} · {look.frameBg === "blur_fill" ? "Blur" : look.layout === "fb_poster_bg" ? "Poster" : "Crop"} · {look.quality}
                </p>
              </div>
              <div>
                <span className="text-brand-muted">{t["studio.estCost"]}</span>
                <p className="mt-0.5 font-semibold text-[var(--alice-link)]">{costEstimate}</p>
              </div>
            </div>

            {activePath ? (
              <p className="text-xs text-brand-muted">
                {activePath === "AUDIO" ? t["studio.pathAudio"] : t["studio.pathVideo"]}
              </p>
            ) : null}

            {extracting ? (
              <p className="text-xs text-[var(--alice-link)]">{t["studio.extractingAudio"]}</p>
            ) : null}

            {progress ? (
              <div className="studio-subcard space-y-2 p-3.5">
                <div className="flex justify-between text-xs tabular-nums text-brand-muted">
                  <span>
                    {progress.percent}% ({Math.round(progress.received / 1024)} /{" "}
                    {Math.round(progress.total / 1024)} KB)
                  </span>
                  {progress.retrying ? <span className="text-[var(--alice-link)]">{t["common.retry"]}</span> : null}
                </div>
                <div className="h-2 overflow-hidden rounded-full bg-white/10">
                  <div
                    className="h-full bg-gradient-to-r from-rose-500 to-fuchsia-500 transition-all"
                    style={{ width: `${progress.percent}%` }}
                  />
                </div>
              </div>
            ) : null}

            <div className="studio-subcard flex flex-wrap items-center justify-between gap-3 p-3.5 text-xs">
              <div className="space-y-0.5">
                <span className="font-semibold text-brand-muted">{t["studio.splitPartsLabel"]}</span>
                <p className="text-[11px] text-brand-muted">
                  {look.splitMode === "3min"
                    ? t["studio.splitParts3Min"]
                    : t["studio.splitPartsOff"]}
                </p>
              </div>
              <div className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-black/40 p-1 sm:w-auto">
                <button
                  type="button"
                  data-testid="split-mode-none"
                  onClick={() =>
                    setLook((prev) => ({ ...prev, splitMode: "none", chunkSeconds: 0 }))
                  }
                  className={`min-h-10 flex-1 rounded-lg px-2.5 py-1.5 text-[11px] font-medium transition sm:flex-none sm:px-3 ${
                    (look.splitMode ?? "none") !== "3min"
                      ? "bg-[var(--alice-primary)]/15 text-brand-foreground"
                      : "text-brand-muted hover:text-brand-foreground"
                  }`}
                >
                  {t["studio.splitPartsOff"]}
                </button>
                <button
                  type="button"
                  data-testid="split-mode-3min"
                  onClick={() =>
                    setLook((prev) => ({ ...prev, splitMode: "3min", chunkSeconds: 180 }))
                  }
                  className={`min-h-10 flex-1 rounded-lg px-2.5 py-1.5 text-[11px] font-medium transition sm:flex-none sm:px-3 ${
                    look.splitMode === "3min"
                      ? "bg-[var(--alice-primary)]/15 text-brand-foreground"
                      : "text-brand-muted hover:text-brand-foreground"
                  }`}
                >
                  {t["studio.splitParts3Min"]}
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              {preparedSource?.status === "READY" ? (
                <button
                  type="button"
                  disabled={submitting || uploading}
                  onClick={() => void handleStart()}
                  className="studio-btn-primary"
                >
                  <IconSparkles className="h-4 w-4" />
                  {submitting ? t["studio.startingPipeline"] : t["studio.startProcessing"]}
                </button>
              ) : sourceTab === "file" ? (
                <>
                  <button
                    type="button"
                    disabled={!file || uploading || submitting}
                    onClick={() => void handleStart()}
                    className="studio-btn-primary"
                  >
                    <IconSparkles className="h-4 w-4" />
                    {uploading || submitting ? t["studio.startingPipeline"] : t["studio.startProcessing"]}
                  </button>
                  {uploading ? (
                    <button
                      type="button"
                      onClick={() => abortRef.current?.abort()}
                      className="studio-btn-secondary"
                    >
                      {t["studio.pauseUpload"]}
                    </button>
                  ) : null}
                </>
              ) : (
                <button
                  type="button"
                  disabled={
                    submitting ||
                    uploading ||
                    preparedSource?.status === "DOWNLOADING" ||
                    !linkUrl.trim()
                  }
                  onClick={() => void handleSubmitLink()}
                  className="studio-btn-primary"
                >
                  <IconSparkles className="h-4 w-4" />
                  {submitting ? t["studio.startingPipeline"] : t["studio.submitLink"]}
                </button>
              )}
            </div>

            {/* Collapsed-by-default Advanced / Render & Burmese Lexicon drawer */}
            <div className="studio-subcard overflow-hidden border-white/10">
              <button
                type="button"
                data-testid="advanced-export-toggle"
                aria-expanded={advancedExportOpen}
                onClick={() => setAdvancedExportOpen((v) => !v)}
                className="flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left text-xs font-medium text-brand-muted hover:text-brand-foreground"
              >
                <span className="flex flex-wrap items-center gap-2">
                  <IconSliders className="h-3.5 w-3.5 text-brand-muted" />
                  <span>{t["studio.advancedExportToggle"]}</span>
                  {renderOverride !== "auto" || burmeseLexicon.length > 0 ? (
                    <span className="rounded-full border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-2 py-0.5 text-[10px] text-[var(--alice-link)]">
                      {renderOverride !== "auto" ? renderOverride : ""}
                      {renderOverride !== "auto" && burmeseLexicon.length > 0 ? " · " : ""}
                      {burmeseLexicon.length > 0 ? `${burmeseLexicon.length} lexicon` : ""}
                    </span>
                  ) : null}
                </span>
                <span className="text-[11px] text-brand-muted">
                  {advancedExportOpen ? "▲" : "▼"}
                </span>
              </button>

              {advancedExportOpen ? (
                <div className="space-y-4 border-t border-white/10 p-4 text-xs">
                  {/* Export Mode & Freeze-Only Smart Sync */}
                  <div className="space-y-3 rounded-xl border border-white/10 bg-black/30 p-3 text-xs">
                    <div className="space-y-1.5">
                      <label className="font-medium text-brand-foreground">
                        {t["studio.exportModeLabel"]}
                      </label>
                      <div className="grid gap-1.5 sm:grid-cols-3">
                        {(
                          [
                            { id: "full_mp4", label: t["studio.exportModeFullMp4"], fast: false },
                            { id: "audio_srt", label: t["studio.exportModeAudioSrt"], fast: true },
                            { id: "script_srt", label: t["studio.exportModeScriptSrt"], fast: true },
                          ] as const
                        ).map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() =>
                              setLook((prev) => ({ ...prev, exportMode: opt.id }))
                            }
                            className={`flex flex-col items-start gap-1 rounded-lg border px-2.5 py-2 text-left transition ${
                              (look.exportMode ?? "full_mp4") === opt.id
                                ? "border-[var(--alice-primary)]/50 bg-[var(--alice-primary)]/15 text-brand-foreground"
                                : "border-white/10 bg-white/[0.02] text-brand-muted hover:text-brand-foreground"
                            }`}
                          >
                            <span className="font-medium">{opt.label}</span>
                            {opt.fast ? (
                              <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] text-emerald-300">
                                Lightweight Cloud
                              </span>
                            ) : null}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="space-y-1.5 border-t border-white/10 pt-2.5">
                      <label className="font-medium text-brand-foreground">
                        {t["studio.syncModeLabel"]}
                      </label>
                      <div className="grid gap-1.5 sm:grid-cols-2">
                        {(
                          [
                            { id: "freeze", label: t["studio.syncModeFreeze"] },
                            { id: "slowmo", label: t["studio.syncModeSlowmo"] },
                          ] as const
                        ).map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() =>
                              setLook((prev) => ({ ...prev, syncMode: opt.id }))
                            }
                            className={`rounded-lg border px-2.5 py-1.5 text-left transition ${
                              (look.syncMode ?? "freeze") === opt.id
                                ? "border-[var(--alice-primary)]/50 bg-[var(--alice-primary)]/15 text-brand-foreground"
                                : "border-white/10 bg-white/[0.02] text-brand-muted hover:text-brand-foreground"
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>

                      {(look.syncMode ?? "freeze") === "freeze" ? (
                        <div className="flex items-center justify-between gap-3 pt-1">
                          <span className="text-[11px] text-brand-muted">
                            {t["studio.maxFreezeSecLabel"]}:{" "}
                            <strong className="text-brand-foreground">
                              {(look.maxFreezeSec ?? 2.5).toFixed(1)}s
                            </strong>
                          </span>
                          <input
                            type="range"
                            min={1.0}
                            max={5.0}
                            step={0.5}
                            value={look.maxFreezeSec ?? 2.5}
                            onChange={(e) =>
                              setLook((prev) => ({
                                ...prev,
                                maxFreezeSec: Number(e.target.value),
                              }))
                            }
                            className="w-36 accent-rose-500"
                          />
                        </div>
                      ) : null}
                    </div>
                  </div>

                  <RenderEnginePicker
                    locale={locale}
                    value={renderOverride}
                    onChange={setRenderOverride}
                    isLinkSource={sourceTab === "link" || preparedSource?.kind === "LINK"}
                  />

                  <div className="space-y-2.5 border-t border-white/10 pt-3">
                    <div>
                      <span className="block font-medium text-brand-muted">
                        {t["studio.burmeseLexiconTitle"]}
                      </span>
                      <p className="mt-0.5 text-[11px] text-brand-muted">
                        {t["studio.burmeseLexiconHint"]}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-end gap-2">
                      <label className="min-w-[130px] flex-1 space-y-1">
                        <span className="text-brand-muted">{t["studio.reviewCharFrom"]}</span>
                        <input
                          type="text"
                          value={lexiconFrom}
                          onChange={(e) => setLexiconFrom(e.target.value)}
                          placeholder="John"
                          className="studio-input !py-1.5 text-xs"
                        />
                      </label>
                      <label className="min-w-[130px] flex-1 space-y-1">
                        <span className="text-brand-muted">{t["studio.reviewCharTo"]}</span>
                        <input
                          type="text"
                          value={lexiconTo}
                          onChange={(e) => setLexiconTo(e.target.value)}
                          placeholder="ကိုဂျွန်"
                          className="studio-input !py-1.5 text-xs"
                        />
                      </label>
                      <button
                        type="button"
                        disabled={!lexiconFrom.trim()}
                        onClick={handleAddLexiconRule}
                        className="studio-btn-secondary !py-1.5 !text-xs disabled:opacity-45"
                      >
                        {t["studio.burmeseLexiconAddBtn"]}
                      </button>
                    </div>
                    {burmeseLexicon.length === 0 ? (
                      <p className="text-[11px] text-brand-muted">{t["studio.burmeseLexiconEmpty"]}</p>
                    ) : (
                      <div className="flex flex-wrap gap-1.5">
                        {burmeseLexicon.map((rule, idx) => (
                          <span
                            key={`${rule.from}-${idx}`}
                            className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-black/40 px-2.5 py-0.5 text-[11px] text-brand-muted"
                          >
                            <span>
                              {rule.from} → {rule.to || "(remove)"}
                            </span>
                            <button
                              type="button"
                              onClick={() => handleRemoveLexiconRule(idx)}
                              className="text-brand-muted hover:text-[var(--alice-link)]"
                              aria-label="Remove lexicon rule"
                            >
                              ×
                            </button>
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              ) : null}
            </div>
          </div>
        ) : null}

        {/* Step Navigation Footer */}
        <div className="flex items-center justify-between border-t border-white/10 pt-4">
          <button
            type="button"
            disabled={step === 1}
            onClick={() => setStep((prev) => (prev > 1 ? ((prev - 1) as StudioStep) : prev))}
            className="studio-btn-secondary !text-xs"
          >
            ← {t["common.back"]}
          </button>
          <button
            type="button"
            disabled={step === 3 || (step === 1 && sourceTab === "link" && preparedSource?.status === "DOWNLOADING")}
            onClick={() => {
              if (
                step === 1 &&
                sourceTab === "link" &&
                linkUrl.trim() &&
                preparedSource?.status !== "READY"
              ) {
                setInfoText(t["studio.linkNeedDownloadFirst"]);
                if (preparedSource?.status !== "DOWNLOADING") {
                  void handleStartLinkDownload();
                }
                return;
              }
              if (step === 1 && movieTitle.trim()) {
                const cleanTitle = sanitizeMovieTitle(movieTitle) || movieTitle.trim();
                if (cleanTitle && movieContext?.title.toLowerCase() !== cleanTitle.toLowerCase()) {
                  void handleLookupMovieContext();
                }
              }
              setStep((prev) => (prev < 3 ? ((prev + 1) as StudioStep) : prev));
            }}
            className="studio-btn-primary !text-xs"
          >
            {t["common.next"]} →
          </button>
        </div>
          </div>
        </div>
      </section>

      <div className="w-full space-y-4">
      {showPipelineProgressPanel ? (
        <PipelineProgressPanel
          locale={locale}
          jobId={trackedProgressJob?.id ?? null}
          jobTitle={
            trackedProgressJob?.sourceName ??
            preparedSource?.title ??
            file?.name ??
            (linkUrl.trim() || null)
          }
          status={pipelinePanelError ? "FAILED" : trackedProgressJob?.status}
          stage={trackedProgressJob?.stage}
          progress={trackedProgressJob?.progress}
          sourceSeconds={
            trackedProgressJob?.sourceSeconds ??
            preparedSource?.durationSeconds ??
            probedDuration
          }
          uploadPercent={progress?.percent}
          browserRenderLabel={
            trackedProgressJob ? renderStatusByJob[trackedProgressJob.id]?.label : null
          }
          browserRenderPct={
            trackedProgressJob ? renderStatusByJob[trackedProgressJob.id]?.pct : null
          }
          submitting={submitting}
          uploading={uploading}
          extracting={extracting}
          isStalled={trackedProgressJob?.isStalled}
          elapsedSec={Math.max(activeElapsedSec, trackedProgressJob?.elapsedSeconds ?? 0)}
          serverEtaSeconds={trackedProgressJob?.etaSeconds ?? null}
          logs={mergedPanelLogs}
          errorDiagnostic={
            pipelinePanelError?.message ??
            (trackedProgressJob?.errorCode
              ? formatApiError(
                  trackedProgressJob.errorCode,
                  trackedProgressJob.errorMessage ?? trackedProgressJob.errorCode,
                )
              : errorText)
          }
          onDismiss={() => {
            setActiveJobId(null);
            setPipelinePanelError(null);
            setClientProgressLogs([]);
          }}
          onResume={trackedProgressJob ? () => void handleResumeJob(trackedProgressJob) : undefined}
        />
      ) : null}

      </div>

      {/* Script Review Panel (AWAITING_REVIEW before TTS) */}
      {reviewJob ? (
        <section className="studio-workbench-wide studio-card space-y-5 border-[var(--alice-accent)]/55 p-6">
          <AliceMascotGuideCard step={4} mode={reviewJob.mode} locale={locale} />
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold text-brand-foreground">{t["studio.reviewTitle"]}</h2>
              <p className="mt-0.5 text-xs text-brand-muted">{t["studio.reviewSubtitle"]}</p>
            </div>
            <button
              type="button"
              onClick={() => setReviewJob(null)}
              className="studio-btn-secondary !px-2.5 !py-1 !text-xs"
            >
              {t["common.close"]}
            </button>
          </div>

          {reviewLoading ? (
            <p className="text-sm text-brand-muted">{t["common.loading"]}</p>
          ) : (
            <div className="space-y-4">
              {/* Credit & duration confirmation bar */}
              <div className="studio-subcard grid gap-3 p-4 text-xs sm:grid-cols-3">
                <div>
                  <span className="text-brand-muted">{t["studio.reviewCreditsLabel"]}</span>
                  <div className="mt-0.5 text-base font-semibold tabular-nums text-[var(--alice-link)]">
                    {wallet?.unlimited
                      ? `0 ${t["common.credits"]} (${t["admin.adminUnlimitedBadge"]})`
                      : `${reviewJob.creditsHeld ?? 0} ${t["common.credits"]}`}
                  </div>
                </div>
                <div>
                  <span className="text-brand-muted">{t["studio.reviewEstDuration"]}</span>
                  <div className="mt-0.5 text-base font-semibold tabular-nums text-brand-foreground">
                    ~{Math.floor(reviewEstSeconds / 60)}m {Math.round(reviewEstSeconds % 60)}s
                    {reviewJob.sourceSeconds ? (
                      <span className="ml-1.5 text-xs font-normal text-brand-muted">
                        / {Math.round(reviewJob.sourceSeconds)}s ({reviewProsody.effectiveRate.toFixed(2)}x)
                      </span>
                    ) : null}
                  </div>
                </div>
                <div>
                  <span className="text-brand-muted">{t["studio.reviewVoiceLabel"]}</span>
                  <select
                    value={reviewVoiceId}
                    onChange={(e) => setReviewVoiceId(e.target.value)}
                    className="studio-input mt-1 !py-1 !text-xs"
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
                      {reviewVoices.map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.name} ({v.gender})
                        </option>
                      ))}
                    </optgroup>
                  </select>
                </div>
              </div>

              {/* Duration Mismatch Advisor inside Script Review */}
              {reviewMismatch?.exceedsThreshold && reviewDurationFitMode !== "extend_video" ? (
                <div className="studio-subcard space-y-2.5 border-[var(--alice-accent)]/55 bg-[var(--alice-accent)]/20 p-4 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="flex items-center gap-2 font-semibold text-[var(--alice-link)]">
                      <IconAlert className="h-4 w-4 text-[var(--alice-link)]" />
                      {t["studio.mismatchTitle"]} (+{reviewMismatch.excessPercent}%)
                    </span>
                    <span className="font-mono text-[11px] text-brand-muted">
                      {t["studio.mismatchSourceLabel"]}: {Math.round(reviewMismatch.sourceDurationSec)}s ·{" "}
                      {t["studio.mismatchNarrationLabel"]}: ~{Math.round(reviewMismatch.narrationDurationSec)}s
                    </span>
                  </div>
                  <p className="text-[var(--alice-link)]">
                    {translate(locale, "studio.mismatchDesc", {
                      pct: reviewMismatch.excessPercent,
                    })}
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={reviewBusy || condenseBusy}
                      onClick={() => {
                        setReviewSpeechRate(reviewMismatch.recommendedSpeechRate);
                        setReviewDurationFitMode("speed_up");
                        void handleSubmitReview("save", {
                          speechRate: reviewMismatch.recommendedSpeechRate,
                          durationFitMode: "speed_up",
                        });
                      }}
                      className="studio-btn-secondary !border-[var(--alice-accent)]/55 !px-2.5 !py-1 !text-[11px] !text-[var(--alice-link)]"
                    >
                      {translate(locale, "studio.mismatchSpeedUpBtn", {
                        rate: reviewMismatch.recommendedSpeechRate,
                      })}
                    </button>
                    <button
                      type="button"
                      disabled={reviewBusy || condenseBusy}
                      onClick={() => void handleCondenseReviewScript()}
                      className="studio-btn-secondary !border-[var(--alice-primary)]/40 !px-2.5 !py-1 !text-[11px] !text-[var(--alice-link)]"
                    >
                      <IconSparkles className="h-3 w-3 text-[var(--alice-link)]" />
                      {condenseBusy ? t["studio.mismatchCondensing"] : t["studio.mismatchCondenseBtn"]}
                    </button>
                    <button
                      type="button"
                      disabled={reviewBusy || condenseBusy}
                      onClick={() => {
                        setReviewDurationFitMode("extend_video");
                        void handleSubmitReview("save", { durationFitMode: "extend_video" });
                      }}
                      className="studio-btn-secondary !border-[var(--alice-primary)]/40 !px-2.5 !py-1 !text-[11px] !text-[var(--alice-link)]"
                    >
                      {t["studio.mismatchExtendBtn"]}
                    </button>
                  </div>
                </div>
              ) : reviewDurationFitMode === "extend_video" ? (
                <div className="rounded-xl border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-3.5 py-2 text-xs text-[var(--alice-link)]">
                  {t["studio.mismatchExtendedNote"]}
                </div>
              ) : null}

              {/* Title & Hook */}
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block space-y-1 text-xs">
                  <span className="text-brand-muted">{t["studio.reviewTitleLabel"]}</span>
                  <input
                    type="text"
                    value={reviewTitle}
                    onChange={(e) => setReviewTitle(e.target.value)}
                    className="studio-input !py-1.5 text-xs"
                  />
                </label>
                <label className="block space-y-1 text-xs">
                  <span className="text-brand-muted">{t["studio.reviewHookLabel"]}</span>
                  <input
                    type="text"
                    value={reviewHook}
                    onChange={(e) => setReviewHook(e.target.value)}
                    className="studio-input !py-1.5 text-xs"
                  />
                </label>
              </div>

              {reviewJob.mode === "DUBBING" || reviewMultiCharacter ? (
                <CastVoiceManager
                  locale={locale}
                  lang={reviewJob.lang === "en" ? "en" : "my"}
                  slots={reviewCastVoices}
                  onChange={(next) => { setReviewCastVoices(next); setReviewCastEnabled(true); }}
                  onPreview={handlePreviewCastSlot}
                  previewingId={cuePreviewId?.startsWith("cast-") ? cuePreviewId.slice(5) : null}
                  loadingId={cuePreviewLoadingId?.startsWith("cast-") ? cuePreviewLoadingId.slice(5) : null}
                />
              ) : null}

              {/* Collapsed-by-default Burmese Lexicon & Character Name Replacer */}
              <div className="studio-subcard overflow-hidden border-white/10">
                <button
                  type="button"
                  data-testid="review-lexicon-toggle"
                  aria-expanded={reviewLexiconOpen}
                  onClick={() => setReviewLexiconOpen((v) => !v)}
                  className="flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left text-xs font-medium text-brand-muted hover:text-brand-foreground"
                >
                  <span>{t["studio.reviewLexiconToggle"]}</span>
                  <span className="text-[11px] text-brand-muted">
                    {reviewLexiconOpen ? "▲" : "▼"}
                  </span>
                </button>

                {reviewLexiconOpen ? (
                  <div className="flex flex-wrap items-end gap-2 border-t border-white/10 p-3.5 text-xs">
                    <label className="min-w-[140px] flex-1 space-y-1">
                      <span className="text-brand-muted">{t["studio.reviewCharFrom"]}</span>
                      <input
                        type="text"
                        value={charFrom}
                        onChange={(e) => setCharFrom(e.target.value)}
                        placeholder="John"
                        className="studio-input !py-1.5 text-xs"
                      />
                    </label>
                    <label className="min-w-[140px] flex-1 space-y-1">
                      <span className="text-brand-muted">{t["studio.reviewCharTo"]}</span>
                      <input
                        type="text"
                        value={charTo}
                        onChange={(e) => setCharTo(e.target.value)}
                        placeholder="ကိုဂျွန်"
                        className="studio-input !py-1.5 text-xs"
                      />
                    </label>
                    <button
                      type="button"
                      disabled={!charFrom.trim()}
                      onClick={handleApplyCharReplace}
                      className="studio-btn-secondary !py-1.5 !text-xs"
                    >
                      {t["studio.reviewCharReplace"]}
                    </button>
                  </div>
                ) : null}
              </div>

              {/* Editable part cards are the single voice/script review grid for this workflow. */}
              <h3 className="text-sm font-semibold text-brand-foreground" data-testid="part-review-grid-title">{t["studio.partReviewGridTitle"]}</h3>
              <div className="max-h-96 space-y-2.5 overflow-y-auto pr-1" data-testid="part-review-grid">
                {reviewBeats.length > 0
                  ? reviewBeats.map((beat, idx) => {
                      const cueId = `beat-${beat.index}`;
                      const playing = cuePreviewId === cueId || cuePreviewId === `${cueId}:regen`;
                      const loading = cuePreviewLoadingId === cueId || cuePreviewLoadingId === `${cueId}:regen`;
                      const partRate = reviewPartSpeechRates[String(beat.index)] ?? (reviewSpeechRate || look.speechRate || 1);
                      return <PartReviewCard
                        key={beat.index}
                        locale={locale}
                        index={idx + 1}
                        start={beat.start}
                        end={beat.end}
                        text={beat.narration}
                        lang={reviewJob?.lang ?? lang}
                        speechRate={partRate}
                        audioDuration={reviewAudioDurations[cueId]}
                        playing={playing}
                        loading={loading}
                        onTextChange={(text) => { clearReviewAudioDuration(cueId); setReviewBeats((prev) => prev.map((item, i) => i === idx ? { ...item, narration: text } : item)); }}
                        onListen={() => void handlePlayCueAudio(cueId, beat.narration, undefined, undefined, partRate)}
                        onRegenerate={() => void handlePlayCueAudio(`${cueId}:regen`, beat.narration, undefined, undefined, partRate)}
                        onSpeechRateChange={(rate) => setReviewPartSpeechRates((prev) => ({ ...prev, [beat.index]: rate }))}
                      />;
                    })
                  : reviewDubbingCues.length > 0
                    ? <SmartDubbingEditor
                        locale={locale}
                        lang={reviewJob?.lang === "en" ? "en" : "my"}
                        cues={reviewDubbingCues}
                        slots={reviewCastVoices}
                        speechRate={reviewSpeechRate || look.speechRate || 1}
                        partSpeechRates={reviewPartSpeechRates}
                        onSpeechRateChange={(index, rate) => setReviewPartSpeechRates((prev) => ({ ...prev, [index]: rate }))}
                        onCuesChange={setReviewDubbingCues}
                        onSlotsChange={(next) => { setReviewCastVoices(next); setReviewCastEnabled(true); }}
                        onPreview={handlePreviewDubbingLine}
                        previewingId={cuePreviewId}
                        loadingId={cuePreviewLoadingId}
                      />
                    : reviewSegments.map((seg, idx) => {
                        const cueId = `seg-${seg.index}`;
                        const playing = cuePreviewId === cueId || cuePreviewId === `${cueId}:regen`;
                        const loading = cuePreviewLoadingId === cueId || cuePreviewLoadingId === `${cueId}:regen`;
                        const partRate = reviewPartSpeechRates[String(seg.index)] ?? (reviewSpeechRate || look.speechRate || 1);
                        return <PartReviewCard
                          key={seg.index}
                          locale={locale}
                          index={idx + 1}
                          start={seg.start}
                          end={seg.end}
                          text={seg.text}
                          lang={reviewJob?.lang ?? lang}
                          speechRate={partRate}
                          audioDuration={reviewAudioDurations[cueId]}
                          playing={playing}
                          loading={loading}
                          onTextChange={(text) => { clearReviewAudioDuration(cueId); setReviewSegments((prev) => prev.map((item, i) => i === idx ? { ...item, text } : item)); }}
                          onListen={() => void handlePlayCueAudio(cueId, seg.text, undefined, undefined, partRate)}
                          onRegenerate={() => void handlePlayCueAudio(`${cueId}:regen`, seg.text, undefined, undefined, partRate)}
                          onSpeechRateChange={(rate) => setReviewPartSpeechRates((prev) => ({ ...prev, [seg.index]: rate }))}
                        />;
                      })}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-3">
                <button
                  type="button"
                  disabled={reviewBusy}
                  onClick={() => {
                    const idToCancel = reviewJob.id;
                    setReviewJob(null);
                    void handleCancelJob(idToCancel);
                  }}
                  className="rounded-lg border border-[var(--alice-primary)]/40 px-3 py-1.5 text-xs text-[var(--alice-link)] hover:bg-[var(--alice-primary)]/15"
                >
                  {t["studio.reviewCancelRefund"]}
                </button>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={reviewBusy}
                    onClick={() => void handleSubmitReview("save")}
                    className="studio-btn-secondary !text-xs"
                  >
                    {t["studio.reviewSaveDraft"]}
                  </button>
                  <button
                    type="button"
                    disabled={reviewBusy}
                    onClick={() => void handleSubmitReview("approve")}
                    className="studio-btn-primary !text-xs"
                  >
                    <IconSparkles className="h-3.5 w-3.5" />
                    {reviewBusy ? t["common.loading"] : t["studio.reviewApproveBtn"]}
                  </button>
                </div>
              </div>
            </div>
          )}
        </section>
      ) : null}

      {/* Re-render Drawer */}
      {rerenderJob ? (
        <section className="studio-workbench-wide studio-card space-y-4 border-[var(--alice-primary)]/40 p-6">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold">
              {t["studio.rerenderTitle"]} — {rerenderJob.sourceName ?? rerenderJob.id}
            </h2>
            <button
              type="button"
              onClick={() => setRerenderJob(null)}
              className="studio-btn-secondary !px-2.5 !py-1 !text-xs"
            >
              {t["common.close"]}
            </button>
          </div>
          <LookEditor
            locale={locale}
            lang={(rerenderJob.lang as "my" | "en") || "my"}
            look={rerenderLook}
            onChange={setRerenderLook}
            fonts={fonts}
            movieTitle={movieTitle}
            movieContext={movieContext}
            compact
          />
          <button
            type="button"
            disabled={rerenderBusy}
            onClick={() => void handleApplyRerender()}
            className="studio-btn-primary"
          >
            {rerenderBusy ? t["studio.rerendering"] : t["studio.applyRerender"]}
          </button>
        </section>
      ) : null}

      {/* Recent Jobs */}
      <section className="studio-workbench-wide w-full col-span-full space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-xs font-semibold uppercase tracking-[0.2em] text-brand-muted">
            {t["studio.recentJobs"]}
          </h2>
          {jobs.some((j) => j.status === "FAILED" || j.status === "CANCELLED" || j.status === "EXPIRED") ? (
            <button
              type="button"
              disabled={cleanupBusy}
              onClick={() => void handleCleanupFailedJobs()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-2.5 py-1 text-[11px] font-medium text-[var(--alice-link)] hover:bg-[var(--alice-primary)]/15 disabled:opacity-50"
            >
              <IconTrash className="h-3 w-3" />
              <span>{t["studio.cleanJobs"]}</span>
            </button>
          ) : null}
        </div>

        {jobs.length === 0 ? (
          <div className="studio-subcard p-6 text-center text-sm text-brand-muted">
            {t["studio.noJobs"]}
          </div>
        ) : (
          <div className="space-y-3">
            {jobs.map((job) => {
              const statusLabel = translate(locale, `job.status.${job.status}`);
              const stageLabel = job.stage ? translate(locale, `studio.stage.${job.stage}`) : "";
              const events = eventsByJob[job.id] ?? [];
              const errLabel = job.errorCode
                ? formatApiError(job.errorCode, job.errorMessage ?? job.errorCode)
                : null;
              const browserInfo = renderStatusByJob[job.id];
              const retention = formatRetentionCountdown(job.expiresAt);

              return (
                <div
                  key={job.id}
                  className={`studio-card space-y-2.5 p-4 text-sm transition ${
                    activeJobId === job.id ? "border-[var(--alice-primary)]/40 ring-1 ring-rose-500/30" : ""
                  }`}
                >
                  <div className="flex flex-wrap items-center gap-2.5">
                    <span className="rounded bg-white/10 px-2 py-0.5 font-mono text-[10px] font-semibold uppercase text-brand-muted">
                      {job.mode}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleOpenJob(job)}
                      className="max-w-xs truncate text-left font-medium text-brand-foreground underline-offset-2 hover:text-[var(--alice-link)] hover:underline"
                    >
                      {job.sourceName ?? job.id}
                    </button>
                    <span className="rounded-full border border-white/15 px-2 py-0.5 text-[11px] text-brand-muted">
                      {job.sourceKind}
                    </span>
                    {job.mode === "PRO" && job.sourceSeconds && job.outputSeconds ? (
                      <span className="rounded-full border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-2 py-0.5 text-[11px] text-[var(--alice-link)]">
                        {Math.round(job.sourceSeconds)}s → {Math.round(job.outputSeconds)}s recap
                      </span>
                    ) : null}
                    {job.mode === "PRO" && typeof job.clipCount === "number" && job.clipCount > 0 ? (
                      <span className="rounded-full border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-2 py-0.5 text-[11px] text-[var(--alice-link)]">
                        {translate(locale, "studio.proClipCount", { count: job.clipCount })}
                      </span>
                    ) : null}
                    {rendererLabel(job.engine, job.renderPath) ? (
                      <span data-testid="job-renderer-badge" className="rounded-full border border-white/15 px-2 py-0.5 text-[11px] text-brand-muted">
                        {rendererLabel(job.engine, job.renderPath)}
                      </span>
                    ) : null}
                    {job.status === "DONE" ? (
                      <span data-testid="job-artifact-summary" className="w-full text-[11px] text-brand-muted">
                        Available: {availableArtifactLabels({ ...job, splitPartCount: job.splitParts?.length }).join(" · ") || "No downloadable artifacts"}
                      </span>
                    ) : null}
                    {job.expiresAt && job.status === "DONE" ? (
                      <span className="rounded-full bg-[var(--alice-accent)]/20 px-2 py-0.5 text-[11px] text-[var(--alice-link)]">
                        {retention.expired
                          ? t["library.expiredLabel"]
                          : translate(locale, "library.deletesIn", { time: retention.formatted })}
                      </span>
                    ) : null}

                    <div className="flex w-full flex-wrap items-center justify-start gap-2 sm:ml-auto sm:w-auto sm:justify-end">
                      {job.stage ? (
                        <span className="text-xs tabular-nums text-brand-muted">
                          {stageLabel.startsWith("studio.stage.") ? job.stage : stageLabel} ·{" "}
                          {job.progress}%
                        </span>
                      ) : null}
                      <span className="rounded-full bg-white/10 px-2.5 py-0.5 text-[11px] font-medium text-brand-foreground">
                        {statusLabel.startsWith("job.status.") ? job.status : statusLabel}
                      </span>

                      {job.status === "AWAITING_REVIEW" ? (
                        <button
                          type="button"
                          onClick={() => void openReviewModal(job)}
                          className="rounded-lg border border-[var(--alice-accent)]/55 bg-[var(--alice-accent)]/20 px-2.5 py-1 text-xs font-medium text-[var(--alice-link)] hover:bg-[var(--alice-accent)]/20"
                        >
                          {t["studio.reviewAction"]}
                        </button>
                      ) : null}

                      {job.status === "AWAITING_TRANSLATION" ? (
                        <a
                          href={`/manual?job=${encodeURIComponent(job.id)}`}
                          className="rounded-lg border border-[var(--alice-accent)]/55 bg-[var(--alice-accent)]/20 px-2.5 py-1 text-xs font-medium text-[var(--alice-link)] hover:bg-[var(--alice-accent)]/20"
                        >
                          {t["nav.manual"]} →
                        </a>
                      ) : null}

                      {job.hasAudio ? (
                        <button type="button" onClick={() => void handleDownloadArtifact(job.id, "narration")} className="studio-btn-secondary !px-2.5 !py-1 !text-xs">Download Narration WAV</button>
                      ) : null}

                      {job.hasVideo ? (
                        <button
                          type="button"
                          onClick={() => void handleDownloadArtifact(job.id, "video")}
                          className="studio-btn-primary !px-2.5 !py-1 !text-xs"
                        >
                          <IconDownload className="h-3.5 w-3.5" />
                          {t["studio.downloadVideo"]}
                        </button>
                      ) : null}

                      {job.splitParts && job.splitParts.length > 0
                        ? job.splitParts.map((part) => (
                            <button
                              key={part.index}
                              type="button"
                              onClick={() => void handleDownloadArtifact(job.id, "part", part.index)}
                              className="rounded-lg border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-2 py-1 text-xs text-[var(--alice-link)] hover:bg-[var(--alice-primary)]/15"
                            >
                              {translate(locale, "studio.downloadPart", {
                                n: part.index,
                                sec: (() => {
                                  const s = Math.max(0, Math.round(part.seconds));
                                  if (s < 60) return `${s}s`;
                                  const mins = Math.floor(s / 60);
                                  const rem = s % 60;
                                  return `${mins}m ${String(rem).padStart(2, "0")}s`;
                                })(),
                              })}
                            </button>
                          ))
                        : null}

                      {job.hasSrt ? (
                        <button
                          type="button"
                          onClick={() => void handleDownloadArtifact(job.id, "srt")}
                          className="rounded-lg border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-2.5 py-1 text-xs text-[var(--alice-link)] hover:bg-[var(--alice-primary)]/15"
                        >
                          {t["studio.downloadSrt"]}
                        </button>
                      ) : null}

                      {job.hasThumb ? (
                        <button
                          type="button"
                          onClick={() => void handleDownloadArtifact(job.id, "thumb")}
                          className="studio-btn-secondary !px-2.5 !py-1 !text-xs"
                        >
                          {t["studio.downloadThumb"]}
                        </button>
                      ) : null}

                      {job.hasPostKit ? (
                        <>
                          <button
                            type="button"
                            onClick={() => void handleOpenPostKit(job.id)}
                            className="rounded-lg border border-[var(--alice-accent)]/55 bg-[var(--alice-accent)]/20 px-2.5 py-1 text-xs text-[var(--alice-link)] hover:bg-[var(--alice-accent)]/20"
                          >
                            Copy PostKit
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDownloadArtifact(job.id, "postkit")}
                            className="studio-btn-secondary !px-2.5 !py-1 !text-xs"
                          >
                            {t["studio.downloadPostKit"]}
                          </button>
                        </>
                      ) : null}

                      {job.status === "DONE" && !job.hasVideo && job.sourceKind !== "AUDIO" && job.sourceKind !== "LINK" ? (
                        <button
                          type="button"
                          onClick={() => void handleRenderVideoNow(job)}
                          className="rounded-lg border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-2.5 py-1 text-xs font-medium text-[var(--alice-link)] hover:bg-[var(--alice-primary)]/15"
                        >
                          {t["studio.renderVideoBtn"]}
                        </button>
                      ) : null}

                      {job.status === "DONE" ? (
                        <button
                          type="button"
                          onClick={() => {
                            setRerenderJob(job);
                            setRerenderLook((job.look as Look) || DEFAULT_LOOK);
                          }}
                          className="rounded-lg border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-2.5 py-1 text-xs text-[var(--alice-link)] hover:bg-[var(--alice-primary)]/15"
                        >
                          {t["studio.rerender"]}
                        </button>
                      ) : null}

                      <button
                        type="button"
                        onClick={() => handleOpenJob(job)}
                        className="rounded-lg border border-white/15 bg-white/5 px-2.5 py-1 text-xs text-brand-muted hover:border-[var(--alice-primary)]/40 hover:text-brand-foreground"
                      >
                        {t["studio.openJob"]}
                      </button>

                      {job.status === "AWAITING_BROWSER_RENDER" ? (
                        <button
                          type="button"
                          onClick={() => void handleForceServerRender(job.id)}
                          className="rounded-lg border border-[var(--alice-accent)]/55 bg-[var(--alice-accent)]/20 px-2.5 py-1 text-xs text-[var(--alice-link)] hover:bg-[var(--alice-accent)]/20"
                        >
                          {t["studio.renderOnServer"]}
                        </button>
                      ) : null}

                      {job.status === "FAILED" || job.status === "CANCELLED" || job.isStalled ? (
                        <button
                          type="button"
                          disabled={Boolean(busyJobIds[job.id])}
                          onClick={() => void handleResumeJob(job)}
                          className="inline-flex items-center gap-1 rounded-lg border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-2.5 py-1 text-xs font-medium text-[var(--alice-link)] hover:bg-[var(--alice-primary)]/15 disabled:opacity-50"
                        >
                          <IconPlay className="h-3 w-3" />
                          {busyJobIds[job.id]
                            ? t["studio.resumingJob"]
                            : t["studio.resumeFromStoppedBtn"]}
                        </button>
                      ) : null}

                      {job.status === "FAILED" || job.status === "CANCELLED" ? (
                        <button
                          type="button"
                          disabled={Boolean(busyJobIds[job.id])}
                          onClick={() => void handleRetryJob(job.id)}
                          className="studio-btn-secondary !px-2.5 !py-1 !text-xs disabled:opacity-50"
                        >
                          {t["common.retry"]}
                        </button>
                      ) : null}

                      {job.status === "AWAITING_VIDEO" ||
                      job.status === "QUEUED" ||
                      job.status === "RUNNING" ||
                      job.status === "AWAITING_REVIEW" ||
                      job.status === "AWAITING_BROWSER_RENDER" ? (
                        <button
                          type="button"
                          disabled={Boolean(busyJobIds[job.id])}
                          onClick={() => void handleCancelJob(job.id)}
                          className="studio-btn-secondary !px-2.5 !py-1 !text-xs disabled:opacity-50"
                        >
                          {t["common.cancel"]}
                        </button>
                      ) : null}

                      <button
                        type="button"
                        onClick={() => void toggleEvents(job.id)}
                        className="rounded-lg border border-white/10 px-2.5 py-1 text-xs text-brand-muted hover:text-brand-foreground"
                      >
                        {t["studio.events"]}
                      </button>

                      <button
                        type="button"
                        disabled={Boolean(busyJobIds[job.id])}
                        onClick={() => void handleDeleteJob(job.id)}
                        className="inline-flex items-center gap-1 rounded-lg border border-[var(--alice-primary)]/40 px-2.5 py-1 text-xs text-[var(--alice-link)] hover:bg-[var(--alice-primary)]/15 disabled:opacity-50"
                      >
                        <IconTrash className="h-3 w-3" />
                        <span>{t["common.delete"]}</span>
                      </button>
                    </div>
                  </div>

                  {job.status === "AWAITING_TRANSLATION" ? (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--alice-accent)]/55 bg-[var(--alice-accent)]/20 px-3.5 py-2.5 text-xs text-[var(--alice-link)]">
                      <span>{t["studio.manualWaitingBanner"]}</span>
                      <a
                        href={`/manual?job=${encodeURIComponent(job.id)}`}
                        className="rounded-lg bg-[var(--alice-accent)]/20 px-3 py-1 font-semibold text-black hover:bg-[var(--alice-accent)]/20"
                      >
                        {t["nav.manual"]} →
                      </a>
                    </div>
                  ) : null}

                  {job.status === "AWAITING_BROWSER_RENDER" ? (
                    <div className="rounded-xl border border-[var(--alice-accent)]/55 bg-[var(--alice-accent)]/20 px-3.5 py-2 text-xs text-[var(--alice-link)]">
                      <div>{t["render.keepOpen"]}</div>
                      {browserInfo ? (
                        <div className="mt-1 text-brand-muted">
                          {browserInfo.label} ({browserInfo.pct}%)
                        </div>
                      ) : null}
                    </div>
                  ) : null}

                  {job.status === "RUNNING" ? (
                    <div className="h-1.5 overflow-hidden rounded-full bg-white/10">
                      <div
                        className="h-full bg-gradient-to-r from-rose-500 to-fuchsia-500 transition-all"
                        style={{ width: `${job.progress}%` }}
                      />
                    </div>
                  ) : null}

                  {errLabel ? <p className="text-xs text-[var(--alice-link)]">{errLabel}</p> : null}

                  {selectedJobEventsId === job.id ? (
                    <div className="studio-subcard space-y-1 p-3 text-xs text-brand-muted">
                      {events.length === 0 ? (
                        <span>{t["studio.progressLogsEmpty"]}</span>
                      ) : (
                        events.map((ev) => (
                          <div key={ev.id} className="flex gap-2">
                            <span className="font-mono text-brand-muted">
                              [{ev.stage ?? ev.status ?? "job"}]
                            </span>
                            <span
                              className={
                                ev.level === "error"
                                  ? "text-[var(--alice-link)]"
                                  : ev.level === "warn"
                                    ? "text-[var(--alice-link)]"
                                    : "text-brand-muted"
                              }
                            >
                              {ev.message}
                            </span>
                          </div>
                        ))
                      )}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {postKitJobId ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <div className="studio-card max-h-[85vh] w-full max-w-xl space-y-4 overflow-y-auto border-[var(--alice-accent)]/55 p-6">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-brand-foreground">PostKit · Ready-to-Post Copy</h3>
              <button
                type="button"
                onClick={() => setPostKitJobId(null)}
                className="studio-btn-secondary !px-2.5 !py-1 !text-xs"
              >
                {t["common.close"]}
              </button>
            </div>
            {postKitLoading ? (
              <p className="text-xs text-brand-muted">{t["common.loading"]}</p>
            ) : postKitData ? (
              <div className="space-y-3 text-xs">
                {[
                  ...(postKitData.title ? [{ label: "Title", text: postKitData.title }] : []),
                  ...(postKitData.hook ? [{ label: "Hook", text: postKitData.hook }] : []),
                  ...(postKitData.description
                    ? [{ label: "Caption / Description", text: postKitData.description }]
                    : []),
                  ...(postKitData.titles?.map((item, i) => ({
                    label: `Title Option ${i + 1}`,
                    text: item,
                  })) ?? []),
                  ...(postKitData.captions?.map((item, i) => ({
                    label: `Caption Option ${i + 1}`,
                    text: item,
                  })) ?? []),
                  ...(postKitData.hashtags && postKitData.hashtags.length > 0
                    ? [{ label: "Hashtags", text: postKitData.hashtags.join(" ") }]
                    : []),
                ].map((entry, idx) => (
                  <div key={idx} className="studio-subcard space-y-1.5 p-3">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-brand-muted">{entry.label}</span>
                      <button
                        type="button"
                        onClick={() => {
                          void navigator.clipboard?.writeText(entry.text);
                          setInfoText(`${entry.label}: ${t["common.copied"]}`);
                        }}
                        className="studio-btn-secondary !px-2 py-0.5 !text-[11px]"
                      >
                        {t["common.copy"]}
                      </button>
                    </div>
                    <p className="whitespace-pre-wrap text-brand-muted">{entry.text}</p>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs text-[var(--alice-link)]">PostKit unavailable</p>
            )}
          </div>
        </div>
      ) : null}
      </div>
      <QuickModesDrawer open={quickModesOpen} onClose={() => setQuickModesOpen(false)} locale={locale} />
    </div>
  );
}
