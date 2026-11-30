import type {
  MvAudioAnalysis,
  MvFrameEnergy,
  MvWaveformBucket,
} from "./mv-types";

export const DEFAULT_ANALYSIS_FPS = 30;
export const VISUALIZER_BAR_COUNT = 64;
export const WAVEFORM_BUCKET_COUNT = 1200;

interface BiquadCoeffs {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

class BiquadFilter {
  private z1 = 0;
  private z2 = 0;
  constructor(private readonly c: BiquadCoeffs) {}

  processSample(x: number): number {
    const y = this.c.b0 * x + this.z1;
    this.z1 = this.c.b1 * x - this.c.a1 * y + this.z2;
    this.z2 = this.c.b2 * x - this.c.a2 * y;
    return y;
  }

  reset(): void {
    this.z1 = 0;
    this.z2 = 0;
  }
}

function makeBandpassCoeffs(centerHz: number, q: number, sampleRate: number): BiquadCoeffs {
  const clampedFreq = Math.max(10, Math.min(sampleRate * 0.45, centerHz));
  const w0 = (2 * Math.PI * clampedFreq) / sampleRate;
  const alpha = Math.sin(w0) / (2 * Math.max(0.1, q));
  const cosW0 = Math.cos(w0);
  const a0 = 1 + alpha;
  return {
    b0: alpha / a0,
    b1: 0,
    b2: -alpha / a0,
    a1: (-2 * cosW0) / a0,
    a2: (1 - alpha) / a0,
  };
}

/**
 * ITU-R BS.1770-4 Stage 1 (pre-filter shelf) & Stage 2 (RLB high-pass)
 * generalized cleanly for any sample rate (matches standard 48 kHz constants).
 */
function makeKWeightStage1Coeffs(sampleRate: number): BiquadCoeffs {
  const db = 3.999843853973347;
  const f0 = 1681.974450955533;
  const Q = 0.7071752369554196;
  const K = Math.tan((Math.PI * Math.min(f0, sampleRate * 0.45)) / sampleRate);
  const Vh = Math.pow(10, db / 20);
  const Vb = Math.pow(Vh, 0.4996667741545416);
  const a0 = 1 + K / Q + K * K;
  return {
    b0: (Vh + (Vb * K) / Q + K * K) / a0,
    b1: (2 * (K * K - Vh)) / a0,
    b2: (Vh - (Vb * K) / Q + K * K) / a0,
    a1: (2 * (K * K - 1)) / a0,
    a2: (1 - K / Q + K * K) / a0,
  };
}

function makeKWeightStage2Coeffs(sampleRate: number): BiquadCoeffs {
  const f0 = 38.13547087602444;
  const Q = 0.5003270373238773;
  const K = Math.tan((Math.PI * Math.min(f0, sampleRate * 0.45)) / sampleRate);
  const a0 = 1 + K / Q + K * K;
  return {
    b0: 1 / a0,
    b1: -2 / a0,
    b2: 1 / a0,
    a1: (2 * (K * K - 1)) / a0,
    a2: (1 - K / Q + K * K) / a0,
  };
}

/**
 * 4-phase 8-tap windowed-sinc polyphase interpolation table for 4x oversampled True Peak.
 * Phase 0 is exact sample identity; phases 1..3 interpolate at +0.25, +0.50, +0.75 samples.
 */
function build4xTruePeakPhases(): Float64Array[] {
  const taps = 8;
  const half = taps / 2 - 1; // 3
  const phases: Float64Array[] = [];
  for (let p = 0; p < 4; p++) {
    const coeffs = new Float64Array(taps);
    if (p === 0) {
      coeffs[half] = 1;
      phases.push(coeffs);
      continue;
    }
    const frac = p / 4;
    let sum = 0;
    for (let k = 0; k < taps; k++) {
      const n = k - half;
      const x = frac - n;
      const sinc = Math.abs(x) < 1e-8 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
      const win = 0.54 - 0.46 * Math.cos((2 * Math.PI * (k + 0.5)) / taps);
      const val = sinc * win;
      coeffs[k] = val;
      sum += val;
    }
    for (let k = 0; k < taps; k++) {
      coeffs[k] = coeffs[k]! / sum;
    }
    phases.push(coeffs);
  }
  return phases;
}

const TRUE_PEAK_PHASES = build4xTruePeakPhases();

export function computeTruePeakDbfs(channels: readonly Float32Array[]): number {
  let maxPeak = 0;
  for (const ch of channels) {
    const len = ch.length;
    for (let i = 0; i < len; i++) {
      const absSample = Math.abs(ch[i]!);
      if (absSample > maxPeak) maxPeak = absSample;
      if (i >= 3 && i + 4 < len) {
        for (let p = 1; p < 4; p++) {
          const coeffs = TRUE_PEAK_PHASES[p]!;
          let acc = 0;
          for (let k = 0; k < 8; k++) {
            acc += ch[i - 3 + k]! * coeffs[k]!;
          }
          const absInterp = Math.abs(acc);
          if (absInterp > maxPeak) maxPeak = absInterp;
        }
      }
    }
  }
  if (maxPeak <= 1e-9) return -120;
  return Number((20 * Math.log10(maxPeak)).toFixed(2));
}

/**
 * ITU-R BS.1770-4 K-weighted Integrated LUFS measurement across arbitrary sample rate & channels.
 */
export function computeIntegratedLufs(
  channels: readonly Float32Array[],
  sampleRate: number,
): number {
  if (channels.length === 0 || channels[0]!.length === 0 || sampleRate <= 0) {
    return -70;
  }

  const numSamples = channels[0]!.length;
  const blockSamples = Math.max(1, Math.round(sampleRate * 0.4));
  const hopSamples = Math.max(1, Math.round(sampleRate * 0.1));

  if (numSamples < blockSamples) {
    // Fallback for very short clips (< 400 ms): ungated K-weighted RMS
    let sumPower = 0;
    const s1Coeffs = makeKWeightStage1Coeffs(sampleRate);
    const s2Coeffs = makeKWeightStage2Coeffs(sampleRate);
    for (let c = 0; c < channels.length; c++) {
      const ch = channels[c]!;
      const f1 = new BiquadFilter(s1Coeffs);
      const f2 = new BiquadFilter(s2Coeffs);
      let chSq = 0;
      for (let i = 0; i < ch.length; i++) {
        const kw = f2.processSample(f1.processSample(ch[i]!));
        chSq += kw * kw;
      }
      const weight = c >= 3 && c <= 4 ? 1.41 : 1.0;
      sumPower += weight * (chSq / ch.length);
    }
    if (sumPower <= 1e-12) return -70;
    return Number(Math.max(-70, -0.691 + 10 * Math.log10(sumPower)).toFixed(2));
  }

  const s1Coeffs = makeKWeightStage1Coeffs(sampleRate);
  const s2Coeffs = makeKWeightStage2Coeffs(sampleRate);

  const numHops = Math.floor((numSamples - blockSamples) / hopSamples) + 1;
  const hopMeanSqPerCh: Float64Array[] = [];

  for (let c = 0; c < channels.length; c++) {
    const ch = channels[c]!;
    const f1 = new BiquadFilter(s1Coeffs);
    const f2 = new BiquadFilter(s2Coeffs);
    // Compute 100 ms sub-window energy prefix sums to evaluate 400 ms blocks in O(N)
    const subCount = Math.floor(numSamples / hopSamples);
    const subSq = new Float64Array(subCount);
    for (let s = 0; s < subCount; s++) {
      const start = s * hopSamples;
      const end = start + hopSamples;
      let acc = 0;
      for (let i = start; i < end; i++) {
        const kw = f2.processSample(f1.processSample(ch[i]!));
        acc += kw * kw;
      }
      subSq[s] = acc / hopSamples;
    }
    hopMeanSqPerCh.push(subSq);
  }

  const blockLoudness: number[] = [];
  const blockPower: number[] = [];
  const subPerBlock = Math.max(1, Math.round(blockSamples / hopSamples));
  const maxStartSub = Math.min(numHops, (hopMeanSqPerCh[0]?.length ?? 0) - subPerBlock + 1);

  for (let b = 0; b < maxStartSub; b++) {
    let weightedSum = 0;
    for (let c = 0; c < hopMeanSqPerCh.length; c++) {
      const subSq = hopMeanSqPerCh[c]!;
      let fourSubAvg = 0;
      for (let k = 0; k < subPerBlock; k++) {
        fourSubAvg += subSq[b + k]!;
      }
      fourSubAvg /= subPerBlock;
      const weight = c >= 3 && c <= 4 ? 1.41 : 1.0;
      weightedSum += weight * fourSubAvg;
    }
    if (weightedSum > 1e-12) {
      const l = -0.691 + 10 * Math.log10(weightedSum);
      blockLoudness.push(l);
      blockPower.push(weightedSum);
    }
  }

  // Absolute gate at -70 LUFS
  let absSum = 0;
  let absCount = 0;
  for (let i = 0; i < blockLoudness.length; i++) {
    if (blockLoudness[i]! > -70) {
      absSum += blockPower[i]!;
      absCount++;
    }
  }
  if (absCount === 0) return -70;

  const absMeanPower = absSum / absCount;
  const relThreshold = -0.691 + 10 * Math.log10(absMeanPower) - 10;

  // Relative gate at -10 LU below ungated loudness
  let relSum = 0;
  let relCount = 0;
  for (let i = 0; i < blockLoudness.length; i++) {
    if (blockLoudness[i]! > -70 && blockLoudness[i]! > relThreshold) {
      relSum += blockPower[i]!;
      relCount++;
    }
  }
  if (relCount === 0) return -70;

  const finalLoudness = -0.691 + 10 * Math.log10(relSum / relCount);
  return Number(Math.max(-70, Math.min(0, finalLoudness)).toFixed(2));
}

/**
 * In-place iterative Radix-2 Cooley-Tukey FFT (length must be power of 2).
 */
function fftRadix2(re: Float32Array, im: Float32Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    while (j & bit) {
      j ^= bit;
      bit >>= 1;
    }
    j ^= bit;
    if (i < j) {
      const tr = re[i]!;
      re[i] = re[j]!;
      re[j] = tr;
      const ti = im[i]!;
      im[i] = im[j]!;
      im[j] = ti;
    }
  }

