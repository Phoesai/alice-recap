import type { MvBeatLicenseType, MvLyricSegment } from "./mv-types";

const TRAILING_MYANMAR_MARKS =
  /^[\u102B-\u1030\u1032\u1036-\u103A\u103C-\u103E\u1087-\u108D]+$/;

/**
 * Splits Burmese & English lyric text into grapheme clusters via Intl.Segmenter("my")
 * while folding Myanmar trailing vowel/asat/tone marks onto the preceding syllable so
 * stacked consonants and dependent vowels never split into orphan boxes.
 */
export function segmentBurmeseGraphemes(text: string): string[] {
  if (!text) return [];
  const raw =
    typeof Intl !== "undefined" && "Segmenter" in Intl
      ? Array.from(
          new Intl.Segmenter("my", { granularity: "grapheme" }).segment(text),
          (seg) => seg.segment,
        )
      : (text.match(/.\p{M}*/gu) ?? Array.from(text));

  const merged: string[] = [];
  for (const g of raw) {
    if (merged.length > 0 && TRAILING_MYANMAR_MARKS.test(g)) {
      merged[merged.length - 1] += g;
    } else {
      merged.push(g);
    }
  }
  return merged;
}

/**
 * Wraps Burmese + English text by word and grapheme cluster without breaking Myanmar syllables.
 */
export function wrapGraphemeSafeLines(
  text: string,
  measureWidth: (s: string) => number,
  maxWidth: number,
): string[] {
  const safeMax = Math.max(40, maxWidth);
  const paragraphs = text.replace(/\r/g, "").split("\n");
  const lines: string[] = [];

  for (const para of paragraphs) {
    const trimmed = para.trim();
    if (!trimmed) continue;

    const words = trimmed.split(/\s+/);
    let current = "";

    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (measureWidth(candidate) <= safeMax) {
        current = candidate;
        continue;
      }

      if (current) {
        lines.push(current);
        current = "";
      }

      if (measureWidth(word) <= safeMax) {
        current = word;
      } else {
        const graphemes = segmentBurmeseGraphemes(word);
        let chunk = "";
        for (const g of graphemes) {
          const next = chunk + g;
          if (chunk && measureWidth(next) > safeMax) {
            lines.push(chunk);
            chunk = g;
          } else {
            chunk = next;
          }
        }
        current = chunk;
      }
    }

    if (current) {
      lines.push(current);
    }
  }

  return lines.length > 0 ? lines : [text.trim()];
}

/**
 * Formats seconds as SubRip (.srt) timestamp `HH:MM:SS,mmm`.
 */
export function formatSrtTimestamp(seconds: number): string {
  const clampedMs = Math.max(0, Math.round((Number.isFinite(seconds) ? seconds : 0) * 1000));
  const totalSec = Math.floor(clampedMs / 1000);
  const ms = clampedMs % 1000;
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  return `${String(hrs).padStart(2, "0")}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")},${String(ms).padStart(3, "0")}`;
}

export function lyricsToSrt(lyrics: readonly MvLyricSegment[]): string {
  const valid = [...lyrics]
    .filter((s) => s.text.trim().length > 0)
    .sort((a, b) => a.startSec - b.startSec);

  return valid
    .map((seg, idx) => {
      const start = formatSrtTimestamp(seg.startSec);
      const end = formatSrtTimestamp(Math.max(seg.startSec + 0.2, seg.endSec));
      return `${idx + 1}\n${start} --> ${end}\n${seg.text.trim()}`;
    })
    .join("\n\n");
}

export function nudgeLyricTimestamp(
  lyrics: readonly MvLyricSegment[],
  id: string,
  deltaSec: number,
  target: "both" | "start" | "end" = "both",
): MvLyricSegment[] {
  return lyrics.map((seg) => {
    if (seg.id !== id) return seg;
    let startSec = seg.startSec;
    let endSec = seg.endSec;
    if (target === "both") {
      const dur = Math.max(0.2, seg.endSec - seg.startSec);
      startSec = Math.max(0, Number((seg.startSec + deltaSec).toFixed(2)));
      endSec = Number((startSec + dur).toFixed(2));
    } else if (target === "start") {
      startSec = Math.max(0, Math.min(seg.endSec - 0.2, Number((seg.startSec + deltaSec).toFixed(2))));
    } else {
      endSec = Math.max(seg.startSec + 0.2, Number((seg.endSec + deltaSec).toFixed(2)));
    }
    return { ...seg, startSec, endSec };
  });
}

/**
 * Scales lyric timestamps by `1 / playbackRate` when Analog Tape Varispeed (0.98x-1.02x)
 * is applied so burned-in karaoke and .SRT stay locked in sync.
 */
export function scaleLyricsForVarispeed(
  lyrics: readonly MvLyricSegment[],
  playbackRate: number,
): MvLyricSegment[] {
  const safeRate =
    Number.isFinite(playbackRate) && playbackRate > 0 ? playbackRate : 1.0;
  if (Math.abs(safeRate - 1.0) < 1e-6) {
    return lyrics.map((seg) => ({ ...seg }));
  }
  const factor = 1 / safeRate;
  return lyrics.map((seg) => ({
    ...seg,
    startSec: Number((seg.startSec * factor).toFixed(3)),
    endSec: Number((seg.endSec * factor).toFixed(3)),
  }));
}

export function formatBeatLicenseCredit(
  producer: string,
  licenseType: MvBeatLicenseType,
): string {
  const cleanProducer = producer.trim();
  const licenseLabel =
    licenseType === "original"
      ? "Original Exclusive Beat"
      : licenseType === "leased"
        ? "Licensed / Leased Beat"
        : "Free For Profit (With Credit)";

  if (!cleanProducer && licenseType === "original") {
    return "Beat License: Original Production";
  }
  if (!cleanProducer) {
    return `Beat License: ${licenseLabel}`;
  }
  return `Beat Produced by ${cleanProducer} · License: ${licenseLabel}`;
}

export function injectBeatCreditIntoDescription(
  description: string,
  producer: string,
  licenseType: MvBeatLicenseType,
): string {
  const cleanDesc = description.trim();
  const creditLine = formatBeatLicenseCredit(producer, licenseType);
  if (!producer.trim() && licenseType === "free-for-profit-credit") {
    return cleanDesc;
  }
  if (cleanDesc.includes(creditLine)) return cleanDesc;
  return cleanDesc ? `${cleanDesc}\n\n${creditLine}` : creditLine;
}
