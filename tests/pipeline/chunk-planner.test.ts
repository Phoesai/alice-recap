import { describe, expect, it } from 'vitest';

import {
  CHUNK_MAX_MS,
  CHUNK_MIN_MS,
  LONG_VIDEO_THRESHOLD_MS,
  describeChunkProgress,
  formatChunkClock,
  isLongVideoDuration,
  planSmartVideoChunks,
  type SilenceSpan,
  type SpeechSpan,
} from '../../packages/pipeline/src/chunk-planner';

const MINUTE = 60_000;

/**
 * Realistic 65-minute timeline: a >= 600 ms silence gap every `gapEveryMinutes`,
 * with a 40 s speech span that ENDS 20 s before each gap. The gap is therefore a
 * legal cut point and the surrounding speech is protected.
 *
 * (An earlier draft of this fixture put a speech span starting exactly at each
 * gap, which made every candidate "inside speech" and forced the documented
 * fallback path. That was a fixture bug, not a planner bug.)
 */
function buildScenario(totalMinutes: number, gapEveryMinutes = 5): {
  durationMs: number;
  silenceMs: SilenceSpan[];
  sceneCutsMs: number[];
  speechSegments: SpeechSpan[];
} {
  const durationMs = totalMinutes * MINUTE;
  const silenceMs: SilenceSpan[] = [];
  const speechSegments: SpeechSpan[] = [];
  const sceneCutsMs: number[] = [];

  for (let gapStart = gapEveryMinutes * MINUTE; gapStart < durationMs; gapStart += gapEveryMinutes * MINUTE) {
    silenceMs.push([gapStart, gapStart + 900]);
    speechSegments.push({ start_ms: gapStart - 60_000, end_ms: gapStart - 20_000 });
    // A scene cut just after the gap: within SCENE_PROXIMITY_MS of the gap
    // midpoint, which promotes that gap to the top tier.
    sceneCutsMs.push(gapStart + 1_500);
  }

  return { durationMs, silenceMs, sceneCutsMs, speechSegments };
}

function isCutInsideSpeech(pointMs: number, speechSegments: SpeechSpan[]): boolean {
  return speechSegments.some(
    (s) => pointMs > s.start_ms + 80 && pointMs < s.end_ms - 80,
  );
}

describe('short-video threshold bypass', () => {
  it('returns 0 chunks for an 8-minute video', () => {
    expect(planSmartVideoChunks(buildScenario(8))).toEqual([]);
  });

  it('returns 0 chunks at exactly the 10-minute threshold', () => {
    expect(planSmartVideoChunks({ durationMs: LONG_VIDEO_THRESHOLD_MS })).toEqual([]);
    expect(isLongVideoDuration(LONG_VIDEO_THRESHOLD_MS)).toBe(false);
  });

  it('starts chunking just above the threshold', () => {
    const plan = planSmartVideoChunks({ durationMs: LONG_VIDEO_THRESHOLD_MS + 1 });
    expect(isLongVideoDuration(LONG_VIDEO_THRESHOLD_MS + 1)).toBe(true);
    expect(plan.length).toBeGreaterThan(0);
    expect(plan[plan.length - 1]?.end_ms).toBe(LONG_VIDEO_THRESHOLD_MS + 1);
  });

  it('returns 0 chunks when no silence or scene data is supplied for a short video', () => {
    expect(planSmartVideoChunks({ durationMs: 5 * MINUTE })).toEqual([]);
  });
});

