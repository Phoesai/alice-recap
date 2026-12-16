export type UploadedSubtitleSegment = {
  start: number;
  end: number;
  text: string;
};

export type ParsedSrt = {
  segments: UploadedSubtitleSegment[];
  durationSeconds: number;
};

const TIMESTAMP_RE = /^(\d{1,3}):(\d{2}):(\d{2})[,.](\d{1,3})$/;
const MAX_SRT_BYTES = 5 * 1024 * 1024;
const MAX_SRT_CUES = 5_000;

function parseTimestamp(value: string): number | null {
  const match = TIMESTAMP_RE.exec(value.trim());
  if (!match) return null;
  const hours = match[1] ?? "0";
  const minutes = match[2] ?? "0";
  const seconds = match[3] ?? "0";
  const fraction = match[4] ?? "0";
  const ms = Number(fraction.padEnd(3, "0").slice(0, 3));
  const total = Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds) + ms / 1000;
  return Number.isFinite(total) ? total : null;
}

export function parseSrtText(content: string): ParsedSrt {
  if (new TextEncoder().encode(content).byteLength > MAX_SRT_BYTES) {
    throw new Error("SRT files must be 5 MB or smaller.");
  }
  const normalized = content.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").trim();
  if (!normalized) throw new Error("The SRT file is empty.");

  const segments: UploadedSubtitleSegment[] = [];
  for (const block of normalized.split(/\n\s*\n+/)) {
    const lines = block.split("\n").map((line) => line.trimEnd());
    const timingIndex = lines.findIndex((line) => line.includes("-->"));
    if (timingIndex < 0) continue;
    const timingLine = lines[timingIndex] ?? "";
    const [startText, endText] = timingLine.split("-->").map((part) => part.trim().split(/\s+/)[0]);
    const start = parseTimestamp(startText ?? "");
    const end = parseTimestamp(endText ?? "");
    const text = lines.slice(timingIndex + 1).join("\n").trim();
    if (start === null || end === null || end <= start || !text) {
      throw new Error(`Invalid SRT cue near entry ${segments.length + 1}.`);
    }
    segments.push({ start, end, text });
    if (segments.length > MAX_SRT_CUES) throw new Error(`SRT files are limited to ${MAX_SRT_CUES} cues.`);
  }

  if (segments.length === 0) throw new Error("No valid subtitle cues were found in this SRT file.");
  return {
    segments,
    durationSeconds: Math.max(...segments.map((segment) => segment.end)),
  };
}

export async function parseSrtFile(file: File): Promise<ParsedSrt> {
  if (!file.name.toLowerCase().endsWith(".srt")) throw new Error("Please select an .srt subtitle file.");
  if (file.size > MAX_SRT_BYTES) throw new Error("SRT files must be 5 MB or smaller.");
  return parseSrtText(await file.text());
}
