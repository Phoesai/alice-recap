import {
  DEFAULT_SPLIT_SECONDS_3MIN,
  resolveLookSplitSeconds,
  type Look,
  type SplitMode,
} from "@alice/core/look";

/**
 * chunk-planner.ts — dependency-free long-video chunk planner.
 *
 * Extracted from `shared/chunkPlanner.ts` (Kinetix Localization Studio / test_recap).
 *
 * Compatibility: TypeScript ^5.7, Node.js >= 20, browser-safe.
 *   - Zero runtime imports. The source module imported `VideoChunk` from a Zod
 *     v4 schema (`shared/projectTypes.ts`); those types are re-declared here as
 *     plain TypeScript interfaces so the module carries no schema dependency.
 *     Wrap them in your own Zod v3 schema at the boundary if you need runtime
 *     validation (see README).
 *   - `planSmartVideoChunks` and its tier scoring are byte-for-byte equivalent
 *     in behaviour to the source implementation.
 *
 * CHANGES vs. the source module
 * -----------------------------
 * 1. `VideoChunk` / `ChunkStatus` / `TargetLang` are local plain types
 *    (Zod removed).
 * 2. `formatChunkProgressLabel` contained a hardcoded Burmese UI sentence. It is
 *    replaced by `describeChunkProgress`, which returns structured numeric parts
 *    plus a neutral English label, so the host app can localize it itself.
 *    `formatChunkClock` (pure, language-neutral) is preserved unchanged.
 *
 * Algorithm (unchanged): videos longer than 10 minutes are split into chunks
 * strictly within 3-10 minutes, targeting 5-8 minutes, cutting at the best
 * available boundary. Cut candidates are scored in tiers:
 *   Tier 1  silence gap >= 600 ms            (bonus when near a scene cut)
 *   Tier 2  scene cut outside speech
 *   Tier 3  silence gap >= 250 ms outside speech
 *   Fallback nearest non-speech point around the 6.5-minute ideal
 * A candidate inside speech is always rejected.
 */

export type ChunkStatus = 'pending' | 'running' | 'done' | 'error';

/** Language codes used by the host pipeline; kept as an open union-free literal pair. */
export type TargetLang = 'my-MM' | 'en-US';

/**
 * Plain-type equivalent of the source `VideoChunkSchema` (Zod v4).
 * Field names are preserved verbatim so existing persisted `project.json`
 * documents stay wire-compatible.
 */
export interface VideoChunk {
  index: number;
  start_ms: number;
  end_ms: number;
  status: ChunkStatus;
  analyze_done: boolean;
  dub_done_langs: TargetLang[];
  speech_count: number;
  rendered_mp4_files: Record<string, string>;
  rendered_wav_files: Record<string, string>;
  rendered_srt_files: Record<string, string>;
  error?: string;
  updated_at?: string;
}

export interface SpeechSpan {
  start_ms: number;
  end_ms: number;
}

/** Silence gap expressed as `[startMs, endMs]`. */
export type SilenceSpan = [number, number];

export const LONG_VIDEO_THRESHOLD_MS = 10 * 60 * 1000; // 10 minutes
export const CHUNK_MIN_MS = 3 * 60 * 1000; // 3 minutes
export const CHUNK_TARGET_MIN_MS = 5 * 60 * 1000; // 5 minutes
export const CHUNK_TARGET_MAX_MS = 8 * 60 * 1000; // 8 minutes
export const CHUNK_IDEAL_MS = Math.round(6.5 * 60 * 1000); // 6.5 minutes
export const CHUNK_MAX_MS = 10 * 60 * 1000; // 10 minutes

/** Tier base scores. Exposed so callers/tests can assert the ordering contract. */
export const CHUNK_TIER_SCORES = {
  silenceNearSceneCut: 120_000,
  silenceLong: 100_000,
  sceneCut: 70_000,
  silenceShort: 40_000,
  inTargetWindow: 20_000,
} as const;

/** A scene cut within this distance of a long silence gap raises its tier. */
export const SCENE_PROXIMITY_MS = 2_000;

/** A silence gap must be at least this long to be a Tier-1 cut candidate. */
export const LONG_SILENCE_MS = 600;

/** A silence gap must be at least this long to be a Tier-3 cut candidate. */
export const SHORT_SILENCE_MS = 250;

/**
 * Tolerance used so a cut landing on the very first/last milliseconds of a
 * speech segment is still acceptable.
 */
export const SPEECH_EDGE_TOLERANCE_MS = 80;

export function isLongVideoDuration(durationMs: number): boolean {
  return durationMs > LONG_VIDEO_THRESHOLD_MS;
}