  for (let len = 2; len <= n; len <<= 1) {
    const halfLen = len >> 1;
    const angle = (-2 * Math.PI) / len;
    const wStepRe = Math.cos(angle);
    const wStepIm = Math.sin(angle);
    for (let i = 0; i < n; i += len) {
      let wRe = 1;
      let wIm = 0;
      for (let j = 0; j < halfLen; j++) {
        const evenIdx = i + j;
        const oddIdx = evenIdx + halfLen;
        const oRe = re[oddIdx]!;
        const oIm = im[oddIdx]!;
        const tRe = oRe * wRe - oIm * wIm;
        const tIm = oRe * wIm + oIm * wRe;
        re[oddIdx] = re[evenIdx]! - tRe;
        im[oddIdx] = im[evenIdx]! - tIm;
        re[evenIdx] = re[evenIdx]! + tRe;
        im[evenIdx] = im[evenIdx]! + tIm;
        const nextRe = wRe * wStepRe - wIm * wStepIm;
        wIm = wRe * wStepIm + wIm * wStepRe;
        wRe = nextRe;
      }
    }
  }
}

export function computeWaveformBuckets(
  mono: Float32Array,
  bucketCount: number = WAVEFORM_BUCKET_COUNT,
): MvWaveformBucket[] {
  const count = Math.max(1, Math.floor(bucketCount));
  const out: MvWaveformBucket[] = new Array(count);
  const total = mono.length;
  if (total === 0) {
    for (let b = 0; b < count; b++) out[b] = { min: 0, max: 0 };
    return out;
  }

  for (let b = 0; b < count; b++) {
    const start = Math.floor((b * total) / count);
    const end = Math.max(start + 1, Math.floor(((b + 1) * total) / count));
    let min = 1;
    let max = -1;
    for (let i = start; i < end && i < total; i++) {
      const s = mono[i]!;
      if (s < min) min = s;
      if (s > max) max = s;
    }
    if (min > max) {
      min = 0;
      max = 0;
    }
    out[b] = {
      min: Math.max(-1, Math.min(1, Number(min.toFixed(4)))),
      max: Math.max(-1, Math.min(1, Number(max.toFixed(4)))),
    };
  }
  return out;
}

