import type { Look } from "./look";
import { maxCharsPerLine, type TranscriptSegment, wrapSubtitleLines } from "./pipeline";

export type FontItem = {
  id: string;
  family: string;
  label: string;
  lang: "my" | "th" | "en";
  url: string | null;
};

export type VoiceItem = {
  id: string;
  name: string;
  gender: "female" | "male";
  lang: "my" | "th" | "en";
  tier: "free" | "pro";
  edgeVoice: string;
  previewText: string;
};

export const FONTS_CATALOG: readonly FontItem[] = [
  { id: "noto-sans-myanmar", family: "Noto Sans Myanmar", label: "Noto Sans Myanmar", lang: "my", url: null },
  { id: "pyidaungsu", family: "Pyidaungsu", label: "Pyidaungsu", lang: "my", url: null },
  { id: "padauk", family: "Padauk", label: "Padauk", lang: "my", url: null },
  { id: "noto-sans-thai", family: "Noto Sans Thai", label: "Noto Sans Thai", lang: "th", url: null },
  { id: "sarabun", family: "Sarabun", label: "Sarabun", lang: "th", url: null },
  { id: "inter", family: "Inter", label: "Inter", lang: "en", url: null },
];

export const VOICES_CATALOG: readonly VoiceItem[] = [
  { id: "my-nilar", name: "Nilar (Burmese)", gender: "female", lang: "my", tier: "free", edgeVoice: "my-MM-NilarNeural", previewText: "မင်္ဂလာပါ — ALICE Recap မှ ကြိုဆိုပါတယ်။" },
  { id: "my-thiha", name: "Thiha (Burmese)", gender: "male", lang: "my", tier: "free", edgeVoice: "my-MM-ThihaNeural", previewText: "မင်္ဂလာပါ — ဒီနေ့ ဇာတ်လမ်းအကျဉ်းကို ကြည့်ကြရအောင်။" },
  { id: "th-premwadee", name: "Premwadee (Thai)", gender: "female", lang: "th", tier: "free", edgeVoice: "th-TH-PremwadeeNeural", previewText: "สวัสดีค่ะ ยินดีต้อนรับสู่ ALICE Recap" },
  { id: "th-niwat", name: "Niwat (Thai)", gender: "male", lang: "th", tier: "free", edgeVoice: "th-TH-NiwatNeural", previewText: "สวัสดีครับ วันนี้เรามาสรุปเรื่องนี้กัน" },
  { id: "th-achara", name: "Achara (Thai)", gender: "female", lang: "th", tier: "free", edgeVoice: "th-TH-AcharaNeural", previewText: "สรุปใจความสำคัญของวิดีโอนี้ในไม่กี่นาที" },
  { id: "en-jenny", name: "Jenny (English US)", gender: "female", lang: "en", tier: "free", edgeVoice: "en-US-JennyNeural", previewText: "Welcome to ALICE Recap. Let us look at the key highlights." },
  { id: "en-guy", name: "Guy (English US)", gender: "male", lang: "en", tier: "free", edgeVoice: "en-US-GuyNeural", previewText: "Here is everything you need to know about this video." },
  { id: "en-aria", name: "Aria (English US)", gender: "female", lang: "en", tier: "free", edgeVoice: "en-US-AriaNeural", previewText: "A quick breakdown of the story from start to finish." },
  { id: "en-davis", name: "Davis (English US)", gender: "male", lang: "en", tier: "free", edgeVoice: "en-US-DavisNeural", previewText: "Watch closely as the plot takes an unexpected turn." },
  { id: "en-sonia", name: "Sonia (English UK)", gender: "female", lang: "en", tier: "free", edgeVoice: "en-GB-SoniaNeural", previewText: "Welcome back for another concise video recap." },
  { id: "en-ryan", name: "Ryan (English UK)", gender: "male", lang: "en", tier: "free", edgeVoice: "en-GB-RyanNeural", previewText: "Let us break down the best moments step by step." },
  { id: "en-natasha", name: "Natasha (English AU)", gender: "female", lang: "en", tier: "free", edgeVoice: "en-AU-NatashaNeural", previewText: "Everything you missed, narrated clearly in minutes." },
  { id: "en-william", name: "William (English AU)", gender: "male", lang: "en", tier: "free", edgeVoice: "en-AU-WilliamNeural", previewText: "Starting right from the opening scene." },
  { id: "en-clara", name: "Clara (English CA)", gender: "female", lang: "en", tier: "free", edgeVoice: "en-CA-ClaraNeural", previewText: "Crisp voiceover tuned for mobile short recaps." },
  { id: "en-liam", name: "Liam (English CA)", gender: "male", lang: "en", tier: "free", edgeVoice: "en-CA-LiamNeural", previewText: "Clean narration for documentaries and tutorials." },
  { id: "en-neerja", name: "Neerja (English IN)", gender: "female", lang: "en", tier: "free", edgeVoice: "en-IN-NeerjaNeural", previewText: "Easy-to-follow narration for explainer videos." },
  { id: "en-prabhat", name: "Prabhat (English IN)", gender: "male", lang: "en", tier: "free", edgeVoice: "en-IN-PrabhatNeural", previewText: "Let us walk through each section clearly." },
  { id: "en-luna", name: "Luna (English SG)", gender: "female", lang: "en", tier: "free", edgeVoice: "en-SG-LunaNeural", previewText: "Ready to summarize your favorite videos." },
  { id: "en-wayne", name: "Wayne (English SG)", gender: "male", lang: "en", tier: "free", edgeVoice: "en-SG-WayneNeural", previewText: "Fast, clear narration for daily recaps." },
  { id: "en-emma", name: "Emma (Expressive)", gender: "female", lang: "en", tier: "pro", edgeVoice: "en-US-EmmaMultilingualNeural", previewText: "Multilingual expressive storytelling voice." },
];

