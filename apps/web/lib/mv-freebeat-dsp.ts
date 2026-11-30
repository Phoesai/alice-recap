import { scaleLyricsForVarispeed } from "./mv-srt";
import type { MvBeatCreditConfig, MvBeatLicenseType, MvLyricSegment } from "./mv-types";

export const MIN_VARISPEED_RATE = 0.98;
export const MAX_VARISPEED_RATE = 1.02;
export const DEFAULT_TAG_DUCK_DB = -4;

export const BEAT_LICENSE_OPTIONS: ReadonlyArray<{
  id: MvBeatLicenseType;
  labelEn: string;
  labelMy: string;
}> = [
  {
    id: "free-for-profit-credit",
    labelEn: "Free For Profit w/ Credit",
    labelMy: "Free For Profit (Credit ပေးရန်)",
  },
  {
    id: "leased",
    labelEn: "Leased License",
    labelMy: "Leased လိုင်စင်ဝယ်ယူပြီး",
  },
  {
    id: "original",
    labelEn: "Original Production",
    labelMy: "ကိုယ်ပိုင် Original Beat",
  },
];

export function createDefaultBeatCreditConfig(): MvBeatCreditConfig {
  return {
    beatProducer: "",
    licenseType: "free-for-profit-credit",
    introTagPosition: "intro",
    duckDb: DEFAULT_TAG_DUCK_DB,
    playbackRate: 1.0,
  };
}

export function clampVarispeedRate(rate: number): number {
  if (!Number.isFinite(rate)) return 1.0;
  return Number(Math.max(MIN_VARISPEED_RATE, Math.min(MAX_VARISPEED_RATE, rate)).toFixed(4));
}

/**
 * Pure PCM mixer injecting custom channel intro/outro voice tag with smooth -4 dB beat ducking.
 */
export function mixChannelVoiceTagsPcm(
  beatChannels: readonly Float32Array[],
  beatSampleRate: number,
  tagChannels: readonly Float32Array[],
  tagSampleRate: number,
  options: {
    position: "intro" | "outro" | "both";
    duckDb?: number;
  },
): Float32Array[] {
  if (beatChannels.length === 0 || tagChannels.length === 0) {
    return beatChannels.map((c) => new Float32Array(c));
  }

  const outChannels = beatChannels.map((ch) => new Float32Array(ch));
  const beatLen = outChannels[0]!.length;

  // Resample tag to beatSampleRate cleanly if rates differ
  const ratio = tagSampleRate / beatSampleRate;
  const tagOutLen = Math.max(1, Math.round(tagChannels[0]!.length / ratio));
  const resampledTag = beatChannels.map((_, chIdx) => {
    const src = tagChannels[Math.min(chIdx, tagChannels.length - 1)]!;
    const out = new Float32Array(tagOutLen);
    for (let i = 0; i < tagOutLen; i++) {
      const pos = i * ratio;
      const i0 = Math.floor(pos);
      const i1 = Math.min(src.length - 1, i0 + 1);
      const frac = pos - i0;
      out[i] = src[i0]! * (1 - frac) + src[i1]! * frac;
    }
    return out;
  });

  const duckLinear = Math.pow(10, (options.duckDb ?? DEFAULT_TAG_DUCK_DB) / 20);
  const rampSamples = Math.max(1, Math.round(beatSampleRate * 0.12));

  const insertions: number[] = [];
  if (options.position === "intro" || options.position === "both") {
    insertions.push(Math.round(beatSampleRate * 0.2));
  }
  if (options.position === "outro" || options.position === "both") {
    const outroStart = Math.max(0, beatLen - tagOutLen - Math.round(beatSampleRate * 0.3));
    if (insertions.length === 0 || outroStart > insertions[0]! + tagOutLen) {
      insertions.push(outroStart);
    }
  }

  // Build smooth beat gain envelope (1.0 normally, dipping to duckLinear during voice tag)
  const gainEnv = new Float32Array(beatLen);
  gainEnv.fill(1.0);

  for (const startSample of insertions) {
    const endSample = Math.min(beatLen, startSample + tagOutLen);
    const fadeStart = Math.max(0, startSample - rampSamples);
    const fadeEnd = Math.min(beatLen, endSample + rampSamples);
    for (let i = fadeStart; i < fadeEnd; i++) {
      let targetGain = duckLinear;
      if (i < startSample) {
        const p = (i - fadeStart) / Math.max(1, startSample - fadeStart);
        targetGain = 1 - p * (1 - duckLinear);
      } else if (i > endSample) {
        const p = (i - endSample) / Math.max(1, fadeEnd - endSample);
        targetGain = duckLinear + p * (1 - duckLinear);
      }
      if (targetGain < gainEnv[i]!) {
        gainEnv[i] = targetGain;
      }
    }
  }

  for (let c = 0; c < outChannels.length; c++) {
    const beat = outChannels[c]!;
    const tag = resampledTag[c]!;
    for (let i = 0; i < beatLen; i++) {
      beat[i] = beat[i]! * gainEnv[i]!;
    }
    for (const startSample of insertions) {
      for (let k = 0; k < tagOutLen; k++) {
        const idx = startSample + k;
        if (idx >= 0 && idx < beatLen) {
          beat[idx] = Math.max(-0.99, Math.min(0.99, beat[idx]! + tag[k]!));
        }
      }
    }
  }

  return outChannels;
}

