import { ArrayBufferTarget, Muxer } from "mp4-muxer";

export const GEMINI_TARGET_SAMPLE_RATE = 16_000;
export const MAX_COMPRESSED_AUDIO_BYTES = 1_150_000; // < 1.2 MB raw (~1.5 MB base64)
export const MAX_SINGLE_WAV_SECONDS = 34; // 34s @ 16kHz 16-bit mono = ~1.088 MB

export interface CompressedAudioSegment {
  index: number;
  startOffsetSec: number;
  durationSec: number;
  mimeType: string;
  byteLength: number;
  base64: string;
}

export interface CompressedAudioResult {
  strategy: "wav-16k" | "aac-24k-mp4" | "wav-16k-chunked";
  sampleRate: number;
  totalDurationSec: number;
  totalBytes: number;
  segments: CompressedAudioSegment[];
}

export function arrayBufferToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
  }
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export function base64ByteLength(b64: string): number {
  const clean = b64.replace(/\s+/g, "");
  if (!clean) return 0;
  const padding = clean.endsWith("==") ? 2 : clean.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((clean.length * 3) / 4) - padding);
}

/**
 * Encodes mono Float32Array samples into a compact 16-bit PCM RIFF/WAV byte buffer.
 */
export function encodePcm16MonoWav(
  samples: Float32Array,
  sampleRate: number = GEMINI_TARGET_SAMPLE_RATE,
): Uint8Array {
  const numSamples = samples.length;
  const dataSize = numSamples * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) {
      view.setUint8(offset + i, s.charCodeAt(i));
    }
  };

  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true); // PCM fmt chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // Byte rate
  view.setUint16(32, 2, true); // Block align
  view.setUint16(34, 16, true); // Bits per sample
  writeStr(36, "data");
  view.setUint32(40, dataSize, true);

  let pos = 44;
  for (let i = 0; i < numSamples; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]!));
    view.setInt16(pos, s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff), true);
    pos += 2;
  }

  return new Uint8Array(buffer);
}

/**
 * Deterministic linear mono resampler (works both in Node tests and fallback environments).
 */
export function resampleMonoLinear(
  samples: Float32Array,
  srcSampleRate: number,
  targetSampleRate: number = GEMINI_TARGET_SAMPLE_RATE,
): Float32Array {
  if (samples.length === 0 || srcSampleRate <= 0) return new Float32Array(0);
  if (srcSampleRate === targetSampleRate) return new Float32Array(samples);
  const ratio = srcSampleRate / targetSampleRate;
  const outLength = Math.max(1, Math.ceil(samples.length / ratio));
  const out = new Float32Array(outLength);
  for (let i = 0; i < outLength; i++) {
    const srcPos = i * ratio;
    const i0 = Math.floor(srcPos);
    const i1 = Math.min(samples.length - 1, i0 + 1);
    const frac = srcPos - i0;
    out[i] = samples[i0]! * (1 - frac) + samples[i1]! * frac;
  }
  return out;
}

/**
 * Splits mono 16kHz PCM samples into WAV segments guaranteed to fit under `maxBytes` (< 1.2 MB).
 */
export function chunkMonoSamplesToWavSegments(
  mono16k: Float32Array,
  sampleRate: number = GEMINI_TARGET_SAMPLE_RATE,
  maxBytes: number = MAX_COMPRESSED_AUDIO_BYTES,
): CompressedAudioSegment[] {
  const maxSamplesPerChunk = Math.max(
    sampleRate * 5,
    Math.floor((Math.max(4096, maxBytes) - 44) / 2),
  );
  const segments: CompressedAudioSegment[] = [];
  if (mono16k.length === 0) return segments;

  let index = 0;
  for (let offset = 0; offset < mono16k.length; offset += maxSamplesPerChunk) {
    const end = Math.min(mono16k.length, offset + maxSamplesPerChunk);
    const slice = mono16k.subarray(offset, end);
    const wavBytes = encodePcm16MonoWav(slice, sampleRate);
    segments.push({
      index,
      startOffsetSec: Number((offset / sampleRate).toFixed(3)),
      durationSec: Number((slice.length / sampleRate).toFixed(3)),
      mimeType: "audio/wav",
      byteLength: wavBytes.byteLength,
      base64: arrayBufferToBase64(wavBytes),
    });
    index++;
  }
  return segments;
}

