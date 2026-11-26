/**
 * subtitle-split.ts — dependency-free WYSIWYG subtitle cue splitter.
 *
 * Extracted from `shared/subtitleSplit.ts` (Kinetix Localization Studio / test_recap).
 *
 * Compatibility: TypeScript ^5.7, Node.js >= 20, browser-safe.
 *   - Zero runtime imports (no Zod, no node:*, no framework types).
 *   - Uses only ES2021 language features + `Intl.Segmenter` behind a runtime
 *     feature-detect with a regex fallback, so it also runs where Segmenter is
 *     unavailable (older browsers / stripped ICU builds).
 *
 * CHANGES vs. the source module
 * -----------------------------
 * 1. Minimum readable cue duration raised from a hardcoded `200 ms` to a
 *    configurable `minCueDurationMs` (default `800 ms`). The source version
 *    emitted as many sub-cues as the text wanted and only guaranteed
 *    `Math.min(180, totalDur / n)` ms each, which produced sub-second
 *    "flash" cues that are physically unreadable. This version bounds the
 *    number of emitted cues by the time actually available
 *    (`maxPieces = floor(availableMs / minCueDurationMs)`) and RE-MERGES the
 *    shortest adjacent token groups until the bound is satisfied, so every
 *    emitted cue gets at least `minCueDurationMs` of screen time whenever the
 *    source span allows it.
 * 2. New optional `preventOverlap` pass in `splitSubtitleCues` /
 *    `splitSrtDocument`: because rule (1) can lengthen a short source cue, the
 *    flattened result is clamped so a cue never runs into the next cue's start
 *    time. This is the "clamp cleanly" half of the fix — where the source
 *    timing genuinely does not allow a readable duration, the cue is shortened
 *    instead of overlapping its neighbour.
 * 3. `rewriteSplitSrtFile` / filesystem helpers are NOT in this file. They live
 *    in the optional sibling `core/subtitle-split.node.ts` so this module stays
 *    pure and isomorphic.
 *
 * Trade-off to be aware of: when a dense source cue must be shown for a short
 * time, this splitter now favours READABLE DURATION over the 20/40-char line
 * target, so merged cues may hold more characters per line than `maxLineChars`.
 */

export interface SubtitleCue {
  startMs: number;
  endMs: number;
  text: string;
}

export type SubtitleLang = 'my-MM' | 'en-US' | 'auto';

export interface SplitSubtitleOptions {
  /**
   * `'auto'` (default) detects Myanmar by character range. Pass `'my-MM'` /
   * `'en-US'` to force tokenization mode.
   */
  lang?: SubtitleLang;
  /** Max characters per emitted cue (default 40). */
  maxCueChars?: number;
  /** Target characters per rendered line (default 20). */
  maxLineChars?: number;
  /** Max words/tokens per cue. Defaults to 14 (Burmese) / 7 (English). */
  maxWordsPerCue?: number;
  /**
   * Minimum on-screen duration for an emitted cue, in milliseconds.
   * Default `800`. The source module used a hardcoded `200`.
   *
   * The splitter will merge adjacent pieces rather than emit a cue shorter than
   * this. It can still be violated when the SOURCE cue's own time span (after
   * `preventOverlap` clamping against the next cue) is shorter than this value —
   * inventing time there would overlap the following subtitle.
   */
  minCueDurationMs?: number;
  /**
   * When true (default), clamp each emitted cue's `endMs` to the next cue's
   * `startMs` so readability padding never overlaps the following subtitle.
   */
  preventOverlap?: boolean;
}

interface TextToken {
  text: string;
  joinWithSpaceBefore: boolean;
  isSentenceEnd: boolean;
  isPunctBreak: boolean;
  isClauseStart: boolean;
}

/** Default minimum readable cue duration. Replaces the source module's 200 ms. */
export const DEFAULT_MIN_CUE_DURATION_MS = 800;

