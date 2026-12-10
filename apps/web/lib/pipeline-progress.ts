export type FiveStageId = "source" | "stt" | "script" | "tts" | "render";

export type FiveStageStepState = "pending" | "active" | "done" | "paused" | "error";

export type FiveStageMeta = {
  id: FiveStageId;
  index: 1 | 2 | 3 | 4 | 5;
  labelKey:
    | "studio.p5.source"
    | "studio.p5.stt"
    | "studio.p5.script"
    | "studio.p5.tts"
    | "studio.p5.render";
};

export type ResolvedFiveStage = FiveStageMeta & {
  state: FiveStageStepState;
};

export type PipelineLogLine = {
  id: string;
  at: string;
  stage: string;
  level: "info" | "warn" | "error" | "ok";
  message: string;
};

export const FIVE_PIPELINE_STAGES: readonly FiveStageMeta[] = [
  { id: "source", index: 1, labelKey: "studio.p5.source" },
  { id: "stt", index: 2, labelKey: "studio.p5.stt" },
  { id: "script", index: 3, labelKey: "studio.p5.script" },
  { id: "tts", index: 4, labelKey: "studio.p5.tts" },
  { id: "render", index: 5, labelKey: "studio.p5.render" },
] as const;

export function mapStageToFiveStageIndex(
  stage?: string | null,
  status?: string | null,
): 0 | 1 | 2 | 3 | 4 {
  const s = (stage ?? "").trim().toLowerCase();
  const st = (status ?? "").trim().toUpperCase();

  if (st === "DONE" || st === "AWAITING_BROWSER_RENDER") return 4;
  if (st === "AWAITING_REVIEW" || st === "AWAITING_TRANSLATION") return 2;

  switch (s) {
    case "extract":
    case "transcribe":
      return 1;
    case "translate":
    case "recap-script":
    case "dubbing-script":
      return 2;
    case "tts":
      return 3;
    case "captions":
    case "render":
      return 4;
    case "upload":
    case "probe":
    default:
      return 0;
  }
}

export function computeOverallProgressPct(opts: {
  jobStatus?: string | null;
  jobProgress?: number | null;
  uploadPercent?: number | null;
  browserRenderPct?: number | null;
  submitting?: boolean;
  uploading?: boolean;
  extracting?: boolean;
}): number {
  const status = (opts.jobStatus ?? "").trim().toUpperCase();

  if (status === "DONE") return 100;

  if (status === "AWAITING_BROWSER_RENDER") {
    const base = Math.max(77, Math.round(opts.jobProgress ?? 77));
    if (typeof opts.browserRenderPct === "number" && Number.isFinite(opts.browserRenderPct)) {
      const clampedBrowser = Math.max(0, Math.min(100, opts.browserRenderPct));
      return Math.min(99, Math.max(base, Math.round(77 + clampedBrowser * 0.22)));
    }
    return Math.min(99, base);
  }

  if (status) {
    const raw = typeof opts.jobProgress === "number" && Number.isFinite(opts.jobProgress)
      ? Math.round(opts.jobProgress)
      : 0;
    if ((status === "QUEUED" || status === "RUNNING") && raw < 3 && opts.submitting) {
      return 3;
    }
    return Math.max(0, Math.min(99, raw));
  }

  if (opts.uploading && typeof opts.uploadPercent === "number" && Number.isFinite(opts.uploadPercent)) {
    return Math.max(1, Math.min(99, Math.round(opts.uploadPercent)));
  }
  if (opts.extracting) return 10;
  if (opts.submitting) return 5;
  return 0;
}