/**
 * Resamples a browser AudioBuffer to 16 kHz mono via OfflineAudioContext(1, Math.ceil(duration * 16000), 16000).
 */
export async function resampleAudioBufferTo16kHzMono(
  audioBuffer: AudioBuffer,
): Promise<Float32Array> {
  const durationSec = Math.max(0.1, audioBuffer.duration);
  const targetLength = Math.max(1, Math.ceil(durationSec * GEMINI_TARGET_SAMPLE_RATE));

  if (typeof OfflineAudioContext === "function") {
    const offline = new OfflineAudioContext(1, targetLength, GEMINI_TARGET_SAMPLE_RATE);
    const src = offline.createBufferSource();
    src.buffer = audioBuffer;
    src.connect(offline.destination);
    src.start(0);
    const rendered = await offline.startRendering();
    return new Float32Array(rendered.getChannelData(0));
  }

  // Fallback mono mixdown + linear resample
  const chCount = Math.max(1, audioBuffer.numberOfChannels);
  const mono = new Float32Array(audioBuffer.length);
  for (let c = 0; c < chCount; c++) {
    const ch = audioBuffer.getChannelData(c);
    for (let i = 0; i < mono.length; i++) {
      mono[i] = mono[i]! + ch[i]! / chCount;
    }
  }
  return resampleMonoLinear(mono, audioBuffer.sampleRate, GEMINI_TARGET_SAMPLE_RATE);
}

/**
 * Encodes 16kHz mono samples into compact ~24kbps mono audio/mp4 (AAC) using WebCodecs + mp4-muxer
 * so even a 4-minute song stays < 900 KB and encodes faster than real time.
 */