describe('65-minute video planning', () => {
  const scenario = buildScenario(65);
  const plan = planSmartVideoChunks(scenario);

  it('produces multiple chunks', () => {
    expect(plan.length).toBeGreaterThan(1);
  });

  it('covers the full duration with no gaps', () => {
    expect(plan[0]?.start_ms).toBe(0);
    expect(plan[plan.length - 1]?.end_ms).toBe(scenario.durationMs);
  });

  it('is strictly contiguous', () => {
    for (let i = 1; i < plan.length; i++) {
      expect(plan[i]?.start_ms, `chunk ${i} does not start where chunk ${i - 1} ended`).toBe(
        plan[i - 1]?.end_ms,
      );
    }
  });

  it('has ascending indices and strictly increasing, positive-length spans', () => {
    plan.forEach((chunk, idx) => {
      expect(chunk.index).toBe(idx);
      expect(chunk.end_ms).toBeGreaterThan(chunk.start_ms);
      expect(chunk.status).toBe('pending');
      expect(chunk.analyze_done).toBe(false);
      expect(chunk.dub_done_langs).toEqual([]);
      expect(chunk.rendered_mp4_files).toEqual({});
    });
  });

  it('never cuts inside a speech segment', () => {
    for (let i = 0; i < plan.length - 1; i++) {
      const cutPoint = plan[i]?.end_ms ?? 0;
      expect(
        isCutInsideSpeech(cutPoint, scenario.speechSegments),
        `cut at ${cutPoint} ms lands inside speech`,
      ).toBe(false);
    }
  });

  it('keeps every non-final chunk within the 3-10 minute bounds', () => {
    for (let i = 0; i < plan.length - 1; i++) {
      const chunk = plan[i];
      if (!chunk) continue;
      const len = chunk.end_ms - chunk.start_ms;
      expect(len, `chunk ${i} is ${len} ms`).toBeGreaterThanOrEqual(CHUNK_MIN_MS);
      expect(len, `chunk ${i} is ${len} ms`).toBeLessThanOrEqual(CHUNK_MAX_MS);
    }
  });

  it('prefers silence gaps, so every interior cut lands on a gap midpoint', () => {
    const gapMidpoints = scenario.silenceMs.map(([s, e]) => Math.round((s + e) / 2));
    const interiorCuts = plan.slice(0, -1).map((c) => c.end_ms);
    expect(interiorCuts.length).toBeGreaterThan(0);
    for (const cut of interiorCuts) {
      expect(gapMidpoints, `cut at ${cut} ms is not a silence-gap midpoint`).toContain(cut);
    }
  });

  it('never picks a bare scene cut when a promoted silence gap is available', () => {
    const sceneCuts = new Set(scenario.sceneCutsMs);
    for (const cut of plan.slice(0, -1).map((c) => c.end_ms)) {
      expect(sceneCuts.has(cut), `cut at ${cut} ms used a scene cut instead of the gap`).toBe(false);
    }
  });

  it('matches the reference plan produced by the source implementation', () => {
    // Verified against shared/chunkPlanner.ts in the source repository: the same
    // input yields 12 chunks, each 5-minute cut landing on a gap midpoint
    // (gapStart + 450 ms), with a 9.99-minute final chunk running to the end.
    const expectedStarts = [
      0,
      ...Array.from({ length: 11 }, (_, i) => (i + 1) * 5 * MINUTE + 450),
    ];
    const expectedEnds = [...expectedStarts.slice(1), 65 * MINUTE];

    expect(plan.length).toBe(12);
    expect(plan.map((c) => c.start_ms)).toEqual(expectedStarts);
    expect(plan.map((c) => c.end_ms)).toEqual(expectedEnds);
    expect((plan[11]?.end_ms ?? 0) - (plan[11]?.start_ms ?? 0)).toBe(599_550);
  });
});

describe('degenerate inputs still produce a usable plan', () => {
  it('plans without any silence or scene data (fallback path)', () => {
    const plan = planSmartVideoChunks({ durationMs: 65 * MINUTE });
    expect(plan.length).toBeGreaterThan(1);
    expect(plan[0]?.start_ms).toBe(0);
    expect(plan[plan.length - 1]?.end_ms).toBe(65 * MINUTE);
    for (let i = 1; i < plan.length; i++) {
      expect(plan[i]?.start_ms).toBe(plan[i - 1]?.end_ms);
    }
  });

  it('plans when speech covers the whole timeline (liveness over speech-safety)', () => {
    const plan = planSmartVideoChunks({
      durationMs: 65 * MINUTE,
      speechSegments: [{ start_ms: 0, end_ms: 65 * MINUTE }],
    });
    // The documented fallback still returns a complete plan rather than looping
    // or dropping the tail, even though no speech-free cut point exists.
    expect(plan.length).toBeGreaterThan(1);
    expect(plan[plan.length - 1]?.end_ms).toBe(65 * MINUTE);
  });

  it('ignores malformed silence spans', () => {
    const plan = planSmartVideoChunks({
      durationMs: 65 * MINUTE,
      silenceMs: [
        [Number.NaN, 1000],
        [5 * MINUTE, Number.POSITIVE_INFINITY],
        [10 * MINUTE, 10 * MINUTE + 900],
      ],
    });
    expect(plan[plan.length - 1]?.end_ms).toBe(65 * MINUTE);
  });

  it('terminates for a very long timeline', () => {
    const plan = planSmartVideoChunks({ durationMs: 6 * 60 * MINUTE }); // 6 hours
    expect(plan.length).toBeGreaterThan(30);
    expect(plan[plan.length - 1]?.end_ms).toBe(6 * 60 * MINUTE);
  });
});

describe('display helpers', () => {
  it('formats clocks with and without an hour component', () => {
    expect(formatChunkClock(0)).toBe('00:00');
    expect(formatChunkClock(65_000)).toBe('01:05');
    expect(formatChunkClock(3_723_000)).toBe('1:02:03');
    expect(formatChunkClock(-5)).toBe('00:00');
  });

  it('describes progress with structured parts and an English label', () => {
    const d = describeChunkProgress(2, 12, 10 * MINUTE, 15 * MINUTE);
    expect(d.chunkNumber).toBe(3);
    expect(d.totalChunks).toBe(12);
    expect(d.startClock).toBe('10:00');
    expect(d.endClock).toBe('15:00');
    expect(d.label).toBe('Processing chunk 3 of 12 (10:00 - 15:00)');
    // No Burmese text is emitted by the extracted module.
    expect(/[\u1000-\u109F]/.test(d.label)).toBe(false);
  });

  it('clamps totalChunks to at least 1', () => {
    expect(describeChunkProgress(0, 0, 0, 1000).totalChunks).toBe(1);
  });
});
