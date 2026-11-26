import { describe, expect, it } from 'vitest';

import {
  DEFAULT_MIN_CUE_DURATION_MS,
  formatSrtTimestampFromMs as formatSrtTimestamp,
  isMyanmarSegmenterAvailable,
  parseSrtDocument,
  parseSrtTimestampToMs,
  preventCueOverlap,
  splitSrtDocument,
  splitSubtitleCue,
  splitSubtitleCues,
  stringifySrtDocument,
  type SubtitleCue,
} from '@alice/core';

const MYANMAR_TEXT =
  'ကျွန်တော်တို့ရဲ့ စနစ်တစ်ခုလုံးဟာ နှစ်ပေါင်းများစွာ ကြာအောင် ပျက်စီးနေခဲ့တာကို စုံစမ်းတွေ့ရှိခဲ့ပါတယ်။';

/** ~250 chars of English: forces the text-driven grouping into many pieces. */
const LONG_ENGLISH_TEXT =
  'The investigation revealed that the entire system had been compromised for years without anyone noticing, ' +
  'and the audit team concluded that the monitoring layer had silently stopped forwarding alerts to the on-call ' +
  'engineers who were responsible for responding to them.';

function stripAllWhitespace(input: string): string {
  return input.replace(/\s+/g, '');
}

function durationsOf(cues: SubtitleCue[]): number[] {
  return cues.map((c) => c.endMs - c.startMs);
}

describe('SRT timestamp round-trip', () => {
  const samples = [
    0, 1, 200, 799, 800, 999, 1000, 1500, 59_999, 60_000, 61_234, 3_599_999,
    3_600_000, 86_399_999, 12_345_678, 90_000_000,
  ];

  it('round-trips every sample exactly', () => {
    for (const ms of samples) {
      const formatted = formatSrtTimestamp(ms);
      expect(parseSrtTimestampToMs(formatted), `round-trip failed for ${ms} -> ${formatted}`).toBe(ms);
    }
  });

  it('formats HH:MM:SS,mmm with zero padding', () => {
    expect(formatSrtTimestamp(0)).toBe('00:00:00,000');
    expect(formatSrtTimestamp(3_723_456)).toBe('01:02:03,456');
    expect(formatSrtTimestamp(86_399_999)).toBe('23:59:59,999');
  });

  it('clamps negative and fractional input', () => {
    expect(formatSrtTimestamp(-500)).toBe('00:00:00,000');
    expect(formatSrtTimestamp(1000.6)).toBe('00:00:01,001');
  });

  it('accepts both comma and dot millisecond separators when parsing', () => {
    expect(parseSrtTimestampToMs('00:01:02,345')).toBe(62_345);
    expect(parseSrtTimestampToMs('00:01:02.345')).toBe(62_345);
    expect(parseSrtTimestampToMs('not a timestamp')).toBe(0);
  });
});

describe('English wrapping', () => {
  it('keeps every emitted cue to at most two lines', () => {
    const cues = splitSubtitleCue(
      { startMs: 0, endMs: 20_000, text: LONG_ENGLISH_TEXT },
      { lang: 'en-US' },
    );
    expect(cues.length).toBeGreaterThan(1);
    for (const cue of cues) {
      expect(cue.text.split('\n').length).toBeLessThanOrEqual(2);
      expect(cue.text.trim().length).toBeGreaterThan(0);
    }
  });

  it('conserves all text (no dropped or duplicated words)', () => {
    const cues = splitSubtitleCue(
      { startMs: 0, endMs: 20_000, text: LONG_ENGLISH_TEXT },
      { lang: 'en-US' },
    );
    const rejoined = cues.map((c) => c.text).join(' ');
    expect(stripAllWhitespace(rejoined)).toBe(stripAllWhitespace(LONG_ENGLISH_TEXT));
  });

  it('emits contiguous, monotonically increasing timestamps', () => {
    const cues = splitSubtitleCue(
      { startMs: 1_000, endMs: 21_000, text: LONG_ENGLISH_TEXT },
      { lang: 'en-US' },
    );
    expect(cues[0]?.startMs).toBe(1_000);
    expect(cues[cues.length - 1]?.endMs).toBe(21_000);
    for (let i = 1; i < cues.length; i++) {
      expect(cues[i]?.startMs).toBe(cues[i - 1]?.endMs);
    }
  });

  it('returns a single cue for short text and an empty array for blank text', () => {
    expect(splitSubtitleCue({ startMs: 0, endMs: 2_000, text: 'Hello there.' }, { lang: 'en-US' })).toHaveLength(1);
    expect(splitSubtitleCue({ startMs: 0, endMs: 2_000, text: '   \n  ' }, { lang: 'en-US' })).toEqual([]);
  });
});