export async function encodeMono16kAacMp4(
  mono16k: Float32Array,
  sampleRate16k: number,
  opts?: { signal?: AbortSignal; onProgress?: (percent: number) => void },
): Promise<Uint8Array | null> {
  if (typeof AudioEncoder !== "function" || typeof AudioData !== "function") {
    return null;
  }

  // Try native 16kHz AAC first; some platforms require 22050 or 44100 Hz for AAC-LC
  const candidateRates = [16_000, 22_050, 24_000, 44_100];
  let chosenCfg: AudioEncoderConfig | null = null;
  for (const sr of candidateRates) {
    try {
      const cfg: AudioEncoderConfig = {
        codec: "mp4a.40.2",
        sampleRate: sr,
        numberOfChannels: 1,
        bitrate: 24_000,
      };
      const support = await AudioEncoder.isConfigSupported(cfg);
      if (support.supported) {
        chosenCfg = cfg;
        break;
      }
    } catch {
      // try next sample rate
    }
  }
  if (!chosenCfg) return null;

  const targetSamples =
    chosenCfg.sampleRate === sampleRate16k
      ? mono16k
      : resampleMonoLinear(mono16k, sampleRate16k, chosenCfg.sampleRate);

  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    audio: {
      codec: "aac",
      numberOfChannels: 1,
      sampleRate: chosenCfg.sampleRate,
    },
    fastStart: "in-memory",
  });

  let encodeError: Error | null = null;
  const encoder = new AudioEncoder({
    output: (chunk, meta) => muxer.addAudioChunk(chunk, meta),
    error: (err) => {
      encodeError = err instanceof Error ? err : new Error(String(err));
    },
  });

  const abortEncoder = () => {
    try {
      if (encoder.state !== "closed") encoder.close();
    } catch { /* already closed */ }
  };
  opts?.signal?.addEventListener("abort", abortEncoder, { once: true });

  try {
    if (opts?.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    encoder.configure(chosenCfg);
    const frameChunk = 4096;
    for (let offset = 0; offset < targetSamples.length; offset += frameChunk) {
      if (opts?.signal?.aborted) throw new DOMException("Aborted", "AbortError");
      if (encodeError) throw encodeError;
      opts?.onProgress?.(Math.min(99, Math.round((offset / Math.max(1, targetSamples.length)) * 100)));
      const slice = new Float32Array(
        targetSamples.subarray(offset, Math.min(targetSamples.length, offset + frameChunk)),
      );
      const audioData = new AudioData({
        format: "f32-planar",
        sampleRate: chosenCfg.sampleRate,
        numberOfFrames: slice.length,
        numberOfChannels: 1,
        timestamp: Math.round((offset / chosenCfg.sampleRate) * 1_000_000),
        data: slice,
      });
      encoder.encode(audioData);
      audioData.close();
      while (encoder.encodeQueueSize > 16) {
        if (opts?.signal?.aborted) throw new DOMException("Aborted", "AbortError");
        await new Promise((r) => setTimeout(r, 2));
      }
      if (offset % (frameChunk * 64) === 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
    }
    await encoder.flush();
    if (opts?.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    if (encodeError) throw encodeError;
    muxer.finalize();
    return new Uint8Array(target.buffer);
  } catch (err) {
    if (opts?.signal?.aborted || (err instanceof Error && err.name === "AbortError")) throw err;
    return null;
  } finally {
    opts?.signal?.removeEventListener("abort", abortEncoder);
    try {
      if (encoder.state !== "closed") encoder.close();
    } catch {
      // ignore
    }
  }
}

/**
 * Compresses decoded AudioBuffer to 16kHz mono under 1.2 MB per payload for Gemini multimodal upload.
 */
export async function compressAudioForGemini(
  audioBuffer: AudioBuffer,
): Promise<CompressedAudioResult> {
  const mono16k = await resampleAudioBufferTo16kHzMono(audioBuffer);
  const totalDurationSec = Number((mono16k.length / GEMINI_TARGET_SAMPLE_RATE).toFixed(3));

  // Short clips fit natively in a single compact 16kHz mono WAV (< 1.15 MB)
  if (mono16k.length * 2 + 44 <= MAX_COMPRESSED_AUDIO_BYTES) {
    const wavBytes = encodePcm16MonoWav(mono16k, GEMINI_TARGET_SAMPLE_RATE);
    return {
      strategy: "wav-16k",
      sampleRate: GEMINI_TARGET_SAMPLE_RATE,
      totalDurationSec,
      totalBytes: wavBytes.byteLength,
      segments: [
        {
          index: 0,
          startOffsetSec: 0,
          durationSec: totalDurationSec,
          mimeType: "audio/wav",
          byteLength: wavBytes.byteLength,
          base64: arrayBufferToBase64(wavBytes),
        },
      ],
    };
  }

  // Longer tracks (e.g., 4-minute Hip-Hop track): fast WebCodecs 24 kbps mono AAC-MP4 (< 900 KB)
  const aacBytes = await encodeMono16kAacMp4(mono16k, GEMINI_TARGET_SAMPLE_RATE);
  if (aacBytes && aacBytes.byteLength > 0 && aacBytes.byteLength <= MAX_COMPRESSED_AUDIO_BYTES) {
    return {
      strategy: "aac-24k-mp4",
      sampleRate: GEMINI_TARGET_SAMPLE_RATE,
      totalDurationSec,
      totalBytes: aacBytes.byteLength,
      segments: [
        {
          index: 0,
          startOffsetSec: 0,
          durationSec: totalDurationSec,
          mimeType: "audio/mp4",
          byteLength: aacBytes.byteLength,
          base64: arrayBufferToBase64(aacBytes),
        },
      ],
    };
  }

  // Universal fallback: split 16kHz mono WAV into < 1.15 MB chunks so payloads stay well under Vercel 4.5 MB
  const segments = chunkMonoSamplesToWavSegments(
    mono16k,
    GEMINI_TARGET_SAMPLE_RATE,
    MAX_COMPRESSED_AUDIO_BYTES,
  );
  const totalBytes = segments.reduce((sum, s) => sum + s.byteLength, 0);
  return {
    strategy: "wav-16k-chunked",
    sampleRate: GEMINI_TARGET_SAMPLE_RATE,
    totalDurationSec,
    totalBytes,
    segments,
  };
}
