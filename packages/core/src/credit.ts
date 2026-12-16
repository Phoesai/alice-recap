/**
 * ALICE Recap — credit math & admin unlimited policy (plan §12.1). Pure functions only, no I/O.
 * 1 credit = 1 minute. SUBTITLE costs half. Minimum 1 credit.
 * ADMIN accounts bypass all credit, daily quota, concurrency, plan-lock, and length caps.
 */
export type JobMode = "AI" | "PRO" | "SUBTITLE" | "MANUAL" | "DUBBING";

export const DEFAULT_ADMIN_EMAILS = [
  "starex9848@gmail.com",
  "phoesai999@gmail.com",
] as const;

export const ADMIN_UNLIMITED_MAX_LEN_MIN = 180;

export function getAdminEmailList(extraCsv?: string): string[] {
  const out = new Set<string>(DEFAULT_ADMIN_EMAILS.map((e) => e.toLowerCase()));
  if (extraCsv) {
    for (const part of extraCsv.split(/[,;]/)) {
      const cleaned = part.trim().toLowerCase();
      if (cleaned) out.add(cleaned);
    }
  }
  return [...out];
}

export function isAdminEmail(email: string, extraCsv?: string): boolean {
  const normalized = email.trim().toLowerCase();
  if (!normalized) return false;
  return getAdminEmailList(extraCsv).includes(normalized);
}

export function isUnlimitedAdmin(user: { role?: string | null } | null | undefined): boolean {
  return user?.role === "ADMIN";
}

export const MODE_MULTIPLIER: Record<JobMode, number> = {
  AI: 1,
  PRO: 1,
  SUBTITLE: 0.5,
  MANUAL: 0,
  DUBBING: 1,
};

/** Credits for a job of `sourceSeconds`, rounded up, never below 1 (except MANUAL). */
export function creditsForJob(sourceSeconds: number, mode: JobMode): number {
  if (!Number.isFinite(sourceSeconds) || sourceSeconds <= 0) {
    throw new RangeError("sourceSeconds must be a positive finite number");
  }
  if (mode === "MANUAL") return 0;
  const raw = Math.ceil((sourceSeconds / 60) * MODE_MULTIPLIER[mode]);
  return Math.max(1, raw);
}

/**
 * Studio's bundled per-minute estimate allocates one fifth to speech-to-text.
 * When users provide timed subtitle cues, waive that allocated STT portion only.
 */
export function sttCreditPortionForJob(sourceSeconds: number, mode: JobMode): number {
  if (mode === "MANUAL") return 0;
  return Math.floor(creditsForJob(sourceSeconds, mode) / 5);
}

export function estimateJobCreditBreakdown(
  sourceSeconds: number,
  mode: JobMode,
  subtitlesProvided = false,
): { totalCredits: number; sttCredits: number } {
  const bundledTotal = creditsForJob(sourceSeconds, mode);
  const sttCredits = subtitlesProvided ? 0 : sttCreditPortionForJob(sourceSeconds, mode);
  return {
    totalCredits: subtitlesProvided
      ? Math.max(0, bundledTotal - sttCreditPortionForJob(sourceSeconds, mode))
      : bundledTotal,
    sttCredits,
  };
}

export function creditsForJobWithSubtitleSegments(sourceSeconds: number, mode: JobMode): number {
  return estimateJobCreditBreakdown(sourceSeconds, mode, true).totalCredits;
}

/** How many minutes of video a credit balance buys at a given rate. */
export function minutesForCredits(credits: number, creditsPerMinute = 1): number {
  if (creditsPerMinute <= 0) throw new RangeError("creditsPerMinute must be > 0");
  return Math.floor(credits / creditsPerMinute);
}

export type AffordabilityInput = {
  role?: "USER" | "ADMIN";
  credits: number;
  cost: number;
  planId: string;
  dailyJobsCount: number;
  freeJobsPerDay: number;
  concurrentJobs: number;
  maxConcurrentJobs: number;
  mode: JobMode;
  /** A validated client-provided primary AI key authorizes zero-credit BYOK processing. */
  byok?: boolean;
};

export type AffordabilityResult =
  | { ok: true }
  | {
      ok: false;
      code: "INSUFFICIENT_CREDITS" | "DAILY_LIMIT_REACHED" | "TOO_MANY_JOBS" | "PLAN_MANUAL_ONLY";
      details?: Record<string, unknown>;
    };

/** Server-side admission checks, in the order the plan specifies (§12.3). */
export function checkJobAdmission(input: AffordabilityInput): AffordabilityResult {
  if (input.role === "ADMIN") {
    return { ok: true };
  }
  if (input.concurrentJobs >= input.maxConcurrentJobs) {
    return { ok: false, code: "TOO_MANY_JOBS", details: { limit: input.maxConcurrentJobs } };
  }
  if (input.planId === "free") {
    if (input.mode !== "MANUAL" && !input.byok) return { ok: false, code: "PLAN_MANUAL_ONLY" };
    if (input.dailyJobsCount >= input.freeJobsPerDay) {
      return { ok: false, code: "DAILY_LIMIT_REACHED", details: { limit: input.freeJobsPerDay } };
    }
    return { ok: true };
  }
  if (input.credits < input.cost) {
    return { ok: false, code: "INSUFFICIENT_CREDITS", details: { need: input.cost, have: input.credits } };
  }
  return { ok: true };
}