/**
 * Pure varispeed resampler (0.98x-1.02x) scaling duration by `1 / playbackRate`.
 */
export function resampleChannelsVarispeed(
  channels: readonly Float32Array[],
  playbackRate: number,
): Float32Array[] {
  const rate = clampVarispeedRate(playbackRate);
  if (Math.abs(rate - 1.0) < 1e-6) {
    return channels.map((c) => new Float32Array(c));
  }
  const srcLen = channels[0]?.length ?? 0;
  if (srcLen === 0) return channels.map(() => new Float32Array(0));
  const outLen = Math.max(1, Math.round(srcLen / rate));

  return channels.map((src) => {
    const out = new Float32Array(outLen);
    for (let i = 0; i < outLen; i++) {
      const pos = i * rate;
      const i0 = Math.floor(pos);
      const i1 = Math.min(src.length - 1, i0 + 1);
      const frac = pos - i0;
      out[i] = src[i0]! * (1 - frac) + src[i1]! * frac;
    }
    return out;
  });
}

/**
 * Applies Channel Intro/Outro Voice Tag Mixing + Analog Tape Varispeed (0.98x-1.02x)
 * cleanly in browser OfflineAudioContext, returning updated AudioBuffer & varispeed-locked lyrics.
 */
export async function applyFreeBeatProtectionOffline(params: {
  audioBuffer: AudioBuffer;
  voiceTagBuffer?: AudioBuffer | null;
  beatCredit: MvBeatCreditConfig;
  lyrics: readonly MvLyricSegment[];
}): Promise<{
  audioBuffer: AudioBuffer;
  lyrics: MvLyricSegment[];
  effectiveRate: number;
}> {
  const effectiveRate = clampVarispeedRate(params.beatCredit.playbackRate);
  const scaledLyrics = scaleLyricsForVarispeed(params.lyrics, effectiveRate);

  const hasTag = Boolean(params.voiceTagBuffer && params.voiceTagBuffer.length > 0);
  const hasVarispeed = Math.abs(effectiveRate - 1.0) >= 1e-5;

  if (!hasTag && !hasVarispeed) {
    return {
      audioBuffer: params.audioBuffer,
      lyrics: scaledLyrics,
      effectiveRate: 1.0,
    };
  }

  const sampleRate = params.audioBuffer.sampleRate;
  const numChannels = Math.max(1, Math.min(2, params.audioBuffer.numberOfChannels));

  // Step 1: Mix voice tag in PCM if provided
  let workingChannels: Float32Array[] = [];
  for (let c = 0; c < numChannels; c++) {
    workingChannels.push(new Float32Array(params.audioBuffer.getChannelData(c)));
  }

  if (hasTag && params.voiceTagBuffer) {
    const tagChannels: Float32Array[] = [];
    for (let c = 0; c < params.voiceTagBuffer.numberOfChannels; c++) {
      tagChannels.push(new Float32Array(params.voiceTagBuffer.getChannelData(c)));
    }
    workingChannels = mixChannelVoiceTagsPcm(
      workingChannels,
      sampleRate,
      tagChannels,
      params.voiceTagBuffer.sampleRate,
      {
        position: params.beatCredit.introTagPosition,
        duckDb: params.beatCredit.duckDb,
      },
    );
  }

  // Step 2: Render through OfflineAudioContext (with playbackRate varispeed if != 1.0)
  if (typeof OfflineAudioContext === "function") {
    const outLength = Math.max(1, Math.round(workingChannels[0]!.length / effectiveRate));
    const offline = new OfflineAudioContext(numChannels, outLength, sampleRate);
    const srcBuf = offline.createBuffer(numChannels, workingChannels[0]!.length, sampleRate);
    for (let c = 0; c < numChannels; c++) {
      srcBuf.copyToChannel(new Float32Array(workingChannels[c]!), c);
    }
    const src = offline.createBufferSource();
    src.buffer = srcBuf;
    src.playbackRate.value = effectiveRate;
    src.connect(offline.destination);
    src.start(0);
    const rendered = await offline.startRendering();
    return {
      audioBuffer: rendered,
      lyrics: scaledLyrics,
      effectiveRate,
    };
  }

  // Pure fallback if OfflineAudioContext is unavailable
  const finalChannels = resampleChannelsVarispeed(workingChannels, effectiveRate);
  return {
    audioBuffer: {
      sampleRate,
      numberOfChannels: finalChannels.length,
      length: finalChannels[0]!.length,
      duration: finalChannels[0]!.length / sampleRate,
      getChannelData: (c: number) => finalChannels[c]!,
    } as unknown as AudioBuffer,
    lyrics: scaledLyrics,
    effectiveRate,
  };
}