export function resolveVoiceConfig(voiceId?: string | null, lang = "my"): VoiceItem {
  if (voiceId) {
    const found = VOICES_CATALOG.find((v) => v.id === voiceId || v.edgeVoice === voiceId);
    if (found) return found;
  }
  const byLang = VOICES_CATALOG.find((v) => v.lang === lang);
  return byLang ?? VOICES_CATALOG[0]!;
}

export function resolveFontFamily(fontId?: string | null): string {
  if (fontId) {
    const found = FONTS_CATALOG.find((f) => f.id === fontId);
    if (found) return found.family;
  }
  return "Noto Sans Myanmar";
}

export function resolveRenderDimensions(
  ratio: Look["ratio"],
  quality: Look["quality"],
  sourceWidth = 1280,
  sourceHeight = 720,
): { width: number; height: number } {
  const shortSide = quality === "1080p" ? 1080 : 720;
  const longSide = quality === "1080p" ? 1920 : 1280;
  const even = (n: number) => Math.max(2, Math.floor(n / 2) * 2);

  switch (ratio) {
    case "16:9":
      return { width: longSide, height: shortSide };
    case "9:16":
      return { width: shortSide, height: longSide };
    case "1:1":
      return { width: shortSide, height: shortSide };
    case "4:5":
      return { width: shortSide, height: even((shortSide * 5) / 4) };
    case "original": {
      const safeW = Math.max(320, sourceWidth);
      const safeH = Math.max(240, sourceHeight);
      if (safeW >= safeH) {
        const scaledH = even((safeH / safeW) * longSide);
        return { width: longSide, height: Math.min(shortSide, scaledH) };
      }
      const scaledW = even((safeW / safeH) * longSide);
      return { width: Math.min(shortSide, scaledW), height: longSide };
    }
  }
}

/** Converts `#RRGGBB` into ASS BGR hex `&H00BBGGRR`. */
export function hexToAssColor(hex: string, alphaHex = "00"): string {
  const clean = hex.replace("#", "").trim();
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return `&H${alphaHex}FFFFFF`;
  const r = clean.slice(0, 2).toUpperCase();
  const g = clean.slice(2, 4).toUpperCase();
  const b = clean.slice(4, 6).toUpperCase();
  return `&H${alphaHex}${b}${g}${r}`;
}

export function formatAssTimestamp(rawSeconds: number): string {
  const clamped = Math.max(0, Number.isFinite(rawSeconds) ? rawSeconds : 0);
  const cs = Math.round(clamped * 100); // centiseconds
  const csec = cs % 100;
  const totalSec = Math.floor(cs / 100);
  const sec = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const min = totalMin % 60;
  const hr = Math.floor(totalMin / 60);
  const p2 = (n: number) => String(n).padStart(2, "0");
  return `${hr}:${p2(min)}:${p2(sec)}.${p2(csec)}`;
}

