import {
  formatSrtTimestampFromMs,
  parseSrtDocument,
  stringifySrtDocument,
  type SubtitleCue,
} from "@alice/core";

export type QuickTimelineCue = SubtitleCue;
export type CueTimeField = "startMs" | "endMs";

export function parseQuickTimelineSrt(source: string): QuickTimelineCue[] {
  return parseSrtDocument(source).map((cue) => ({ ...cue }));
}

export function shiftQuickTimelineCues(
  cues: readonly QuickTimelineCue[],
  deltaMs: number,
): QuickTimelineCue[] {
  const delta = Number.isFinite(deltaMs) ? Math.round(deltaMs) : 0;
  return cues.map((cue) => {
    const startMs = Math.max(0, cue.startMs + delta);
    const endMs = Math.max(startMs + 1, cue.endMs + delta);
    return { ...cue, startMs, endMs };
  });
}

export function updateQuickTimelineCueTime(
  cues: readonly QuickTimelineCue[],
  index: number,
  field: CueTimeField,
  valueMs: number,
): QuickTimelineCue[] {
  if (!Number.isInteger(index) || index < 0 || index >= cues.length) return cues.map((cue) => ({ ...cue }));
  const next = cues.map((cue) => ({ ...cue }));
  const cue = next[index]!;
  const value = Math.max(0, Number.isFinite(valueMs) ? Math.round(valueMs) : 0);
  if (field === "startMs") {
    cue.startMs = Math.min(value, Math.max(0, cue.endMs - 1));
  } else {
    cue.endMs = Math.max(cue.startMs + 1, value);
  }
  return next;
}

export function serializeQuickTimelineSrt(cues: readonly QuickTimelineCue[]): string {
  return stringifySrtDocument(cues.map((cue) => ({
    startMs: Math.max(0, Math.round(cue.startMs)),
    endMs: Math.max(Math.max(0, Math.round(cue.startMs)) + 1, Math.round(cue.endMs)),
    text: cue.text,
  })));
}

export function formatCueSeconds(ms: number): string {
  return (Math.max(0, ms) / 1000).toFixed(3);
}

export function parseCueSeconds(value: string): number | null {
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds >= 0 ? Math.round(seconds * 1000) : null;
}

export { formatSrtTimestampFromMs };