export function formatClockMmSs(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "00:00";
  const whole = Math.floor(seconds);
  const hours = Math.floor(whole / 3600);
  const mins = Math.floor((whole % 3600) / 60);
  const secs = whole % 60;
  if (hours > 0) {
    return `${hours}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export type EtaEstimate = {
  remainingSeconds: number | null;
  statusKind: "starting" | "active" | "paused" | "done" | "error";
  formattedMmSs: string;
};

export function computePipelineEta(opts: {
  progressPct: number;
  elapsedSec: number;
  sourceSeconds?: number | null;
  status?: string | null;
  progressTransitions?: number;
}): EtaEstimate {
  const st = (opts.status ?? "").trim().toUpperCase();
  const pct = Math.max(0, Math.min(100, Number.isFinite(opts.progressPct) ? opts.progressPct : 0));
  const elapsed = Math.max(0, Number.isFinite(opts.elapsedSec) ? opts.elapsedSec : 0);

  if (st === "DONE" || pct >= 100) {
    return { remainingSeconds: 0, statusKind: "done", formattedMmSs: "00:00" };
  }
  if (st === "FAILED" || st === "CANCELLED" || st === "EXPIRED") {
    return { remainingSeconds: null, statusKind: "error", formattedMmSs: "--:--" };
  }
  if (st === "AWAITING_REVIEW" || st === "AWAITING_TRANSLATION" || st === "PAUSED") {
    return { remainingSeconds: 0, statusKind: "paused", formattedMmSs: "00:00" };
  }
  const hasMeaningfulProgress = pct >= 10;
  const hasEnoughProgressSamples = (opts.progressTransitions ?? 0) >= 2;
  if (!hasMeaningfulProgress && !hasEnoughProgressSamples) {
    return { remainingSeconds: null, statusKind: "starting", formattedMmSs: "--:--" };
  }

  const durSec =
    typeof opts.sourceSeconds === "number" && Number.isFinite(opts.sourceSeconds) && opts.sourceSeconds > 0
      ? opts.sourceSeconds
      : 60;
  const baselineTotalSec = Math.max(25, Math.min(540, Math.round(durSec * 0.65 + 15)));
  const baselineRemaining = baselineTotalSec * ((100 - pct) / 100);

  let estimated: number;
  if (pct >= 5 && elapsed >= 2) {
    const throughputRemaining = (elapsed * (100 - pct)) / pct;
    const alpha = Math.min(0.85, Math.max(0.25, (pct - 5) / 45));
    estimated = Math.round(alpha * throughputRemaining + (1 - alpha) * baselineRemaining);
  } else {
    estimated = Math.round(baselineRemaining);
  }

  const clamped = Math.max(2, Math.min(1200, estimated));
  return {
    remainingSeconds: clamped,
    statusKind: "active",
    formattedMmSs: formatClockMmSs(clamped),
  };
}

export function resolveFiveStageStates(opts: {
  stage?: string | null;
  status?: string | null;
}): ResolvedFiveStage[] {
  const st = (opts.status ?? "").trim().toUpperCase();
  const activeIdx = mapStageToFiveStageIndex(opts.stage, opts.status);

  return FIVE_PIPELINE_STAGES.map((meta, idx) => {
    if (st === "DONE") {
      return { ...meta, state: "done" };
    }
    if (idx < activeIdx) {
      return { ...meta, state: "done" };
    }
    if (idx === activeIdx) {
      if (st === "FAILED" || st === "CANCELLED" || st === "EXPIRED") {
        return { ...meta, state: "error" };
      }
      if (st === "AWAITING_REVIEW" || st === "AWAITING_TRANSLATION" || st === "PAUSED") {
        return { ...meta, state: "paused" };
      }
      return { ...meta, state: "active" };
    }
    return { ...meta, state: "pending" };
  });
}

export function formatLogTimestamp(iso?: string | null): string {
  const d = iso ? new Date(iso) : new Date();
  if (Number.isNaN(d.getTime())) return "00:00:00";
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

export function buildLocalYtDlpCommand(rawUrl?: string | null): string {
  const sanitized = (rawUrl ?? "")
    .replace(/[\r\n\0"']/g, "")
    .trim();
  const target = /^https?:\/\//i.test(sanitized) ? sanitized : "<VIDEO_URL>";
  return `yt-dlp -P "$HOME\\Downloads" -f "bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]" "${target}"`;
}

export type Step1DownloadDisplay = {
  percent: number;
  percentLabel: string;
  speed: string | null;
  etaDisplay: string;
  elapsedSec: number;
};

export function parseLinkDownloadLogTelemetry(detail: string): {
  percent: number | null;
  speed: string | null;
  eta: string | null;
} | null {
  const clean = (detail ?? "").trim();
  if (!clean) return null;

  const rawYt = clean.match(
    /\[download\]\s+(\d+(?:\.\d+)?)%\s+of\s+(?:~\s*[^\s]+|[^\s]+)(?:\s+in\s+[^\s]+)?(?:\s+at\s+([^\s]+))?(?:\s+ETA\s+([^\s]+))?/i,
  );
  if (rawYt) {
    const pct = Number.parseFloat(rawYt[1]!);
    if (Number.isFinite(pct)) {
      const rounded = Math.max(0, Math.min(100, Math.round(pct * 10) / 10));
      const speed = rawYt[2] && !/unknown/i.test(rawYt[2]) ? rawYt[2] : null;
      const eta = rawYt[3] && !/unknown/i.test(rawYt[3]) ? rawYt[3] : rounded >= 100 ? "00:00" : null;
      return { percent: rounded, speed, eta };
    }
  }

  const fmt = clean.match(
    /(?:Download|TikTok[^\d%]{0,24})?\s*(\d+(?:\.\d+)?)%(?:\s+of\s+(?:~\s*)?[^\s·]+)?(?:\s*·\s*(?!ETA\b)([^·\s]+(?:\/s)?))?(?:\s*·\s*ETA\s+([^\s·]+))?/i,
  );
  if (fmt && (clean.includes("%") && (clean.includes("Download") || clean.includes("ETA") || /\/s\b/i.test(clean)))) {
    const pct = Number.parseFloat(fmt[1]!);
    const rounded = Number.isFinite(pct)
      ? Math.max(0, Math.min(100, Math.round(pct * 10) / 10))
      : null;
    const speed = fmt[2] && !/^ETA$/i.test(fmt[2]) ? fmt[2] : null;
    const eta = fmt[3] ?? null;
    return { percent: rounded, speed, eta };
  }

  return null;
}

export function resolveStep1DownloadDisplay(opts: {
  downloadPercent?: number | null;
  downloadSpeed?: string | null;
  downloadEta?: string | null;
  elapsedSeconds?: number | null;
  durationSeconds?: number | null;
  localElapsedSec?: number;
  logs?: ReadonlyArray<{ detail?: string | null }>;
}): Step1DownloadDisplay {
  let logPercent: number | null = null;
  let logSpeed: string | null = null;
  let logEta: string | null = null;

  const logs = opts.logs ?? [];
  for (let i = logs.length - 1; i >= 0; i -= 1) {
    const parsed = parseLinkDownloadLogTelemetry(logs[i]?.detail ?? "");
    if (!parsed) continue;
    if (logPercent === null && parsed.percent !== null) logPercent = parsed.percent;
    if (!logSpeed && parsed.speed) logSpeed = parsed.speed;
    if (!logEta && parsed.eta) logEta = parsed.eta;
    if (logPercent !== null && logSpeed && logEta) break;
  }

  const srcPct =
    typeof opts.downloadPercent === "number" && Number.isFinite(opts.downloadPercent)
      ? Math.max(0, Math.min(100, Math.round(opts.downloadPercent * 10) / 10))
      : null;
  const percent =
    srcPct !== null && logPercent !== null
      ? Math.max(srcPct, logPercent)
      : srcPct ?? logPercent ?? 0;

  const percentLabel = Number.isInteger(percent) ? `${percent}%` : `${percent.toFixed(1)}%`;
  const speed = opts.downloadSpeed || logSpeed || null;
  const elapsedSec = Math.max(
    0,
    Math.round(opts.localElapsedSec ?? 0),
    typeof opts.elapsedSeconds === "number" && Number.isFinite(opts.elapsedSeconds)
      ? Math.round(opts.elapsedSeconds)
      : 0,
  );
  const directEta = opts.downloadEta || logEta;
  const heuristicEta = computePipelineEta({
    progressPct: percent,
    elapsedSec,
    sourceSeconds: opts.durationSeconds,
    status: "RUNNING",
  });
  const etaDisplay = directEta
    ? directEta
    : heuristicEta.remainingSeconds !== null
      ? `~Est. ${heuristicEta.formattedMmSs}`
      : "--:--";

  return {
    percent,
    percentLabel,
    speed,
    etaDisplay,
    elapsedSec,
  };
}