/**
 * Hip-Hop onset autocorrelation BPM detector (70–165 BPM) with half-time/double-time disambiguation.
 */
export function detectHipHopBpm(
  mono: Float32Array,
  sampleRate: number,
): { bpm: number; confidence: number } {
  if (mono.length < sampleRate * 2 || sampleRate <= 0) {
    return { bpm: 92, confidence: 0 };
  }

  // Analyze up to 90 seconds for fast deterministic tempo lock
  const maxSamples = Math.min(mono.length, Math.round(sampleRate * 90));
  const onsetRate = 100; // 100 Hz onset resolution (10 ms)
  const hop = Math.max(1, Math.round(sampleRate / onsetRate));
  const envLen = Math.floor(maxSamples / hop);
  if (envLen < 300) {
    return { bpm: 92, confidence: 0 };
  }

  // Sub/punch emphasized low-pass onset flux
  const lowA = new BiquadFilter(makeBandpassCoeffs(65, 0.75, sampleRate));
  const punchA = new BiquadFilter(makeBandpassCoeffs(120, 1.0, sampleRate));
  const rawEnergy = new Float32Array(envLen);

  for (let f = 0; f < envLen; f++) {
    const start = f * hop;
    const end = start + hop;
    let sumSq = 0;
    for (let i = start; i < end; i++) {
      const s = mono[i]!;
      const lo = lowA.processSample(s);
      const pu = punchA.processSample(s);
      const weighted = lo * 1.15 + pu * 0.9 + s * 0.35;
      sumSq += weighted * weighted;
    }
    rawEnergy[f] = Math.sqrt(sumSq / hop);
  }

  // Half-wave rectified positive onset flux minus short moving average
  const flux = new Float32Array(envLen);
  const avgWin = 20; // 200 ms local baseline
  for (let i = 1; i < envLen; i++) {
    const start = Math.max(0, i - avgWin);
    let mean = 0;
    for (let k = start; k < i; k++) mean += rawEnergy[k]!;
    mean /= Math.max(1, i - start);
    const diff = rawEnergy[i]! - Math.max(rawEnergy[i - 1]!, mean * 0.92);
    flux[i] = diff > 0 ? diff : 0;
  }

  let zeroEnergy = 0;
  for (let i = 0; i < envLen; i++) zeroEnergy += flux[i]! * flux[i]!;
  if (zeroEnergy <= 1e-10) {
    return { bpm: 92, confidence: 0 };
  }

  const scoreForBpm = (bpm: number): number => {
    const lag = (60 * onsetRate) / bpm;
    const lagFloor = Math.floor(lag);
    const frac = lag - lagFloor;
    const limit = envLen - lagFloor - 2;
    if (limit <= 20) return 0;
    let acc = 0;
    let normA = 0;
    let normB = 0;
    for (let i = 0; i < limit; i++) {
      const a = flux[i]!;
      const b = flux[i + lagFloor]! * (1 - frac) + flux[i + lagFloor + 1]! * frac;
      acc += a * b;
      normA += a * a;
      normB += b * b;
    }
    const denom = Math.sqrt(normA * normB);
    return denom > 1e-9 ? acc / denom : 0;
  };

  const scores = new Map<number, number>();
  let bestBpm = 90;
  let bestScore = -1;

  for (let bpm = 70; bpm <= 165; bpm++) {
    const s = scoreForBpm(bpm);
    scores.set(bpm, s);
    if (s > bestScore) {
      bestScore = s;
      bestBpm = bpm;
    }
  }

  // Resolve half-time / double-time ambiguity cleanly
  if (bestBpm <= 82 && bestBpm * 2 <= 165) {
    const doubleBpm = bestBpm * 2;
    const doubleScore = scores.get(doubleBpm) ?? scoreForBpm(doubleBpm);
    if (doubleScore >= bestScore * 0.88) {
      bestBpm = doubleBpm;
      bestScore = doubleScore;
    }
  } else if (bestBpm >= 148) {
    const halfBpm = Math.round(bestBpm / 2);
    if (halfBpm >= 70) {
      const halfScore = scores.get(halfBpm) ?? scoreForBpm(halfBpm);
      if (halfScore > bestScore * 1.06) {
        bestBpm = halfBpm;
        bestScore = halfScore;
      }
    }
  }

  // Refine +-0.5 BPM around best integer peak
  let refinedBpm = bestBpm;
  let refinedScore = bestScore;
  for (let delta = -0.5; delta <= 0.5; delta += 0.25) {
    const candidate = bestBpm + delta;
    if (candidate < 70 || candidate > 165) continue;
    const s = scoreForBpm(candidate);
    if (s > refinedScore) {
      refinedScore = s;
      refinedBpm = candidate;
    }
  }

  return {
    bpm: Math.round(refinedBpm),
    confidence: Number(Math.max(0, Math.min(1, refinedScore)).toFixed(3)),
  };
}

