import fs from "node:fs/promises";
import path from "node:path";
import { ApiError } from "@alice/core/errors";
import { defaultMediaTools, type ExtractedKeyframe, type ProbeResult } from "./media";

export type VideoAnalyzerMediaAssets = {
  probe: ProbeResult;
  audio: Buffer;
  keyframes: ExtractedKeyframe[];
};

/** Probes an uploaded/downloaded video, extracts Whisper-ready audio and samples keyframes. */
export async function extractVideoAnalyzerAssets(opts: {
  sourceAbsPath: string;
  workDir: string;
  durationHintSec?: number;
  maxLenMin?: number;
  aiMock?: boolean;
  signal?: AbortSignal;
  maxFrames?: number;
}): Promise<VideoAnalyzerMediaAssets> {
  const aiMock = opts.aiMock ?? false;
  const probe = await defaultMediaTools.probe({
    absPath: opts.sourceAbsPath,
    sourceKind: "VIDEO",
    durationHintSec: opts.durationHintSec,
    maxLenMin: Math.max(1, Math.min(90, opts.maxLenMin ?? 30)),
    aiMock,
    signal: opts.signal,
  });
  if (!probe.hasVideo) {
    throw new ApiError("SOURCE_UNSUPPORTED", "Choose a video file with a visible video track.");
  }
  if (!probe.hasAudio) {
    throw new ApiError("SOURCE_NO_AUDIO", "This video does not contain an audio track.");
  }

  await fs.mkdir(opts.workDir, { recursive: true });
  const audioPath = path.join(opts.workDir, "analysis-audio.mp3");
  await defaultMediaTools.extractAudio({
    sourceAbsPath: opts.sourceAbsPath,
    outAudioAbsPath: audioPath,
    sourceKind: "VIDEO",
    aiMock,
    signal: opts.signal,
  });
  const audio = await fs.readFile(audioPath);
  if (audio.byteLength === 0) throw new ApiError("SOURCE_NO_AUDIO", "Audio extraction returned an empty file.");

  const keyframes = defaultMediaTools.extractKeyframes
    ? await defaultMediaTools.extractKeyframes({
        sourceAbsPath: opts.sourceAbsPath,
        durationSeconds: probe.durationSeconds,
        maxFrames: Math.max(1, Math.min(8, opts.maxFrames ?? 6)),
        aiMock,
        signal: opts.signal,
      })
    : [];
  return { probe, audio, keyframes };
}