const MYANMAR_CHAR_REGEX = /[\u1000-\u109F]/;
const SENTENCE_END_REGEX = /[။.!?…]["'”’)\]]*$/;
const CLAUSE_PUNCT_REGEX = /[၊,;:—–\-]["'”’)\]]*$/;
const TRAILING_PUNCT_ONLY_REGEX = /^[။၊.,!?;:…—–\-'"'”’)\]]+$/;
const EN_CLAUSE_START_REGEX =
  /^(because|and|so|but|or|then|when|while|if|although|though|since|that|which|who|where|until|unless)\b/i;
const MY_CLAUSE_START_REGEX =
  /^(ဒါပေမဲ့|ဒါကြောင့်|ဘာလို့လဲဆိုတော့|ဘာဖြစ်လို့လဲဆိုတော့|ပြီးတော့|အဲဒီနောက်|သို့သော်|ဒါ့အပြင်)/;

const MYANMAR_SYLLABLE_FALLBACK_REGEX =
  /[\u1000-\u102A\u103F\u1040-\u104F](?:[\u102B-\u103E\u1050-\u109F]|[\u1039][\u1000-\u1021])*|[A-Za-z0-9]+(?:'[A-Za-z]+)?|[^\s]/g;

/**
 * WYSIWYG line-length targets: every rendered line aims for ~20 characters
 * (Burmese syllable clusters and Latin words alike), with 40-char cue ceilings
 * so a cue never exceeds 2 lines. A minimum-fragment floor prevents tiny
 * 2-4 char orphan lines.
 */
const TARGET_LINE_CHARS = 20;
const TARGET_CUE_CHARS = 40;
const MIN_FRAGMENT_CHARS = 8;

type IntlSegmenterLike = {
  segment(input: string): Iterable<{ segment: string }>;
};

type IntlSegmenterCtor = new (
  locale?: string,
  options?: { granularity?: 'grapheme' | 'word' | 'sentence' },
) => IntlSegmenterLike;

let cachedMyanmarWordSegmenter: IntlSegmenterLike | null | undefined;

/**
 * Feature-detected `new Intl.Segmenter('my', { granularity: 'word' })`.
 * Returns null when the runtime lacks Segmenter (callers fall back to regex).
 */
function getMyanmarWordSegmenter(): IntlSegmenterLike | null {
  if (cachedMyanmarWordSegmenter !== undefined) {
    return cachedMyanmarWordSegmenter;
  }
  try {
    const Seg = (Intl as unknown as { Segmenter?: IntlSegmenterCtor }).Segmenter;
    cachedMyanmarWordSegmenter = Seg ? new Seg('my', { granularity: 'word' }) : null;
  } catch {
    cachedMyanmarWordSegmenter = null;
  }
  return cachedMyanmarWordSegmenter;
}

/** Test/SSR hook: force the fallback tokenizer path (or restore auto-detect). */
export function __setMyanmarSegmenterForTesting(
  segmenter: IntlSegmenterLike | null | undefined,
): void {
  cachedMyanmarWordSegmenter = segmenter;
}

/** True when a real `Intl.Segmenter` is in use for Myanmar runs. */
export function isMyanmarSegmenterAvailable(): boolean {
  return getMyanmarWordSegmenter() !== null;
}

function segmentMyanmarRun(run: string): string[] {
  const seg = getMyanmarWordSegmenter();
  if (seg) {
    const parts: string[] = [];
    for (const item of seg.segment(run)) {
      if (item.segment) parts.push(item.segment);
    }
    if (parts.length > 0) return parts;
  }
  return run.match(MYANMAR_SYLLABLE_FALLBACK_REGEX) ?? [run];
}

function tokenizeSubtitleText(rawText: string, isBurmese: boolean): TextToken[] {
  const normalized = rawText.replace(/\s*\n+\s*/g, ' ').replace(/\s+/g, ' ').trim();
  if (!normalized) return [];

  const tokens: TextToken[] = [];

  if (!isBurmese) {
    const words = normalized.split(' ').filter(Boolean);
    for (let i = 0; i < words.length; i++) {
      const w = words[i];
      if (w === undefined) continue;
      tokens.push({
        text: w,
        joinWithSpaceBefore: i > 0,
        isSentenceEnd: SENTENCE_END_REGEX.test(w),
        isPunctBreak: CLAUSE_PUNCT_REGEX.test(w),
        isClauseStart: EN_CLAUSE_START_REGEX.test(w),
      });
    }
    return tokens;
  }

  const spaceGroups = normalized.split(' ').filter(Boolean);
  for (let gIdx = 0; gIdx < spaceGroups.length; gIdx++) {
    const group = spaceGroups[gIdx];
    if (group === undefined) continue;
    const pieces = segmentMyanmarRun(group);
    for (let pIdx = 0; pIdx < pieces.length; pIdx++) {
      const piece = pieces[pIdx];
      if (!piece) continue;

      if (TRAILING_PUNCT_ONLY_REGEX.test(piece) && tokens.length > 0) {
        const prev = tokens[tokens.length - 1];
        if (prev) {
          prev.text += piece;
          prev.isSentenceEnd = SENTENCE_END_REGEX.test(prev.text);
          prev.isPunctBreak = CLAUSE_PUNCT_REGEX.test(prev.text);
        }
        continue;
      }

      tokens.push({
        text: piece,
        joinWithSpaceBefore: gIdx > 0 && pIdx === 0 && tokens.length > 0,
        isSentenceEnd: SENTENCE_END_REGEX.test(piece),
        isPunctBreak: CLAUSE_PUNCT_REGEX.test(piece),
        isClauseStart: MY_CLAUSE_START_REGEX.test(piece) || EN_CLAUSE_START_REGEX.test(piece),
      });
    }
  }

  return tokens;
}

function joinTokens(tokens: TextToken[]): string {
  let out = '';
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (!tok) continue;
    if (i > 0 && tok.joinWithSpaceBefore) {
      out += ' ';
    }
    out += tok.text;
  }
  return out.trim();
}

