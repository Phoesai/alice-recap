import { creditsForJob } from "./credit";
import { buildKeepNamesPromptInstruction } from "./glossary";
import type { TranscriptSegment } from "./pipeline";

export const KEY_PROVIDERS = ["GROQ", "ASSEMBLYAI", "GEMINI", "OPENROUTER"] as const;
export type KeyProviderId = (typeof KEY_PROVIDERS)[number];

export function normaliseKeyProvider(raw: string): KeyProviderId | null {
  const up = raw.trim().toUpperCase();
  return (KEY_PROVIDERS as readonly string[]).includes(up) ? (up as KeyProviderId) : null;
}

/**
 * Estimates transparent self-cost for Manual/BYOK mode (plan §7.3 & §19.3):
 * Groq Whisper paid ~$0.04/hr ($0.00067/min) + Gemini Flash-Lite ~$0.0005/min.
 */
export function estimateManualSelfCost(
  rawSeconds: number,
  creditsPerMinute = 1,
): {
  seconds: number;
  sttMinutes: number;
  selfCostUsd: number;
  creditsIfManaged: number;
} {
  const seconds = Math.max(1, Math.min(86_400, Math.round(rawSeconds || 60)));
  const sttMinutes = Number((seconds / 60).toFixed(2));
  const managedBase = creditsForJob(seconds, "AI");
  const creditsIfManaged = Math.max(1, Math.round(managedBase * Math.max(1, creditsPerMinute)));
  const selfCostUsd = Number((sttMinutes * 0.0012).toFixed(4));
  return {
    seconds,
    sttMinutes,
    selfCostUsd,
    creditsIfManaged,
  };
}

export function buildManualGeminiPrompt(params: {
  segments: readonly TranscriptSegment[];
  targetLang: string;
  style?: "recap" | "literal";
  keepNames?: readonly string[];
}): {
  prompt: string;
  jsonSchema: Record<string, unknown>;
  input: { segments: Array<{ i: number; start: number; end: number; text: string }> };
} {
  const maxChars = params.targetLang === "my" ? 35 : 42;
  const styleText =
    params.style === "recap"
      ? "Write natural, engaging narration phrasing suitable for video recaps."
      : "Keep faithful meaning suitable for clear video subtitles.";

  const indexed = params.segments.map((s, i) => ({
    i,
    start: Number(s.start.toFixed(2)),
    end: Number(s.end.toFixed(2)),
    text: s.text,
  }));

  const jsonSchema = {
    type: "object",
    required: ["segments"],
    properties: {
      segments: {
        type: "array",
        items: {
          type: "object",
          required: ["i", "text"],
          properties: {
            i: { type: "integer" },
            text: { type: "string" },
          },
        },
      },
    },
  };

  const input = { segments: indexed };
  const langSpecificRules =
    params.targetLang === "my"
      ? [
          "IMPORTANT FOR MYANMAR TRANSLATION:",
          "- Keep ALL English/foreign character names, person names, and proper nouns in their original English spelling (e.g., Alex, Sarah, John, Emma) — NEVER translate or transliterate people's names into Burmese script.",
          "- Use accurate, natural standard Myanmar Unicode spelling and smooth spoken Burmese phrasing (no Zawgyi, no broken syllables).",
          ...(params.style === "recap"
            ? ["- Burmese Humanizer: ban robotic intros/outros. Never greet the audience or announce the recap, including \"ဒီနေ့မှာတော့ ကျွန်တော်တို့ ကြည့်ရှုသွားမှာကတော့...\", \"မင်္ဂလာပါ ပရိသတ်ကြီးခင်ဗျာ...\", or \"နိဂုံးချုပ်အနေနဲ့ ပြောရမယ်ဆိုရင်...\"; open directly with the conflict, intrigue, or action."]
            : []),
          "- Use concise, natural spoken Burmese (စကားပြေ) with Edge TTS Nilar / Thiha pacing, clear ။ stops and ၊ pauses.",
          ...(params.style === "recap" ? ["- Avoid rigid word-for-word English/passive phrasing and vary sentence openings; do not repeat ထို့အပြင်, ၎င်းနောက်, တစ်ဖန်, or အဆုံးသတ်တွင် in consecutive lines."] : []),
          ...(params.style === "literal" ? ["- For literal subtitles, preserve all source meaning and details without adding, omitting, or inventing story information; make only the phrasing natural and speakable."] : []),
        ]
      : [
          "Keep character names, person names, and proper nouns accurately preserved.",
        ];

  const glossaryRule = buildKeepNamesPromptInstruction(params.keepNames);

  const prompt = [
    `Translate every segment into language code "${params.targetLang}".`,
    styleText,
    ...langSpecificRules,
    ...(glossaryRule ? [glossaryRule] : []),
    `Keep segment count (${indexed.length}) and index "i" identical (0..${Math.max(0, indexed.length - 1)}).`,
    `Keep each line <= ${maxChars} characters. Output JSON only matching:`,
    `{"segments":[{"i":0,"text":"..."}]}`,
    "",
    "INPUT:",
    JSON.stringify(input, null, 2),
  ].join("\n");

  return { prompt, jsonSchema, input };
}

