export type QuickTimelineCue = {
  startMs: number;
  endMs: number;
  text: string;
};

export type CueTimeField = "startMs" | "endMs";
export type QuickTimelineAspectRatio = "original" | "9:16" | "16:9";

export function getQuickTimelineOutputDimensions(
  source: { width: number; height: number },
  ratio: QuickTimelineAspectRatio,
): { width: number; height: number } {
  if (ratio === "9:16") return { width: 720, height: 1280 };
  if (ratio === "16:9") return { width: 1280, height: 720 };
  const width = Math.max(2, Math.round(Number.isFinite(source.width) ? source.width : 720)) & ~1;
  const height = Math.max(2, Math.round(Number.isFinite(source.height) ? source.height : 1280)) & ~1;
  return { width, height };
}

export function findActiveQuickTimelineCue(
  cues: readonly QuickTimelineCue[],
  timeSeconds: number,
): QuickTimelineCue | null {
  if (!Number.isFinite(timeSeconds) || timeSeconds < 0) return null;
  const timeMs = timeSeconds * 1000;
  return cues.find((cue) => timeMs >= cue.startMs && timeMs < cue.endMs) ?? null;
}

function parseSrtTimestampToMs(timestamp: string): number {
  const match = /(\d{2}):(\d{2}):(\d{2})[,.](\d{3})/.exec(timestamp.trim());
  if (!match) return 0;
  return (
    Number(match[1]) * 3_600_000 +
    Number(match[2]) * 60_000 +
    Number(match[3]) * 1_000 +
    Number(match[4])
  );
}

export function formatSrtTimestampFromMs(ms: number): string {
  const clamped = Math.max(0, Math.round(ms));
  const hours = Math.floor(clamped / 3_600_000);
  const minutes = Math.floor((clamped % 3_600_000) / 60_000);
  const seconds = Math.floor((clamped % 60_000) / 1_000);
  const milliseconds = clamped % 1_000;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")},${String(milliseconds).padStart(3, "0")}`;
}

function normalizeCueText(text: string): string {
  return text
    .replace(/([\u1000-\u109F])[ \t]*\r?\n+[ \t]*([\u1000-\u109F])/g, "$1$2")
    .replace(/\s*\r?\n+\s*/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Browser-safe SRT parser; intentionally independent of the Node-capable core barrel. */
export function parseQuickTimelineSrt(source: string): QuickTimelineCue[] {
  const blocks = source.split(/\r?\n\r?\n+/).filter((block) => block.trim().length > 0);
  const cues: QuickTimelineCue[] = [];

  for (const block of blocks) {
    const lines = block.split(/\r?\n/);
    const timestampLineIndex = lines.findIndex((line) => line.includes("-->"));
    if (timestampLineIndex < 0) continue;
    const timestampLine = lines[timestampLineIndex];
    if (!timestampLine) continue;
    const [startTimestamp = "", endTimestamp = ""] = timestampLine.split("-->").map((part) => part.trim());
    const startMs = parseSrtTimestampToMs(startTimestamp);
    const endMs = Math.max(startMs + 1, parseSrtTimestampToMs(endTimestamp));
    const text = normalizeCueText(lines.slice(timestampLineIndex + 1).join("\n"));
    if (text) cues.push({ startMs, endMs, text });
  }

  return cues;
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
  return cues
    .map((cue, index) => {
      const startMs = Math.max(0, Math.round(cue.startMs));
      const endMs = Math.max(startMs + 1, Math.round(cue.endMs));
      return `${index + 1}\n${formatSrtTimestampFromMs(startMs)} --> ${formatSrtTimestampFromMs(endMs)}\n${cue.text}\n`;
    })
    .join("\n");
}

export function formatCueSeconds(ms: number): string {
  return (Math.max(0, ms) / 1000).toFixed(3);
}

export function parseCueSeconds(value: string): number | null {
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds >= 0 ? Math.round(seconds * 1000) : null;
}
