export const FUNNEL_STEPS = [
  "visit",
  "signup",
  "plan_view",
  "order_created",
  "order_paid",
  "job_created",
  "job_done",
] as const;

export type FunnelStep = (typeof FUNNEL_STEPS)[number];

export type FunnelStepSummary = {
  step: FunnelStep;
  count: number;
  conversionFromPrevPct: number;
  conversionFromVisitPct: number;
};

export function buildFunnelStats(
  events: Array<{ step: string; at?: Date | string }>,
  opts?: { days?: number; now?: Date },
): {
  days: number;
  steps: FunnelStepSummary[];
  totalEvents: number;
} {
  const days = Math.max(1, Math.min(90, opts?.days ?? 7));
  const nowMs = (opts?.now ?? new Date()).getTime();
  const cutoff = nowMs - days * 24 * 60 * 60 * 1000;

  const counts = new Map<FunnelStep, number>();
  for (const s of FUNNEL_STEPS) counts.set(s, 0);

  let totalEvents = 0;
  for (const ev of events) {
    if (ev.at) {
      const ms = ev.at instanceof Date ? ev.at.getTime() : new Date(ev.at).getTime();
      if (Number.isFinite(ms) && ms < cutoff) continue;
    }
    const normalized = ev.step as FunnelStep;
    if (counts.has(normalized)) {
      counts.set(normalized, (counts.get(normalized) ?? 0) + 1);
      totalEvents += 1;
    }
  }

  const visitCount = counts.get("visit") ?? 0;
  const steps: FunnelStepSummary[] = [];
  let prevCount = 0;

  for (let i = 0; i < FUNNEL_STEPS.length; i += 1) {
    const step = FUNNEL_STEPS[i]!;
    const count = counts.get(step) ?? 0;
    const basePrev = i === 0 ? count : prevCount;
    const conversionFromPrevPct =
      i === 0 ? (count > 0 ? 100 : 0) : basePrev > 0 ? Math.round((count / basePrev) * 1000) / 10 : 0;
    const conversionFromVisitPct =
      visitCount > 0 ? Math.round((count / visitCount) * 1000) / 10 : i === 0 ? 0 : 0;

    steps.push({
      step,
      count,
      conversionFromPrevPct,
      conversionFromVisitPct,
    });
    prevCount = count;
  }

  return { days, steps, totalEvents };
}

export type FailedByStepRow = {
  stage: string;
  errorCode: string;
  count: number;
};

export function buildFailedByStepStats(
  failedJobs: Array<{ stage: string | null; errorCode: string | null }>,
): FailedByStepRow[] {
  const map = new Map<string, FailedByStepRow>();
  for (const j of failedJobs) {
    const stage = j.stage || "unknown";
    const errorCode = j.errorCode || "INTERNAL";
    const key = `${stage}::${errorCode}`;
    const existing = map.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      map.set(key, { stage, errorCode, count: 1 });
    }
  }
  return [...map.values()].sort((a, b) => b.count - a.count || a.stage.localeCompare(b.stage));
}

export type DiskUsageSummary = {
  storageBytes: number;
  freeBytes: number;
  totalBytes: number;
  percentUsed: number;
  alertThresholdPct: number;
  alert: boolean;
};

export function computeDiskUsageSummary(opts: {
  storageBytes: number;
  freeBytes: number;
  totalBytes: number;
  alertThresholdPct?: number;
}): DiskUsageSummary {
  const threshold = opts.alertThresholdPct ?? 80;
  const total = Math.max(0, opts.totalBytes);
  const free = Math.max(0, opts.freeBytes);
  const used = total > 0 ? Math.max(0, total - free) : Math.max(0, opts.storageBytes);
  const percentUsed = total > 0 ? Math.min(100, Math.round((used / total) * 1000) / 10) : 0;

  return {
    storageBytes: Math.max(0, opts.storageBytes),
    freeBytes: free,
    totalBytes: total,
    percentUsed,
    alertThresholdPct: threshold,
    alert: percentUsed >= threshold,
  };
}

export const MONITORED_PROVIDERS = ["groq", "assemblyai", "gemini", "edge", "openrouter"] as const;

export type BreakerStatusRow = {
  provider: string;
  state: "closed" | "open" | "half-open";
  source: "runtime" | "setting";
};

export function mergeBreakerStatuses(
  settingValue: Record<string, unknown> | null | undefined,
  runtimeSnapshots?: Array<{ id: string; state: "closed" | "open" | "half-open" }>,
): BreakerStatusRow[] {
  const runtimeMap = new Map<string, "closed" | "open" | "half-open">();
  for (const r of runtimeSnapshots ?? []) {
    const cleanId = r.id.replace(/^(stt|translate|tts):/, "");
    runtimeMap.set(cleanId, r.state);
  }

  return MONITORED_PROVIDERS.map((provider) => {
    const rt = runtimeMap.get(provider);
    if (rt) {
      return { provider, state: rt, source: "runtime" as const };
    }
    const raw = settingValue?.[provider];
    const state =
      raw === "open" || raw === "half-open" || raw === "closed" ? raw : ("closed" as const);
    return { provider, state, source: "setting" as const };
  });
}
