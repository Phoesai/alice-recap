export type SplitPresetId = "shorts_60" | "tiktok_90" | "reels_120" | "fb_180";

export type SplitPreset = {
  id: SplitPresetId;
  label: string;
  targetSeconds: number;
};

export const SPLIT_PRESETS: SplitPreset[] = [
  { id: "shorts_60", label: "60s Shorts", targetSeconds: 60 },
  { id: "tiktok_90", label: "90s TikTok", targetSeconds: 90 },
  { id: "reels_120", label: "120s Reels", targetSeconds: 120 },
  { id: "fb_180", label: "180s FB", targetSeconds: 180 },
];

export type SubtitleCueRange = {
  start: number;
  end: number;
  text?: string;
};

export type MergeClipMeta = {
  path: string;
  videoCodec?: string;
  audioCodec?: string;
  width?: number;
  height?: number;
  fps?: number;
};

export type MergePlan = {
  mode: "lossless-concat" | "normalize-and-concat";
  reason: string;
  ffmpegArgs: string[];
};

export type SplitPart = {
  index: number;
  start: number;
  end: number;
  duration: number;
  snappedToCuePause: boolean;
};

/**
 * Determines whether multiple episode clips can be joined with fast lossless
 * stream-copy concat, or require normalization before concat.
 */
export function buildMergePlan(opts: {
  clips: MergeClipMeta[];
  concatListPath: string;
  outputPath: string;
  fastLossless?: boolean;
}): MergePlan {
  const { clips, concatListPath, outputPath, fastLossless = true } = opts;
  if (clips.length === 0) {
    throw new Error("At least one clip is required to build a merge plan");
  }

  const first = clips[0];
  const allMatch = clips.every(
    (c) =>
      c.videoCodec &&
      c.videoCodec === first.videoCodec &&
      c.audioCodec &&
      c.audioCodec === first.audioCodec &&
      c.width === first.width &&
      c.height === first.height,
  );

  if (fastLossless && allMatch) {
    return {
      mode: "lossless-concat",
      reason: "All clips share matching codecs and resolution",
      ffmpegArgs: [
        "-y",
        "-f",
        "concat",
        "-safe",
        "0",
        "-i",
        concatListPath,
        "-c",
        "copy",
        "-movflags",
        "+faststart",
        outputPath,
      ],
    };
  }

  return {
    mode: "normalize-and-concat",
    reason: allMatch
      ? "Fast lossless mode disabled by user"
      : "Clip codecs or resolutions differ; normalizing before concat",
    ffmpegArgs: [
      "-y",
      "-f",
      "concat",
      "-safe",
      "0",
      "-i",
      concatListPath,
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-crf",
      "22",
      "-threads",
      "2",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-b:a",
      "128k",
      "-movflags",
      "+faststart",
      outputPath,
    ],
  };
}

/**
 * Generates concat demuxer file content for FFmpeg `-f concat -safe 0`.
 */
export function buildConcatListContent(paths: string[]): string {
  return paths
    .map((p) => `file '${p.replace(/'/g, "'\\''")}'`)
    .join("\n")
    .concat("\n");
}

/**
 * Computes split points for a video, optionally snapping each cut to the
 * nearest subtitle pause so dialogue is not cut mid-sentence.
 */
export function computeSmartSplitParts(opts: {
  totalDurationSeconds: number;
  targetPartSeconds: number;
  cues?: SubtitleCueRange[];
  smartDialogueCuts?: boolean;
  snapWindowSeconds?: number;
}): SplitPart[] {
  const {
    totalDurationSeconds,
    targetPartSeconds,
    cues = [],
    smartDialogueCuts = true,
    snapWindowSeconds = 8,
  } = opts;

  if (totalDurationSeconds <= 0 || targetPartSeconds <= 0) return [];
  if (totalDurationSeconds <= targetPartSeconds) {
    return [
      {
        index: 1,
        start: 0,
        end: Number(totalDurationSeconds.toFixed(3)),
        duration: Number(totalDurationSeconds.toFixed(3)),
        snappedToCuePause: false,
      },
    ];
  }

  // Sort cues and derive candidate pause timestamps (end of each cue)
  const pausePoints = cues
    .map((c) => c.end)
    .filter((t) => Number.isFinite(t) && t > 0 && t < totalDurationSeconds)
    .sort((a, b) => a - b);

  const parts: SplitPart[] = [];
  let cursor = 0;
  let index = 1;

  while (cursor < totalDurationSeconds - 0.5) {
    const remaining = totalDurationSeconds - cursor;
    if (remaining <= targetPartSeconds * 1.15) {
      parts.push({
        index,
        start: Number(cursor.toFixed(3)),
        end: Number(totalDurationSeconds.toFixed(3)),
        duration: Number(remaining.toFixed(3)),
        snappedToCuePause: false,
      });
      break;
    }

    const idealCut = cursor + targetPartSeconds;
    let chosenCut = idealCut;
    let snapped = false;

    if (smartDialogueCuts && pausePoints.length > 0) {
      let bestDist = snapWindowSeconds + 1;
      for (const p of pausePoints) {
        if (p <= cursor + 1) continue;
        const dist = Math.abs(p - idealCut);
        if (dist <= snapWindowSeconds && dist < bestDist) {
          bestDist = dist;
          chosenCut = p;
          snapped = true;
        }
      }
    }

    parts.push({
      index,
      start: Number(cursor.toFixed(3)),
      end: Number(chosenCut.toFixed(3)),
      duration: Number((chosenCut - cursor).toFixed(3)),
      snappedToCuePause: snapped,
    });

    cursor = chosenCut;
    index += 1;
  }

  return parts;
}