function measureTokensSlice(tokens: TextToken[], start: number, end: number): number {
  let len = 0;
  for (let i = start; i <= end; i++) {
    const tok = tokens[i];
    if (!tok) continue;
    if (i > start && tok.joinWithSpaceBefore) len += 1;
    len += tok.text.length;
  }
  return len;
}

function measureTokenGroup(group: TextToken[]): number {
  if (group.length === 0) return 0;
  return measureTokensSlice(group, 0, group.length - 1);
}

function formatTwoShortLines(tokens: TextToken[], maxLineChars: number): string {
  const full = joinTokens(tokens);
  if (full.length <= maxLineChars || tokens.length <= 1) {
    return full;
  }

  let bestIdx = -1;
  let bestScore = -Infinity;

  for (let i = 0; i < tokens.length - 1; i++) {
    const leftLen = measureTokensSlice(tokens, 0, i);
    const rightLen = measureTokensSlice(tokens, i + 1, tokens.length - 1);
    const overflowPenalty =
      Math.max(0, leftLen - maxLineChars) * 6 + Math.max(0, rightLen - maxLineChars) * 6;
    const balancePenalty = Math.abs(leftLen - rightLen) * 1.4;
    let boundaryBonus = 0;
    if (tokens[i]?.isSentenceEnd) boundaryBonus += 40;
    else if (tokens[i]?.isPunctBreak) boundaryBonus += 28;
    if (tokens[i + 1]?.isClauseStart) boundaryBonus += 18;
    if (tokens[i + 1]?.joinWithSpaceBefore) boundaryBonus += 24;
    // Discourage overly short fragments (tiny orphan lines) on either side.
    const tinyPenalty = leftLen < MIN_FRAGMENT_CHARS || rightLen < MIN_FRAGMENT_CHARS ? 25 : 0;

    const score = boundaryBonus - overflowPenalty - balancePenalty - tinyPenalty;
    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }

  if (bestIdx < 0) return full;
  const line1 = joinTokens(tokens.slice(0, bestIdx + 1));
  const line2 = joinTokens(tokens.slice(bestIdx + 1));
  if (!line2) return line1;
  return `${line1}\n${line2}`;
}