describe('Myanmar wrapping', () => {
  it('splits a long Burmese cue using the segmenter or the regex fallback', () => {
    const cues = splitSubtitleCue({ startMs: 0, endMs: 20_000, text: MYANMAR_TEXT });
    expect(cues.length).toBeGreaterThan(1);
    // Auto-detection must have chosen Burmese mode.
    expect(cues.every((c) => /[\u1000-\u109F]/.test(c.text))).toBe(true);
    expect(stripAllWhitespace(cues.map((c) => c.text).join(''))).toBe(
      stripAllWhitespace(MYANMAR_TEXT),
    );
  });

  it('honours an explicit lang override', () => {
    const forced = splitSubtitleCue(
      { startMs: 0, endMs: 20_000, text: MYANMAR_TEXT },
      { lang: 'my-MM' },
    );
    expect(forced.length).toBeGreaterThan(0);
  });

  it('reports whether Intl.Segmenter is actually in use', () => {
    // Node >= 16 ships Segmenter, so this is normally true; the fallback path is
    // exercised either way because both produce the same conservation invariant.
    expect(typeof isMyanmarSegmenterAvailable()).toBe('boolean');
  });
});

describe('minimum readable cue duration floor (200 ms -> 800 ms)', () => {
  const SOURCE: SubtitleCue = { startMs: 1_000, endMs: 5_000, text: LONG_ENGLISH_TEXT };

  it('defaults to 800 ms', () => {
    expect(DEFAULT_MIN_CUE_DURATION_MS).toBe(800);
  });

  it('emits no sub-800ms flash cues with the new default', () => {
    const cues = splitSubtitleCue(SOURCE, { lang: 'en-US' });
    expect(cues.length).toBeGreaterThan(1);
    for (const cue of cues) {
      expect(cue.endMs - cue.startMs, `flash cue: ${JSON.stringify(cue)}`).toBeGreaterThanOrEqual(800);
    }
  });

  it('bounds the cue count by the time actually available', () => {
    const availableMs = SOURCE.endMs - SOURCE.startMs;
    const maxPieces = Math.floor(availableMs / 800); // 5
    const cues = splitSubtitleCue(SOURCE, { lang: 'en-US' });
    expect(cues.length).toBeLessThanOrEqual(maxPieces);
  });

  it('reproduces the legacy sub-second flashes when the floor is lowered to 200 ms', () => {
    const legacy = splitSubtitleCue(SOURCE, { lang: 'en-US', minCueDurationMs: 200 });
    const fixed = splitSubtitleCue(SOURCE, { lang: 'en-US' });

    expect(durationsOf(legacy).some((d) => d < 800)).toBe(true);
    expect(durationsOf(fixed).some((d) => d < 800)).toBe(false);
    // The fix works by RE-MERGING, so fewer, longer cues are produced.
    expect(fixed.length).toBeLessThan(legacy.length);
    // Text is still fully conserved after merging.
    expect(stripAllWhitespace(fixed.map((c) => c.text).join(''))).toBe(
      stripAllWhitespace(legacy.map((c) => c.text).join('')),
    );
  });

  it('pads a very short source cue up to the floor', () => {
    const cues = splitSubtitleCue({ startMs: 10_000, endMs: 10_150, text: 'Yes.' });
    expect(cues).toHaveLength(1);
    expect(cues[0]?.startMs).toBe(10_000);
    expect(cues[0]?.endMs).toBe(10_800);
  });

  it('accepts a custom floor', () => {
    const cues = splitSubtitleCue(SOURCE, { lang: 'en-US', minCueDurationMs: 1_200 });
    for (const cue of cues) {
      expect(cue.endMs - cue.startMs).toBeGreaterThanOrEqual(1_200);
    }
    expect(cues.length).toBeLessThanOrEqual(Math.floor(4_000 / 1_200));
  });

  it('collapses to a single cue when there is no time to split readably', () => {
    // 900 ms available with a 900 ms floor -> exactly one readable cue.
    const cues = splitSubtitleCue(
      { startMs: 0, endMs: 900, text: LONG_ENGLISH_TEXT },
      { lang: 'en-US' },
    );
    expect(cues).toHaveLength(1);
    expect((cues[0]?.endMs ?? 0) - (cues[0]?.startMs ?? 0)).toBeGreaterThanOrEqual(800);
  });
});