function escapeAssText(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/\{/g, "\\{").replace(/\}/g, "\\}");
}

/**
 * Generates an ASS subtitle file honouring Look font, colours, outline, position, and line limits (plan §10.6).
 */
export function segmentsToAss(
  segments: readonly TranscriptSegment[],
  look: Look,
  lang: string,
  dims: { width: number; height: number },
): string {
  const font = resolveFontFamily(look.fontId);
  const baseFontSize = Math.round((dims.height / 720) * 34 * (look.captionStyle.size / 100));
  const primaryColor = hexToAssColor(look.captionStyle.color);
  const outlineColor = hexToAssColor(look.captionStyle.strokeColor);
  const outlineWidth = look.captionStyle.strokeWidth;
  const alignment =
    look.captionStyle.position === "top"
      ? 8
      : look.captionStyle.position === "middle"
        ? 5
        : 2;
  const marginV = Math.max(24, Math.round(dims.height * 0.06));
  const maxChars = maxCharsPerLine(lang);
  const maxLines = look.captionStyle.maxLines;

  const lines: string[] = [
    "[Script Info]",
    "ScriptType: v4.00+",
    `PlayResX: ${dims.width}`,
    `PlayResY: ${dims.height}`,
    "WrapStyle: 0",
    "ScaledBorderAndShadow: yes",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    `Style: Default,${font},${baseFontSize},${primaryColor},&H000000FF,${outlineColor},&H64000000,1,0,0,0,100,100,0,0,1,${outlineWidth},1,${alignment},28,28,${marginV},1`,
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
  ];

  if (look.introText.trim()) {
    lines.push(
      `Dialogue: 1,0:00:00.00,0:00:02.50,Default,,0,0,0,,{\\an8}${escapeAssText(look.introText.trim())}`,
    );
  }

  for (const seg of segments) {
    const start = Math.max(0, seg.start);
    const end = Math.max(start + 0.1, seg.end);
    let text = (seg.translated ?? seg.text ?? "").trim();
    if (!text) continue;
    if (look.captionStyle.uppercase) text = text.toUpperCase();
    const wrapped = wrapSubtitleLines(text, maxChars, maxLines)
      .map(escapeAssText)
      .join("\\N");
    lines.push(
      `Dialogue: 0,${formatAssTimestamp(start)},${formatAssTimestamp(end)},Default,,0,0,0,,${wrapped}`,
    );
  }

  return `${lines.join("\n")}\n`;
}

/**
 * Builds deterministic FFmpeg `-filter_complex` expression for server render (§10.4).
 */
export function buildServerFfmpegFilter(params: {
  look: Look;
  dims: { width: number; height: number };
  assPathEscaped: string;
  hasNarration: boolean;
}): { videoFilter: string; audioFilter: string | null } {
  const { look, dims, assPathEscaped, hasNarration } = params;
  const vChain: string[] = [];

  // Aspect + zoom + optional random crop anti-duplicate offset
  const zoomFactor = Math.max(1, Math.min(2, look.zoom));
  const extraPx = look.randCropPx > 0 ? look.randCropPx * 2 : 0;
  const targetW = dims.width + extraPx;
  const targetH = dims.height + extraPx;

  if (zoomFactor > 1 || extraPx > 0) {
    const zW = Math.round(targetW * zoomFactor);
    const zH = Math.round(targetH * zoomFactor);
    vChain.push(`scale=${zW}:${zH}:force_original_aspect_ratio=increase`);
    vChain.push(`crop=${dims.width}:${dims.height}`);
  } else {
    vChain.push(`scale=${dims.width}:${dims.height}:force_original_aspect_ratio=increase`);
    vChain.push(`crop=${dims.width}:${dims.height}`);
  }

  if (look.mirror) {
    vChain.push("hflip");
  }
  if (Math.abs(look.speed - 1) > 0.01) {
    vChain.push(`setpts=${(1 / look.speed).toFixed(3)}*PTS`);
  }
  vChain.push(`ass='${assPathEscaped}'`);
  vChain.push("fps=30");

  const videoFilter = `[0:v]${vChain.join(",")}[vo]`;

  let audioFilter: string | null = null;
  if (hasNarration) {
    if (look.originalAudio === "mute") {
      audioFilter = `[1:a]aresample=44100[ao]`;
    } else {
      const origGain = look.originalAudio === "duck" ? "0.2" : "0.85";
      audioFilter = `[0:a]volume=${origGain},aresample=44100[a0];[1:a]volume=1.0,aresample=44100[a1];[a0][a1]amix=inputs=2:duration=longest:dropout_transition=2[ao]`;
    }
  }

  return { videoFilter, audioFilter };
}