/**
 * Pure deterministic PCM audio analyzer (works in browser & Node tests without Web Audio DOM).
 */
export function analyzePcmAudio(
  input: { sampleRate: number; channels: readonly Float32Array[] },
  opts?: { fps?: number; onProgress?: (percent: number) => void },
): MvAudioAnalysis {
  const sampleRate = Math.max(8000, input.sampleRate || 48_000);
  const fps = Math.max(15, Math.min(60, opts?.fps ?? DEFAULT_ANALYSIS_FPS));
  const channels = input.channels.filter((c) => c && c.length > 0);
  const numSamples = channels[0]?.length ?? 0;

  if (channels.length === 0 || numSamples === 0) {
    return {
      sampleRate,
      channels: 0,
      durationSec: 0,
      fps,
      totalFrames: 0,
      frames: [],
      bpm: 90,
      bpmConfidence: 0,
      integratedLufs: -70,
      truePeakDbfs: -120,
      gainDbForMinus14: 0,
      isClipping: false,
      isTooQuiet: true,
      needsNormalization: true,
      waveformPeaks: computeWaveformBuckets(new Float32Array(0), WAVEFORM_BUCKET_COUNT),
    };
  }

  // Build mono mixdown for DSP envelopes, FFT bars, BPM, and waveform peaks
  const mono = new Float32Array(numSamples);
  const chCount = channels.length;
  for (let i = 0; i < numSamples; i++) {
    let sum = 0;
    for (let c = 0; c < chCount; c++) {
      sum += channels[c]![i] ?? 0;
    }
    mono[i] = sum / chCount;
  }

  opts?.onProgress?.(10);

  const durationSec = numSamples / sampleRate;
  const totalFrames = Math.max(1, Math.ceil(durationSec * fps));
  const hopSamples = sampleRate / fps;

  // 4-band Hip-Hop cascaded biquad filters (4th-order separation)
  const sub1 = new BiquadFilter(makeBandpassCoeffs(36.1, 0.85, sampleRate));
  const sub2 = new BiquadFilter(makeBandpassCoeffs(46, 0.9, sampleRate));
  const punch1 = new BiquadFilter(makeBandpassCoeffs(93.7, 1.3, sampleRate));
  const punch2 = new BiquadFilter(makeBandpassCoeffs(98, 1.3, sampleRate));
  const vocal1 = new BiquadFilter(makeBandpassCoeffs(1949, 0.72, sampleRate));
  const vocal2 = new BiquadFilter(makeBandpassCoeffs(2100, 0.75, sampleRate));
  const hihat1 = new BiquadFilter(makeBandpassCoeffs(9165, 1.15, sampleRate));
  const hihat2 = new BiquadFilter(makeBandpassCoeffs(9500, 1.15, sampleRate));

  const subArr = new Float32Array(numSamples);
  const punchArr = new Float32Array(numSamples);
  const vocalArr = new Float32Array(numSamples);
  const hihatArr = new Float32Array(numSamples);

  for (let i = 0; i < numSamples; i++) {
    const x = mono[i]!;
    subArr[i] = sub2.processSample(sub1.processSample(x));
    punchArr[i] = punch2.processSample(punch1.processSample(x));
    vocalArr[i] = vocal2.processSample(vocal1.processSample(x));
    hihatArr[i] = hihat2.processSample(hihat1.processSample(x));
  }

  opts?.onProgress?.(35);

  // Precompute 1024-pt Hann window & 64 log-spaced visualizer bin ranges
  const fftSize = 1024;
  const hann = new Float32Array(fftSize);
  for (let i = 0; i < fftSize; i++) {
    hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (fftSize - 1)));
  }

  const maxBarFreq = Math.min(16_000, sampleRate * 0.45);
  const minBarFreq = 30;
  const barBinRanges: Array<[number, number]> = [];
  for (let b = 0; b < VISUALIZER_BAR_COUNT; b++) {
    const f0 = minBarFreq * Math.pow(maxBarFreq / minBarFreq, b / VISUALIZER_BAR_COUNT);
    const f1 = minBarFreq * Math.pow(maxBarFreq / minBarFreq, (b + 1) / VISUALIZER_BAR_COUNT);
    const binStart = Math.max(1, Math.floor((f0 * fftSize) / sampleRate));
    const binEnd = Math.max(binStart, Math.min(fftSize / 2 - 1, Math.ceil((f1 * fftSize) / sampleRate)));
    barBinRanges.push([binStart, binEnd]);
  }

  const re = new Float32Array(fftSize);
  const im = new Float32Array(fftSize);
  const prevBars = new Float32Array(VISUALIZER_BAR_COUNT);
  const frames: MvFrameEnergy[] = new Array(totalFrames);

  const shapeBand = (rmsVal: number) =>
    Number(Math.max(0, Math.min(1, 1 - Math.exp(-rmsVal * 3.1))).toFixed(4));

  for (let f = 0; f < totalFrames; f++) {
    const startSample = Math.floor(f * hopSamples);
    const endSample = Math.min(numSamples, Math.max(startSample + 1, Math.floor((f + 1) * hopSamples)));
    const span = endSample - startSample;

    let subSq = 0;
    let punchSq = 0;
    let vocalSq = 0;
    let hihatSq = 0;
    let rmsSq = 0;
    for (let i = startSample; i < endSample; i++) {
      const s = subArr[i]!;
      const p = punchArr[i]!;
      const v = vocalArr[i]!;
      const h = hihatArr[i]!;
      const m = mono[i]!;
      subSq += s * s;
      punchSq += p * p;
      vocalSq += v * v;
      hihatSq += h * h;
      rmsSq += m * m;
    }

    const center = Math.floor((startSample + endSample) / 2);
    const fftOffset = center - fftSize / 2;
    for (let i = 0; i < fftSize; i++) {
      const idx = fftOffset + i;
      re[i] = idx >= 0 && idx < numSamples ? mono[idx]! * hann[i]! : 0;
      im[i] = 0;
    }
    fftRadix2(re, im);

    const bars = new Array<number>(VISUALIZER_BAR_COUNT);
    for (let b = 0; b < VISUALIZER_BAR_COUNT; b++) {
      const [binStart, binEnd] = barBinRanges[b]!;
      let peakMag = 0;
      for (let bin = binStart; bin <= binEnd; bin++) {
        const mag = Math.hypot(re[bin]!, im[bin]!) / (fftSize * 0.25);
        if (mag > peakMag) peakMag = mag;
      }
      const tilt = 1 + (b / VISUALIZER_BAR_COUNT) * 0.7;
      const target = Math.min(1, Math.pow(Math.min(1, peakMag * tilt * 1.45), 0.72));
      const smoothed =
        target >= prevBars[b]!
          ? prevBars[b]! * 0.22 + target * 0.78
          : prevBars[b]! * 0.56 + target * 0.44;
      prevBars[b] = smoothed;
      bars[b] = Number(smoothed.toFixed(3));
    }

    frames[f] = {
      sub808: shapeBand(Math.sqrt(subSq / span)),
      punch: shapeBand(Math.sqrt(punchSq / span)),
      vocal: shapeBand(Math.sqrt(vocalSq / span)),
      hihat: shapeBand(Math.sqrt(hihatSq / span)),
      rms: shapeBand(Math.sqrt(rmsSq / span)),
      bars,
    };
  }

  opts?.onProgress?.(65);

  const { bpm, confidence } = detectHipHopBpm(mono, sampleRate);
  opts?.onProgress?.(80);

  const integratedLufs = computeIntegratedLufs(channels, sampleRate);
  const truePeakDbfs = computeTruePeakDbfs(channels);
  opts?.onProgress?.(92);

  const isClipping = truePeakDbfs > -0.5;
  const isTooQuiet = integratedLufs < -16;
  const rawGainDb = -14 - integratedLufs;
  const gainDbForMinus14 = Number(Math.max(-18, Math.min(18, rawGainDb)).toFixed(2));
  const needsNormalization =
    isClipping || isTooQuiet || Math.abs(integratedLufs - -14) > 1.5;

  const waveformPeaks = computeWaveformBuckets(mono, WAVEFORM_BUCKET_COUNT);
  opts?.onProgress?.(100);

  return {
    sampleRate,
    channels: chCount,
    durationSec: Number(durationSec.toFixed(3)),
    fps,
    totalFrames,
    frames,
    bpm,
    bpmConfidence: confidence,
    integratedLufs,
    truePeakDbfs,
    gainDbForMinus14,
    isClipping,
    isTooQuiet,
    needsNormalization,
    waveformPeaks,
  };
}

/**
 * Decodes an uploaded browser audio file (MP3/WAV/M4A/OGG/FLAC) into an AudioBuffer
 * entirely inside the browser ($0 server upload).
 */
export async function decodeAudioFileToBuffer(file: Blob): Promise<AudioBuffer> {
  if (typeof window === "undefined") {
    throw new Error("AudioContext decoding is only available in the browser.");
  }
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) {
    throw new Error("Web Audio API is not supported in this browser.");
  }
  const ctx = new Ctor();
  try {
    const arrayBuffer = await file.arrayBuffer();
    return await ctx.decodeAudioData(arrayBuffer);
  } finally {
    await ctx.close().catch(() => undefined);
  }
}

export function extractChannelsFromAudioBuffer(audioBuffer: AudioBuffer): {
  sampleRate: number;
  channels: Float32Array[];
} {
  const channels: Float32Array[] = [];
  for (let c = 0; c < audioBuffer.numberOfChannels; c++) {
    channels.push(audioBuffer.getChannelData(c));
  }
  return {
    sampleRate: audioBuffer.sampleRate,
    channels,
  };
}