export type ManualLineInput = {
  start: number;
  end: number;
  text: string;
};

function parseSrtTimestampSec(raw: string): number {
  const clean = raw.trim().replace(",", ".");
  const parts = clean.split(":");
  if (parts.length === 3) {
    const h = Number.parseFloat(parts[0] ?? "0") || 0;
    const m = Number.parseFloat(parts[1] ?? "0") || 0;
    const s = Number.parseFloat(parts[2] ?? "0") || 0;
    return Math.max(0, h * 3600 + m * 60 + s);
  }
  if (parts.length === 2) {
    const m = Number.parseFloat(parts[0] ?? "0") || 0;
    const s = Number.parseFloat(parts[1] ?? "0") || 0;
    return Math.max(0, m * 60 + s);
  }
  return 0;
}

function tryParseSrtOrVtt(
  raw: string,
  existing: readonly TranscriptSegment[],
): TranscriptSegment[] | null {
  const normalized = raw.replace(/\r\n/g, "\n").replace(/^WEBVTT[^\n]*\n+/i, "").trim();
  if (!normalized.includes("-->")) return null;

  const blocks = normalized.split(/\n\s*\n+/);
  const parsed: TranscriptSegment[] = [];
  const tsLineRe = /^((?:\d{1,2}:)?\d{2}:\d{2}[,.]\d{1,3})\s*-->\s*((?:\d{1,2}:)?\d{2}:\d{2}[,.]\d{1,3})/;

  for (const block of blocks) {
    const rawLines = block.split("\n").map((l) => l.trim()).filter(Boolean);
    if (rawLines.length === 0) continue;

    let tsIdx = rawLines.findIndex((l) => tsLineRe.test(l));
    if (tsIdx === -1) continue;

    const match = rawLines[tsIdx]!.match(tsLineRe);
    if (!match) continue;

    const start = parseSrtTimestampSec(match[1]!);
    const end = Math.max(start + 0.1, parseSrtTimestampSec(match[2]!));
    const text = rawLines.slice(tsIdx + 1).join(" ").trim();
    if (!text) continue;

    const idx = parsed.length;
    const orig = existing[idx];
    parsed.push({
      start,
      end,
      text: orig?.text ?? text,
      translated: text,
    });
  }

  return parsed.length > 0 ? parsed : null;
}

/**
 * Parses structured `{ lines }`, Gemini JSON (`{ segments }`, `{ lines }`, or array),
 * translated SRT/WebVTT blocks, OR numbered/plain line-by-line text.
 */