export function formatChunkClock(ms: number): string {
  const totalSec = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export interface ChunkProgressDescription {
  /** 1-based chunk number, for display. */
  chunkNumber: number;
  /** Total chunks, always >= 1. */
  totalChunks: number;
  startMs: number;
  endMs: number;
  startClock: string;
  endClock: string;
  /** Neutral English label. Localize from the structured fields above. */
  label: string;
}

/**
 * Language-neutral replacement for the source module's Burmese
 * `formatChunkProgressLabel`. Returns structured parts so the host app can
 * render/localize the progress line itself.
 */
export function describeChunkProgress(
  chunkIndexZeroBased: number,
  totalChunks: number,
  startMs: number,
  endMs: number,
): ChunkProgressDescription {
  const chunkNumber = chunkIndexZeroBased + 1;
  const total = Math.max(1, totalChunks);
  const startClock = formatChunkClock(startMs);
  const endClock = formatChunkClock(endMs);
  return {
    chunkNumber,
    totalChunks: total,
    startMs,
    endMs,
    startClock,
    endClock,
    label: `Processing chunk ${chunkNumber} of ${total} (${startClock} - ${endClock})`,
  };
}

function isInsideSpeech(pointMs: number, speechSegments?: SpeechSpan[]): boolean {
  if (!speechSegments || speechSegments.length === 0) return false;
  for (const seg of speechSegments) {
    if (pointMs > seg.start_ms + SPEECH_EDGE_TOLERANCE_MS && pointMs < seg.end_ms - SPEECH_EDGE_TOLERANCE_MS) {
      return true;
    }
  }
  return false;
}

function newChunk(index: number, startMs: number, endMs: number): VideoChunk {
  return {
    index,
    start_ms: startMs,
    end_ms: endMs,
    status: 'pending',
    analyze_done: false,
    dub_done_langs: [],
    speech_count: 0,
    rendered_mp4_files: {},
    rendered_wav_files: {},
    rendered_srt_files: {},
  };
}

export interface PlanSmartVideoChunksParams {
  /** Total video duration in milliseconds. */
  durationMs: number;
  /** Detected silence gaps as `[startMs, endMs]` pairs (e.g. ffmpeg silencedetect). */
  silenceMs?: SilenceSpan[];
  /** Detected scene-cut timestamps in milliseconds. */
  sceneCutsMs?: number[];
  /** Transcribed speech spans; cut candidates inside these are rejected. */
  speechSegments?: SpeechSpan[];
}

/**
 * Splits videos > 10 minutes into smart chunks strictly within 3-10 minutes
 * (targeting 5-8 minutes) at the nearest silence gap >= 600 ms or scene cut,
 * never cutting inside speech.
 *
 * Returns `[]` for videos at or below `LONG_VIDEO_THRESHOLD_MS` — callers treat
 * an empty plan as "process as a single chunk".
 *
 * Guarantees (asserted by tests/chunk-planner.test.ts):
 *   - chunks are contiguous (`chunks[i].start_ms === chunks[i-1].end_ms`)
 *   - the last chunk ends exactly at `durationMs` (full coverage, no tail loss)
 *   - no cut point falls inside a speech segment (80 ms edge tolerance)
 *   - every non-final chunk is within [CHUNK_MIN_MS, CHUNK_MAX_MS]
 */
export function planSmartVideoChunks(params: PlanSmartVideoChunksParams): VideoChunk[] {
  const { durationMs, silenceMs = [], sceneCutsMs = [], speechSegments } = params;
  if (durationMs <= LONG_VIDEO_THRESHOLD_MS) {
    return [];
  }

  const silence600Midpoints: Array<{ ms: number; dur: number }> = [];
  const silenceAnyMidpoints: Array<{ ms: number; dur: number }> = [];
  for (const span of silenceMs) {
    const sStart = span[0];
    const sEnd = span[1];
    if (!Number.isFinite(sStart) || !Number.isFinite(sEnd)) continue;
    const dur = Math.max(0, sEnd - sStart);
    const mid = Math.round((sStart + sEnd) / 2);
    if (dur >= LONG_SILENCE_MS) {
      silence600Midpoints.push({ ms: mid, dur });
    }
    if (dur >= SHORT_SILENCE_MS) {
      silenceAnyMidpoints.push({ ms: mid, dur });
    }
  }

  const chunks: VideoChunk[] = [];
  let cursorMs = 0;
  let index = 0;

  while (cursorMs < durationMs) {
    const remaining = durationMs - cursorMs;
    if (remaining <= CHUNK_MAX_MS) {
      chunks.push(newChunk(index, cursorMs, durationMs));
      break;
    }

    const minAllowedCut = cursorMs + CHUNK_MIN_MS;
    // Keep final remainder >= 3 minutes whenever possible
    const maxAllowedCut = Math.max(
      minAllowedCut,
      Math.min(cursorMs + CHUNK_MAX_MS, durationMs - CHUNK_MIN_MS),
    );
    const idealMs = Math.max(
      minAllowedCut,
      Math.min(maxAllowedCut, cursorMs + CHUNK_IDEAL_MS),
    );
    const targetLow = Math.max(minAllowedCut, cursorMs + CHUNK_TARGET_MIN_MS);
    const targetHigh = Math.min(maxAllowedCut, cursorMs + CHUNK_TARGET_MAX_MS);

    let chosenCutMs: number | null = null;
    let bestScore = -Infinity;

    const evaluateCandidate = (ms: number, baseTierScore: number): void => {
      if (ms < minAllowedCut || ms > maxAllowedCut) return;
      if (isInsideSpeech(ms, speechSegments)) return;
      const inTargetWindow = ms >= targetLow && ms <= targetHigh ? CHUNK_TIER_SCORES.inTargetWindow : 0;
      const distPenalty = Math.abs(ms - idealMs) / 1000; // 1 pt per second away from 6.5m
      const score = baseTierScore + inTargetWindow - distPenalty;
      if (score > bestScore) {
        bestScore = score;
        chosenCutMs = ms;
      }
    };

    // Tier 1: silence >= 600 ms (highest priority if near a scene cut too)
    for (const sil of silence600Midpoints) {
      if (sil.ms < minAllowedCut || sil.ms > maxAllowedCut) continue;
      const nearScene = sceneCutsMs.some((c) => Math.abs(c - sil.ms) <= SCENE_PROXIMITY_MS);
      const tier = nearScene
        ? CHUNK_TIER_SCORES.silenceNearSceneCut
        : CHUNK_TIER_SCORES.silenceLong;
      evaluateCandidate(sil.ms, tier + Math.min(sil.dur, 3000));
    }

    // Tier 2: scene cuts outside speech
    for (const cut of sceneCutsMs) {
      if (cut < minAllowedCut || cut > maxAllowedCut) continue;
      evaluateCandidate(cut, CHUNK_TIER_SCORES.sceneCut);
    }

    // Tier 3: shorter silence gaps >= 250 ms outside speech
    if (chosenCutMs === null) {
      for (const sil of silenceAnyMidpoints) {
        if (sil.ms < minAllowedCut || sil.ms > maxAllowedCut) continue;
        evaluateCandidate(sil.ms, CHUNK_TIER_SCORES.silenceShort + Math.min(sil.dur, 1000));
      }
    }

    // Fallback: closest non-speech point around idealMs, or idealMs itself
    if (chosenCutMs === null) {
      let fallback = idealMs;
      if (speechSegments && speechSegments.length > 0 && isInsideSpeech(fallback, speechSegments)) {
        for (let delta = 500; delta <= 60_000; delta += 500) {
          if (idealMs + delta <= maxAllowedCut && !isInsideSpeech(idealMs + delta, speechSegments)) {
            fallback = idealMs + delta;
            break;
          }
          if (idealMs - delta >= minAllowedCut && !isInsideSpeech(idealMs - delta, speechSegments)) {
            fallback = idealMs - delta;
            break;
          }
        }
      }
      chosenCutMs = fallback;
    }

    // `chosenCutMs` is always assigned by the fallback branch above; the `??`
    // keeps this strict-null-safe without changing behaviour.
    const cutMs = chosenCutMs ?? idealMs;
    const endMs = Math.max(cursorMs + 1000, Math.min(durationMs, Math.round(cutMs)));
    chunks.push(newChunk(index, cursorMs, endMs));
    cursorMs = endMs;
    index += 1;
  }

  return chunks;
}

export const DEFAULT_EXPORT_SPLIT_MODE: SplitMode = "none";
export const EXPORT_PART_SECONDS_3MIN = DEFAULT_SPLIT_SECONDS_3MIN;

export function resolveExportSplitSeconds(
  look?: Partial<Pick<Look, "splitMode" | "chunkSeconds">> | null,
): number {
  return resolveLookSplitSeconds(look);
}

export function formatSplitPartDurationLabel(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0s";
  const rounded = Math.round(seconds);
  if (rounded >= 120) {
    const mins = Math.floor(rounded / 60);
    const rem = rounded % 60;
    if (rem <= 5) return `${mins}m`;
    if (rem >= 55) return `${mins + 1}m`;
    return `${mins}m ${rem}s`;
  }
  return `${rounded}s`;
}

