import { ApiError } from "./errors";

export const JOB_STATUSES = [
  "QUEUED",
  "AWAITING_VIDEO",
  "RUNNING",
  "AWAITING_TRANSLATION",
  "AWAITING_REVIEW",
  "AWAITING_BROWSER_RENDER",
  "DONE",
  "FAILED",
  "CANCELLED",
  "EXPIRED",
] as const;

export type JobStatus = (typeof JOB_STATUSES)[number];

/** Allowed job state transitions (plan §9.1 + invariant I5 + retry from FAILED/CANCELLED §7.3). */
export const ALLOWED_TRANSITIONS: Record<JobStatus, readonly JobStatus[]> = {
  QUEUED: ["AWAITING_VIDEO", "QUEUED", "RUNNING", "FAILED", "CANCELLED"],
  AWAITING_VIDEO: ["QUEUED", "CANCELLED"],
  RUNNING: [
    "AWAITING_TRANSLATION",
    "AWAITING_REVIEW",
    "AWAITING_BROWSER_RENDER",
    "DONE",
    "FAILED",
    "CANCELLED",
  ],
  AWAITING_TRANSLATION: ["RUNNING", "CANCELLED"],
  AWAITING_REVIEW: ["RUNNING", "CANCELLED"],
  AWAITING_BROWSER_RENDER: ["RUNNING", "DONE", "FAILED", "CANCELLED"],
  DONE: ["EXPIRED"],
  FAILED: ["QUEUED"],
  CANCELLED: ["QUEUED"],
  EXPIRED: [],
};

export function canTransition(from: string, to: string): boolean {
  const allowed = ALLOWED_TRANSITIONS[from as JobStatus];
  if (!allowed) return false;
  return (allowed as readonly string[]).includes(to);
}

export function assertValidTransition(from: string, to: string): void {
  if (!canTransition(from, to)) {
    throw new ApiError("JOB_NOT_READY", `Invalid job transition ${from} -> ${to}`);
  }
}

export type TranscriptSegment = {
  start: number;
  end: number;
  text: string;
  translated?: string;
};

export type RecapKeepRange = {
  start: number;
  end: number;
};

export type RecapPlan = {
  keep: RecapKeepRange[];
  order: number[];
  title: string;
  hook: string;
};

export function maxCharsPerLine(lang: string): number {
  return lang === "my" || lang === "th" ? 35 : 42;
}

export function formatSrtTimestamp(rawSeconds: number): string {
  const clamped = Math.max(0, Number.isFinite(rawSeconds) ? rawSeconds : 0);
  const totalMs = Math.round(clamped * 1000);
  const ms = totalMs % 1000;
  const totalSec = Math.floor(totalMs / 1000);
  const sec = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const min = totalMin % 60;
  const hr = Math.floor(totalMin / 60);

  const p2 = (n: number) => String(n).padStart(2, "0");
  const p3 = (n: number) => String(n).padStart(3, "0");
  return `${p2(hr)}:${p2(min)}:${p2(sec)},${p3(ms)}`;
}

/**
 * Wraps caption text into at most `maxLines` lines, each <= `maxChars` code points.
 * Handles both space-delimited Latin text and space-free Burmese/Thai text.
 */
export function wrapSubtitleLines(text: string, maxChars: number, maxLines = 2): string[] {
  const normalized = text.replace(/\r?\n/g, " ").replace(/\s+/g, " ").trim();
  if (!normalized) return [""];

  const chars = [...normalized];
  if (chars.length <= maxChars) return [normalized];

  const lines: string[] = [];
  let cursor = 0;

  while (cursor < chars.length && lines.length < maxLines) {
    const remaining = chars.length - cursor;
    if (remaining <= maxChars) {
      lines.push(chars.slice(cursor).join("").trim());
      cursor = chars.length;
      break;
    }

    if (lines.length === maxLines - 1) {
      const slice = chars.slice(cursor, cursor + maxChars).join("").trimEnd();
      lines.push(slice.length > 1 ? `${slice.slice(0, -1)}…` : slice);
      cursor = chars.length;
      break;
    }

    const windowEnd = cursor + maxChars;
    let breakAt = -1;
    for (let i = windowEnd; i > cursor + Math.floor(maxChars * 0.4); i -= 1) {
      if (chars[i] === " ") {
        breakAt = i;
        break;
      }
    }
    if (breakAt === -1) breakAt = windowEnd;

    lines.push(chars.slice(cursor, breakAt).join("").trim());
    cursor = chars[breakAt] === " " ? breakAt + 1 : breakAt;
  }

  return lines.filter((l) => l.length > 0);
}