/**
 * Generates PostKit `.txt` (3 titles, description, 15 hashtags in MM/TH/EN) per plan §10.6.
 */
export function generatePostKit(params: {
  title?: string;
  hook?: string;
  segments: readonly TranscriptSegment[];
  lang: "my" | "th" | "en" | string;
}): string {
  const baseTitle = (params.title ?? "Video Recap").trim();
  const sampleLine = (params.segments[0]?.translated ?? params.segments[0]?.text ?? baseTitle).trim();
  const secondLine = (params.segments[1]?.translated ?? params.segments[1]?.text ?? "").trim();

  if (params.lang === "my") {
    const titles = [
      `1. ${baseTitle} — အဓိကအချက် အကျဉ်းချုပ်`,
      `2. မိနစ်ပိုင်းအတွင်း ကြည့်နိုင်မည့် ${baseTitle}`,
      `3. ဒီအခန်းကို မလွတ်သင့်ဘူး | ${baseTitle}`,
    ];
    const description = [sampleLine, secondLine, "ALICE Recap ဖြင့် ဖန်တီးထားသည်။"]
      .filter(Boolean)
      .join("\n");
    const tags = [
      "#alicerecap",
      "#myanmar",
      "#burmeserecap",
      "#movierecap",
      "#videorecap",
      "#recapmyanmar",
      "#storytime",
      "#viralshorts",
      "#reelsmm",
      "#tiktokmyanmar",
      "#trendingmm",
      "#summary",
      "#explained",
      "#mustwatch",
      "#subtitles",
    ];
    return `TITLES\n${titles.join("\n")}\n\nDESCRIPTION\n${description}\n\nHASHTAGS\n${tags.join(" ")}\n`;
  }

  if (params.lang === "th") {
    const titles = [
      `1. สรุปเข้มข้น: ${baseTitle}`,
      `2. ดูจบในไม่กี่นาที — ${baseTitle}`,
      `3. จุดหักมุมที่ไม่ควรพลาด | ${baseTitle}`,
    ];
    const description = [sampleLine, secondLine, "สร้างด้วย ALICE Recap"]
      .filter(Boolean)
      .join("\n");
    const tags = [
      "#alicerecap",
      "#สรุปหนัง",
      "#สปอยหนัง",
      "#รีวิวหนัง",
      "#thailand",
      "#tiktokthailand",
      "#reelsthailand",
      "#videorecap",
      "#storytime",
      "#mustwatch",
      "#trending",
      "#summary",
      "#explained",
      "#shorts",
      "#subtitles",
    ];
    return `TITLES\n${titles.join("\n")}\n\nDESCRIPTION\n${description}\n\nHASHTAGS\n${tags.join(" ")}\n`;
  }

  const titles = [
    `1. ${baseTitle} — Complete Breakdown`,
    `2. The Twist You Missed in ${baseTitle}`,
    `3. ${baseTitle} Explained in Minutes`,
  ];
  const description = [sampleLine, secondLine, "Created with ALICE Recap."]
    .filter(Boolean)
    .join("\n");
  const tags = [
    "#alicerecap",
    "#videorecap",
    "#recap",
    "#explained",
    "#storybreakdown",
    "#movierecap",
    "#shorts",
    "#reels",
    "#tiktok",
    "#mustwatch",
    "#highlights",
    "#summary",
    "#trending",
    "#subtitles",
    "#creator",
  ];
  return `TITLES\n${titles.join("\n")}\n\nDESCRIPTION\n${description}\n\nHASHTAGS\n${tags.join(" ")}\n`;
}