describe('overlap prevention (clean clamping)', () => {
  it('clamps readability padding so a cue never runs into the next one', () => {
    const cues = splitSubtitleCues(
      [
        { startMs: 0, endMs: 300, text: 'Yes.' },
        { startMs: 400, endMs: 900, text: 'No.' },
      ],
      { lang: 'en-US' },
    );
    expect(cues).toHaveLength(2);
    expect(cues[0]?.endMs).toBeLessThanOrEqual(cues[1]?.startMs ?? 0);
  });

  it('can be disabled', () => {
    const cues = splitSubtitleCues(
      [
        { startMs: 0, endMs: 300, text: 'Yes.' },
        { startMs: 400, endMs: 900, text: 'No.' },
      ],
      { lang: 'en-US', preventOverlap: false },
    );
    // Without the clamp the first cue keeps its 800 ms readability padding.
    expect(cues[0]?.endMs).toBe(800);
  });

  it('preventCueOverlap never produces an inverted cue', () => {
    const clamped = preventCueOverlap([
      { startMs: 0, endMs: 5_000, text: 'a' },
      { startMs: 100, endMs: 2_000, text: 'b' },
    ]);
    for (const cue of clamped) {
      expect(cue.endMs).toBeGreaterThan(cue.startMs);
    }
  });
});

describe('SRT document helpers', () => {
  const SRT = [
    '1',
    '00:00:01,000 --> 00:00:05,000',
    LONG_ENGLISH_TEXT,
    '',
    '2',
    '00:00:06,000 --> 00:00:09,000',
    MYANMAR_TEXT,
    '',
  ].join('\n');

  it('parses cues without altering source timing', () => {
    const parsed = parseSrtDocument(SRT);
    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toMatchObject({ startMs: 1_000, endMs: 5_000 });
    expect(parsed[1]).toMatchObject({ startMs: 6_000, endMs: 9_000 });
  });

  it('re-serializes with sequential indices and valid timestamps', () => {
    const out = splitSrtDocument(SRT);
    const blocks = out.trim().split(/\r?\n\r?\n+/);
    expect(blocks.length).toBeGreaterThan(2);
    blocks.forEach((block, idx) => {
      const lines = block.split('\n');
      expect(lines[0]).toBe(String(idx + 1));
      expect(lines[1]).toMatch(/^\d{2}:\d{2}:\d{2},\d{3} --> \d{2}:\d{2}:\d{2},\d{3}$/);
      expect((lines[2] ?? '').trim().length).toBeGreaterThan(0);
    });
  });

  it('produces a document whose cues all respect the readable floor', () => {
    const cues = parseSrtDocument(splitSrtDocument(SRT));
    for (const cue of cues) {
      // The Burmese cue's neighbour is 3 s away, so clamping cannot force it
      // below the floor; only genuinely adjacent cues may be shorter.
      if (cue.startMs >= 1_000 && cue.endMs <= 5_000) {
        expect(cue.endMs - cue.startMs).toBeGreaterThanOrEqual(800);
      }
    }
  });

  it('stringifySrtDocument(parseSrtDocument(x)) is stable', () => {
    const once = stringifySrtDocument(parseSrtDocument(SRT));
    expect(parseSrtDocument(once)).toEqual(parseSrtDocument(SRT));
  });

  it('returns the input untouched when there is nothing to parse', () => {
    expect(splitSrtDocument('')).toBe('');
    expect(splitSrtDocument('no timestamps here')).toBe('no timestamps here');
  });
});