export function parseManualTranslatedSubmission(params: {
  lines?: ManualLineInput[];
  rawJson?: string;
  existingSegments?: readonly TranscriptSegment[];
}): TranscriptSegment[] {
  const existing = params.existingSegments ?? [];

  if (params.lines && params.lines.length > 0) {
    return params.lines
      .map((line, idx) => {
        const orig = existing[idx];
        const clean = line.text.trim();
        return {
          start: Number.isFinite(line.start) ? Math.max(0, line.start) : orig?.start ?? idx * 3,
          end: Number.isFinite(line.end)
            ? Math.max((line.start ?? 0) + 0.1, line.end)
            : orig?.end ?? (idx + 1) * 3,
          text: orig?.text ?? clean,
          translated: clean,
        };
      })
      .filter((s) => (s.translated ?? "").length > 0);
  }

  if (params.rawJson && params.rawJson.trim()) {
    const stripped = params.rawJson
      .trim()
      .replace(/^```(?:json|srt|text)?\s*/i, "")
      .replace(/\s*```$/i, "")
      .trim();

    // 1) Try JSON first (object with segments/lines, or top-level array)
    let jsonObj: unknown = null;
    let jsonOk = false;
    try {
      jsonObj = JSON.parse(stripped);
      jsonOk = true;
    } catch {
      const startObj = stripped.indexOf("{");
      const endObj = stripped.lastIndexOf("}");
      if (startObj !== -1 && endObj > startObj) {
        try {
          jsonObj = JSON.parse(stripped.slice(startObj, endObj + 1));
          jsonOk = true;
        } catch {
          // fall through to SRT / plain lines
        }
      }
    }

    if (jsonOk && jsonObj !== null) {
      const parsed = jsonObj as
        | Array<{ i?: number; start?: number; end?: number; text?: string }>
        | {
            segments?: Array<{ i?: number; start?: number; end?: number; text?: string }>;
            lines?: Array<{ start?: number; end?: number; text?: string }>;
          };

      const items = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed.segments)
          ? parsed.segments
          : Array.isArray(parsed.lines)
            ? parsed.lines
            : null;

      if (!items || items.length === 0) {
        throw new Error("Expected JSON with non-empty segments or lines array");
      }

      return items
        .map((item, idx) => {
          const segIdx =
            "i" in item && typeof item.i === "number" && Number.isInteger(item.i) ? item.i : idx;
          const orig = existing[segIdx] ?? existing[idx];
          const clean = String(item.text ?? "").trim();
          const start =
            typeof item.start === "number" && Number.isFinite(item.start)
              ? Math.max(0, item.start)
              : orig?.start ?? idx * 3;
          const end =
            typeof item.end === "number" && Number.isFinite(item.end)
              ? Math.max(start + 0.1, item.end)
              : orig?.end ?? start + 3;
          return {
            start,
            end,
            text: orig?.text ?? clean,
            translated: clean,
          };
        })
        .filter((s) => (s.translated ?? "").length > 0);
    }

    // 2) Try SRT / WebVTT blocks (e.g., user translated downloaded SRT directly)
    const srtParsed = tryParseSrtOrVtt(stripped, existing);
    if (srtParsed) {
      return srtParsed;
    }

    // 3) Fallback: numbered or plain lines mapped onto existing segments
    const plainLines = stripped
      .split(/\r?\n/)
      .map((l) => l.trim().replace(/^\[?\d+\]?[.):\-]\s+/, ""))
      .filter(Boolean);
    if (plainLines.length > 0 && !stripped.startsWith("{") && !stripped.startsWith("[")) {
      return plainLines.map((clean, idx) => {
        const orig = existing[idx];
        const start = orig?.start ?? idx * 3;
        const end = orig?.end ?? start + 3;
        return {
          start,
          end,
          text: orig?.text ?? clean,
          translated: clean,
        };
      });
    }

    throw new Error("Invalid JSON or SRT format. Paste Gemini JSON or SRT subtitle text.");
  }

  throw new Error("Either lines or rawJson must be provided");
}

/** Formats remaining retention duration until `expiresAt` (plan §14.3 & §16.2). */
export function formatRetentionCountdown(
  expiresAt: Date | string | null | undefined,
  now = new Date(),
): {
  expired: boolean;
  totalMinutes: number;
  days: number;
  hours: number;
  minutes: number;
  formatted: string;
} {
  if (!expiresAt) {
    return { expired: false, totalMinutes: 0, days: 0, hours: 0, minutes: 0, formatted: "—" };
  }
  const exp = typeof expiresAt === "string" ? new Date(expiresAt) : expiresAt;
  const diffMs = exp.getTime() - now.getTime();
  if (!Number.isFinite(diffMs) || diffMs <= 0) {
    return { expired: true, totalMinutes: 0, days: 0, hours: 0, minutes: 0, formatted: "0m" };
  }
  const totalMinutes = Math.max(1, Math.floor(diffMs / 60_000));
  const days = Math.floor(totalMinutes / (60 * 24));
  const remHours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const minutes = totalMinutes % 60;
  const totalHours = Math.floor(totalMinutes / 60);

  const formatted =
    days >= 1
      ? `${days}d ${remHours}h`
      : totalHours >= 1
        ? `${totalHours}h ${minutes}m`
        : `${minutes}m`;

  return { expired: false, totalMinutes, days, hours: totalHours, minutes, formatted };
}

/** Checks whether a job has cached transcript/media data required to re-render Look without re-transcribing. */
export function canRerenderJob(job: {
  status: string;
  mode: string;
  script?: unknown;
  sourcePath?: string | null;
}): { ok: true } | { ok: false; reason: string } {
  if (job.status === "EXPIRED") {
    return { ok: false, reason: "Job artifacts have expired." };
  }
  if (job.status !== "DONE") {
    return { ok: false, reason: "Job must finish before re-rendering." };
  }
  const script = job.script as { segments?: unknown[] } | null | undefined;
  if (!script || !Array.isArray(script.segments) || script.segments.length === 0) {
    return { ok: false, reason: "No cached transcript segments available." };
  }
  if ((job.mode === "AI" || job.mode === "PRO" || job.mode === "DUBBING") && !job.sourcePath) {
    return { ok: false, reason: "No cached source video available for re-render." };
  }
  return { ok: true };
}