/**
 * Converts segments into strict UTF-8 LF SRT per plan §10.6:
 * - <= 2 lines per cue
 * - <= 35 chars/line for Burmese/Thai, <= 42 otherwise
 */
export function segmentsToSrt(segments: readonly TranscriptSegment[], lang: string): string {
  const maxChars = maxCharsPerLine(lang);
  const blocks: string[] = [];
  let index = 1;

  for (const seg of segments) {
    const start = Math.max(0, seg.start);
    const end = Math.max(start + 0.1, seg.end);
    const rawText = (seg.translated ?? seg.text ?? "").trim();
    if (!rawText) continue;

    const lines = wrapSubtitleLines(rawText, maxChars, 2);
    blocks.push(`${index}\n${formatSrtTimestamp(start)} --> ${formatSrtTimestamp(end)}\n${lines.join("\n")}`);
    index += 1;
  }

  return blocks.length > 0 ? `${blocks.join("\n\n")}\n` : "";
}

/**
 * Validates recap-script plan per plan §11.5:
 * - each kept range >= 2s (unless total source < 4s)
 * - total kept duration <= 60% of source
 * - no duplicate segments or out-of-range order indices
 */
export function validateRecapPlan(plan: RecapPlan, sourceSeconds: number): boolean {
  if (!Array.isArray(plan.keep) || plan.keep.length === 0) return false;
  if (!Array.isArray(plan.order) || plan.order.length !== plan.keep.length) return false;

  const minSegLen = sourceSeconds >= 6 ? 2 : 0.5;
  const maxTotal = Math.max(minSegLen, sourceSeconds * 0.6);

  const seenOrder = new Set<number>();
  for (const idx of plan.order) {
    if (!Number.isInteger(idx) || idx < 0 || idx >= plan.keep.length || seenOrder.has(idx)) {
      return false;
    }
    seenOrder.add(idx);
  }

  let total = 0;
  for (let i = 0; i < plan.keep.length; i += 1) {
    const r = plan.keep[i]!;
    if (!Number.isFinite(r.start) || !Number.isFinite(r.end) || r.start < 0 || r.end > sourceSeconds + 0.5) {
      return false;
    }
    const dur = r.end - r.start;
    if (dur < minSegLen) return false;
    if (i > 0 && r.start < plan.keep[i - 1]!.end - 0.05) return false;
    total += dur;
  }

  return total <= maxTotal + 0.25;
}

/**
 * Deterministic fallback recap intervals (plan §11.5):
 * samples from first 40%, middle 30%, and last 30%, capped <= 60% of source.
 */
export function buildFallbackRecapPlan(sourceSeconds: number, title = "Video Recap"): RecapPlan {
  const safeDur = Math.max(4, sourceSeconds);
  const budget = Math.max(2, safeDur * 0.55);

  if (safeDur < 12) {
    return {
      keep: [{ start: 0, end: Number(Math.min(safeDur, budget).toFixed(2)) }],
      order: [0],
      title,
      hook: title,
    };
  }

  const s1Dur = Math.max(2, Number((budget * 0.4).toFixed(2)));
  const s2Dur = Math.max(2, Number((budget * 0.3).toFixed(2)));
  const s3Dur = Math.max(2, Number((budget * 0.3).toFixed(2)));

  const s1Start = 0;
  const s2Start = Number(Math.max(s1Start + s1Dur + 0.5, safeDur * 0.42).toFixed(2));
  const s3Start = Number(Math.max(s2Start + s2Dur + 0.5, safeDur - s3Dur).toFixed(2));

  const keep: RecapKeepRange[] = [
    { start: s1Start, end: Number(Math.min(safeDur, s1Start + s1Dur).toFixed(2)) },
    { start: s2Start, end: Number(Math.min(safeDur, s2Start + s2Dur).toFixed(2)) },
  ];
  if (s3Start < safeDur - 1.5 && s3Start > keep[1]!.end) {
    keep.push({ start: s3Start, end: Number(Math.min(safeDur, s3Start + s3Dur).toFixed(2)) });
  }

  return {
    keep,
    order: keep.map((_, idx) => idx),
    title,
    hook: title,
  };
}