/**
 * Re-merge adjacent token groups until at most `maxPieces` remain, always
 * collapsing the shortest adjacent pair first so natural sentence/clause
 * boundaries survive as long as possible.
 *
 * This is what enforces the minimum readable cue duration: instead of emitting
 * N flash cues, the text is redistributed over fewer, longer cues.
 */
function mergeTokenGroupsInto(groups: TextToken[][], maxPieces: number): TextToken[][] {
  const out: TextToken[][] = groups.map((g) => g.slice());
  while (out.length > maxPieces && out.length > 1) {
    let bestIdx = 0;
    let bestLen = Infinity;
    for (let i = 0; i < out.length - 1; i++) {
      const a = out[i];
      const b = out[i + 1];
      if (!a || !b) continue;
      const combined = measureTokenGroup(a) + measureTokenGroup(b);
      if (combined < bestLen) {
        bestLen = combined;
        bestIdx = i;
      }
    }
    const left = out[bestIdx];
    const right = out[bestIdx + 1];
    if (!left || !right) break;
    // Concatenation preserves each token's original `joinWithSpaceBefore`, so
    // English keeps its inter-word spaces and Burmese runs stay unspaced.
    out.splice(bestIdx, 2, left.concat(right));
  }
  return out;
}

function normalizeCueTextForSplit(rawText: string): string {
  return rawText
    .replace(/([\u1000-\u109F])[ \t]*\r?\n+[ \t]*([\u1000-\u109F])/g, '$1$2')
    .replace(/\s*\r?\n+\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function resolveMinCueDurationMs(options?: SplitSubtitleOptions): number {
  const requested = options?.minCueDurationMs;
  if (typeof requested !== 'number' || !Number.isFinite(requested)) {
    return DEFAULT_MIN_CUE_DURATION_MS;
  }
  return Math.max(1, Math.round(requested));
}

/**
 * Splits a single subtitle cue into short 1-2 line sub-cues targeting
 * ~20 chars/line (single language only: Myanmar OR English) with proportional
 * timestamps, guaranteeing at least `minCueDurationMs` per emitted cue wherever
 * the source time span allows it.
 */
export function splitSubtitleCue(
  cue: SubtitleCue,
  options?: SplitSubtitleOptions,
): SubtitleCue[] {
  const cleaned = normalizeCueTextForSplit(cue.text);
  if (!cleaned) return [];

  const minCueDurationMs = resolveMinCueDurationMs(options);

  const startMs = Math.max(0, Math.round(cue.startMs));
  // FIX: readability floor raised from the source module's hardcoded 200 ms.
  const endMs = Math.max(startMs + minCueDurationMs, Math.round(cue.endMs));

  const isBurmese =
    options?.lang === 'my-MM' ||
    (options?.lang !== 'en-US' && MYANMAR_CHAR_REGEX.test(cleaned));

  const maxCueChars = options?.maxCueChars ?? TARGET_CUE_CHARS;
  const maxLineChars = options?.maxLineChars ?? TARGET_LINE_CHARS;
  const maxWordsPerCue = options?.maxWordsPerCue ?? (isBurmese ? 14 : 7);

  const tokens = tokenizeSubtitleText(cleaned, isBurmese);
  if (tokens.length === 0) return [];

  const fitsSingleCue =
    cleaned.length <= maxCueChars && (isBurmese || tokens.length <= maxWordsPerCue);

  if (fitsSingleCue) {
    return [
      {
        startMs,
        endMs,
        text: formatTwoShortLines(tokens, maxLineChars),
      },
    ];
  }

  const availableMs = Math.max(minCueDurationMs, endMs - startMs);
  // How many cues can be shown readably inside the available time span.
  const maxPieces = Math.max(1, Math.floor(availableMs / minCueDurationMs));

  if (maxPieces <= 1) {
    // Not enough time for more than one readable cue: keep it as one cue.
    return [
      {
        startMs,
        endMs,
        text: formatTwoShortLines(tokens, maxLineChars),
      },
    ];
  }

  const subTokenGroups: TextToken[][] = [];
  let cursor = 0;

  while (cursor < tokens.length) {
    let maxEnd = cursor;
    let curLen = 0;

    for (let i = cursor; i < tokens.length; i++) {
      const tok = tokens[i];
      if (!tok) break;
      const addLen = (i > cursor && tok.joinWithSpaceBefore ? 1 : 0) + tok.text.length;
      const wordCount = i - cursor + 1;
      if (i > cursor && (curLen + addLen > maxCueChars || (!isBurmese && wordCount > maxWordsPerCue))) {
        break;
      }
      curLen += addLen;
      maxEnd = i;
    }

    if (maxEnd >= tokens.length - 1) {
      subTokenGroups.push(tokens.slice(cursor));
      break;
    }

    const remainingTotalLen = measureTokensSlice(tokens, cursor, tokens.length - 1);
    const approxChunks = Math.max(2, Math.ceil(remainingTotalLen / Math.max(12, maxCueChars * 0.78)));
    const targetLen = Math.min(maxCueChars, remainingTotalLen / approxChunks);

    let bestSplit = maxEnd;
    let bestScore = -Infinity;

    for (let k = cursor; k <= maxEnd; k++) {
      const prefixLen = measureTokensSlice(tokens, cursor, k);
      const suffixLen = measureTokensSlice(tokens, k + 1, tokens.length - 1);
      const suffixCount = tokens.length - 1 - k;

      let score = -Math.abs(prefixLen - targetLen) * 1.4;

      if (tokens[k]?.isSentenceEnd) score += 140;
      else if (tokens[k]?.isPunctBreak) score += 100;

      if (tokens[k + 1]?.isClauseStart) score += 75;
      if (isBurmese && tokens[k + 1]?.joinWithSpaceBefore) score += 48;

      if (
        prefixLen < Math.max(MIN_FRAGMENT_CHARS, Math.floor(maxCueChars * 0.28)) &&
        !tokens[k]?.isSentenceEnd &&
        !tokens[k]?.isPunctBreak
      ) {
        score -= 45;
      }

      if (suffixLen > 0 && (suffixLen < MIN_FRAGMENT_CHARS || (!isBurmese && suffixCount === 1))) {
        score -= 70;
      }

      if (score > bestScore) {
        bestScore = score;
        bestSplit = k;
      }
    }

    subTokenGroups.push(tokens.slice(cursor, bestSplit + 1));
    cursor = bestSplit + 1;
  }

  // FIX: bound the emitted cue count by readable duration, merging the shortest
  // adjacent pieces back together instead of emitting sub-second flashes.
  const boundedGroups = mergeTokenGroupsInto(subTokenGroups, maxPieces);

  const subTexts = boundedGroups
    .map((group) => formatTwoShortLines(group, maxLineChars))
    .filter((t) => t.trim().length > 0);

  if (subTexts.length <= 1) {
    return [
      {
        startMs,
        endMs,
        text: subTexts[0] ?? cleaned,
      },
    ];
  }

  const totalDur = availableMs;
  const weights = subTexts.map((t) => Math.max(1, t.replace(/\s+/g, '').length));
  const totalWeight = weights.reduce((acc, w) => acc + w, 0);
  // Each emitted cue gets at least the readable floor (guaranteed feasible
  // because subTexts.length <= maxPieces <= floor(totalDur / minCueDurationMs)).
  const minCueMs = Math.min(minCueDurationMs, Math.floor(totalDur / subTexts.length));

  const out: SubtitleCue[] = [];
  let prevEnd = startMs;
  let cumWeight = 0;

  for (let i = 0; i < subTexts.length; i++) {
    cumWeight += weights[i] ?? 1;
    const subStart = prevEnd;
    let subEnd: number;
    if (i === subTexts.length - 1) {
      subEnd = Math.max(subStart + minCueMs, startMs + totalDur);
    } else {
      const remainingMin = (subTexts.length - 1 - i) * minCueMs;
      const proportionalEnd = Math.round(startMs + (totalDur * cumWeight) / Math.max(1, totalWeight));
      subEnd = Math.max(
        subStart + minCueMs,
        Math.min(startMs + totalDur - remainingMin, proportionalEnd),
      );
    }
    out.push({
      startMs: subStart,
      endMs: subEnd,
      text: subTexts[i] ?? '',
    });
    prevEnd = subEnd;
  }

  return out;
}

/**
 * Clamp a flattened cue list so no cue runs into the next cue's start time.
 * Needed because `splitSubtitleCue` pads short cues up to `minCueDurationMs`.
 */
export function preventCueOverlap(cues: SubtitleCue[]): SubtitleCue[] {
  const out: SubtitleCue[] = [];
  for (let i = 0; i < cues.length; i++) {
    const cue = cues[i];
    if (!cue) continue;
    const next = cues[i + 1];
    if (!next) {
      out.push({ ...cue, endMs: Math.max(cue.startMs + 1, cue.endMs) });
      continue;
    }
    const clampedEnd = Math.max(cue.startMs + 1, Math.min(cue.endMs, next.startMs));
    out.push({ ...cue, endMs: clampedEnd });
  }
  return out;
}

export function splitSubtitleCues(
  cues: SubtitleCue[],
  options?: SplitSubtitleOptions,
): SubtitleCue[] {
  const result: SubtitleCue[] = [];
  for (const cue of cues) {
    result.push(...splitSubtitleCue(cue, options));
  }
  // Sort defensively: padding can make an emitted cue end after the next
  // source cue began, and the clamp below assumes ascending start times.
  result.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
  return options?.preventOverlap === false ? result : preventCueOverlap(result);
}

export function formatSrtTimestamp(ms: number): string {
  const clamped = Math.max(0, Math.round(ms));
  const h = Math.floor(clamped / 3600_000);
  const m = Math.floor((clamped % 3600_000) / 60_000);
  const s = Math.floor((clamped % 60_000) / 1000);
  const remMs = clamped % 1000;
  return (
    `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:` +
    `${String(s).padStart(2, '0')},${String(remMs).padStart(3, '0')}`
  );
}

export function parseSrtTimestampToMs(ts: string): number {
  const m = /(\d{2}):(\d{2}):(\d{2})[,.](\d{3})/.exec(ts.trim());
  if (!m) return 0;
  return (
    Number(m[1]) * 3600_000 +
    Number(m[2]) * 60_000 +
    Number(m[3]) * 1000 +
    Number(m[4])
  );
}

/** Parse an SRT document into cues without altering source timing. */
export function parseSrtDocument(rawSrt: string): SubtitleCue[] {
  const blocks = rawSrt.split(/\r?\n\r?\n+/).filter((b) => b.trim().length > 0);
  const cues: SubtitleCue[] = [];

  for (const block of blocks) {
    const lines = block.split(/\r?\n/);
    const tsLineIdx = lines.findIndex((l) => l.includes('-->'));
    if (tsLineIdx === -1) continue;
    const tsLine = lines[tsLineIdx];
    if (!tsLine) continue;
    const parts = tsLine.split('-->').map((s) => s.trim());
    const startMs = parseSrtTimestampToMs(parts[0] ?? '');
    // Faithful parse: only guard against zero/inverted spans here. The readable
    // duration floor is applied later, inside splitSubtitleCue.
    const endMs = Math.max(startMs + 1, parseSrtTimestampToMs(parts[1] ?? ''));
    const body = normalizeCueTextForSplit(lines.slice(tsLineIdx + 1).join('\n'));
    if (!body) continue;
    cues.push({ startMs, endMs, text: body });
  }

  return cues;
}

export function stringifySrtDocument(cues: SubtitleCue[]): string {
  return cues
    .map(
      (cue, idx) =>
        `${idx + 1}\n${formatSrtTimestamp(cue.startMs)} --> ${formatSrtTimestamp(cue.endMs)}\n${cue.text}\n`,
    )
    .join('\n');
}

export function splitSrtDocument(
  rawSrt: string,
  options?: SplitSubtitleOptions,
): string {
  const rawCues = parseSrtDocument(rawSrt);
  if (rawCues.length === 0) return rawSrt;
  return stringifySrtDocument(splitSubtitleCues(rawCues, options));
}
