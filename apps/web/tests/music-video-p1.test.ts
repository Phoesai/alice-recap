import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import en from "@alice/core/i18n/en.json";
import my from "@alice/core/i18n/my.json";
import { MusicVideoStudio } from "../components/MusicVideoStudio";
import {
  analyzePcmAudio,
  computeIntegratedLufs,
  computeTruePeakDbfs,
  computeWaveformBuckets,
  detectHipHopBpm,
  WAVEFORM_BUCKET_COUNT,
} from "../lib/mv-audio-dsp";
import {
  applyParsedMetadata,
  cleanFilename,
  createInitialTrackMeta,
  MAX_AUDIO_FILE_BYTES,
  replaceBlobUrl,
  updateTrackMetaField,
  validateAudioFile,
} from "../lib/mv-metadata";
import { buildCoverPrompt, getMvMoodById, MV_MOODS } from "../lib/mv-moods";
import { applySoftLimitedGain } from "../lib/mv-mp4-exporter";
import {
  computeRenderLayout,
  createDefaultRenderConfig,
  drawMusicVideoFrame,
  parseMvLyricsText,
} from "../lib/mv-renderer";
import { MV_DIMENSIONS } from "../lib/mv-types";

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function makeSine(sampleRate: number, durationSec: number, freqHz: number, amp = 0.7): Float32Array {
  const len = Math.round(sampleRate * durationSec);
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = amp * Math.sin((2 * Math.PI * freqHz * i) / sampleRate);
  }
  return out;
}

function makeBeatImpulseTrain(
  sampleRate: number,
  durationSec: number,
  bpm: number,
): Float32Array {
  const len = Math.round(sampleRate * durationSec);
  const out = new Float32Array(len);
  const beatSamples = (60 * sampleRate) / bpm;
  for (let beat = 0; beat * beatSamples < len; beat++) {
    const start = Math.round(beat * beatSamples);
    // 60 Hz 808 kick transient decaying over 80 ms
    const hitLen = Math.min(len - start, Math.round(sampleRate * 0.08));
    for (let k = 0; k < hitLen; k++) {
      const env = Math.exp((-k / sampleRate) * 42);
      out[start + k] = 0.85 * env * Math.sin((2 * Math.PI * 62 * k) / sampleRate);
    }
  }
  return out;
}

function createMockCanvasContext() {
  const drawnTexts: string[] = [];
  const calls: string[] = [];
  const gradStub = { addColorStop: () => undefined };
  const ctx = {
    fillStyle: "#000000",
    strokeStyle: "#ffffff",
    globalAlpha: 1,
    lineWidth: 1,
    lineCap: "butt",
    lineJoin: "miter",
    shadowColor: "transparent",
    shadowBlur: 0,
    font: "16px sans-serif",
    textAlign: "left",
    textBaseline: "alphabetic",
    save: () => calls.push("save"),
    restore: () => calls.push("restore"),
    beginPath: () => calls.push("beginPath"),
    closePath: () => calls.push("closePath"),
    moveTo: () => undefined,
    lineTo: () => undefined,
    quadraticCurveTo: () => undefined,
    arc: () => undefined,
    clip: () => calls.push("clip"),
    fill: () => calls.push("fill"),
    stroke: () => calls.push("stroke"),
    fillRect: () => calls.push("fillRect"),
    drawImage: () => calls.push("drawImage"),
    createLinearGradient: () => gradStub,
    createRadialGradient: () => gradStub,
    fillText: (text: string) => {
      drawnTexts.push(text);
    },
  };
  return {
    ctx: ctx as unknown as CanvasRenderingContext2D,
    drawnTexts,
    calls,
  };
}

describe("Hip-Hop Music Video Studio — Module 1", () => {
  it("provides 22 unique bilingual EN/MY Hip-Hop moods, aspect specs, and 1:1 mv.* i18n parity", () => {
    expect(MV_MOODS).toHaveLength(22);
    const ids = new Set(MV_MOODS.map((m) => m.id));
    expect(ids.size).toBe(22);

    for (const mood of MV_MOODS) {
      expect(mood.nameEn.length).toBeGreaterThan(2);
      expect(mood.nameMy.length).toBeGreaterThan(2);
      expect(mood.descriptionEn.length).toBeGreaterThan(5);
      expect(mood.descriptionMy.length).toBeGreaterThan(5);
      expect(mood.palette.bgPrimary).toMatch(/^#[0-9a-f]{6}$/i);
      expect(mood.palette.accent).toMatch(/^#[0-9a-f]{6}$/i);
      expect(mood.coverPromptTemplate).toContain("{title}");
      expect(mood.coverPromptTemplate.toLowerCase()).toContain("no text");
    }

    expect(getMvMoodById("unknown-id").id).toBe(MV_MOODS[0]!.id);
    const prompt = buildCoverPrompt(getMvMoodById("myanmar-drill"), {
      title: "Yangon Nights",
      artist: "ALICE",
    });
    expect(prompt).toContain('"Yangon Nights"');

    expect(MV_DIMENSIONS["16:9"]).toMatchObject({ width: 1920, height: 1080 });
    expect(MV_DIMENSIONS["9:16"]).toMatchObject({ width: 1080, height: 1920 });
    expect(MV_DIMENSIONS["1:1"]).toMatchObject({ width: 1080, height: 1080 });

    const mvEnKeys = Object.keys(en).filter((k) => k.startsWith("mv."));
    const mvMyKeys = Object.keys(my).filter((k) => k.startsWith("mv."));
    expect(mvEnKeys.length).toBeGreaterThan(35);
    expect(mvEnKeys).toEqual(mvMyKeys);
  });

  it("enforces file size/format guards, cleans filenames, protects userTouched fields, and revokes blob URLs", () => {
    expect(validateAudioFile({ name: "beat.mp3", size: 1024, type: "audio/mpeg" })).toEqual({
      ok: true,
    });
    expect(validateAudioFile({ name: "empty.wav", size: 0 })).toEqual({
      ok: false,
      code: "EMPTY_FILE",
    });
    expect(validateAudioFile({ name: "huge.wav", size: MAX_AUDIO_FILE_BYTES + 1 })).toEqual({
      ok: false,
      code: "FILE_TOO_LARGE",
    });
    expect(validateAudioFile({ name: "malware.exe", size: 4096, type: "application/x-msdos" })).toEqual({
      ok: false,
      code: "UNSUPPORTED_AUDIO_FORMAT",
    });

    expect(
      cleanFilename("Young_YG_-_Yangon_Midnight_[320kbps]_(Official_Audio)_ft._Momo.mp3"),
    ).toEqual({
      artist: "Young YG",
      title: "Yangon Midnight",
      featuring: "Momo",
    });

    // userTouched protection: auto-parsed filename metadata must NOT overwrite edited title/artist/channel
    let meta = createInitialTrackMeta();
    meta = updateTrackMetaField(meta, "title", "My Custom Burmese Track");
    meta = updateTrackMetaField(meta, "channelName", "Yangon Underground TV");

    meta = applyParsedMetadata(meta, {
      title: "Overwritten Title",
      artist: "Parsed Artist",
      channelName: "Parsed Channel",
      durationSec: 184.5,
      fileName: "Parsed Artist - Overwritten Title.mp3",
      fileSizeBytes: 5_000_000,
    });

    expect(meta.title).toBe("My Custom Burmese Track");
    expect(meta.channelName).toBe("Yangon Underground TV");
    expect(meta.artist).toBe("Parsed Artist");
    expect(meta.durationSec).toBe(184.5);

    // URL.revokeObjectURL called whenever blob URL is replaced or cleared
    const revokeSpy = vi.fn();
    let seq = 0;
    const urlApi = {
      createObjectURL: () => `blob:test/${++seq}`,
      revokeObjectURL: revokeSpy,
    };

    const u1 = replaceBlobUrl(null, new Blob(["a"]), urlApi);
    expect(u1).toBe("blob:test/1");
    expect(revokeSpy).not.toHaveBeenCalled();

    const u2 = replaceBlobUrl(u1, new Blob(["b"]), urlApi);
    expect(u2).toBe("blob:test/2");
    expect(revokeSpy).toHaveBeenCalledWith("blob:test/1");

    const u3 = replaceBlobUrl(u2, null, urlApi);
    expect(u3).toBeNull();
    expect(revokeSpy).toHaveBeenCalledWith("blob:test/2");
  });

  it("extracts Hip-Hop frequency bands, 1200 waveform peaks, accurate BPM, LUFS & True Peak", () => {
    const sr = 48_000;

    // 1. Frequency band separation checks (20-65 Hz sub808, 65-135 Hz punch, 1-3.8 kHz vocal, 6-14 kHz hihat)
    const subTone = analyzePcmAudio({ sampleRate: sr, channels: [makeSine(sr, 0.6, 45, 0.7)] });
    expect(subTone.waveformPeaks).toHaveLength(WAVEFORM_BUCKET_COUNT);
    expect(subTone.frames[4]!.bars).toHaveLength(64);
    expect(subTone.frames[4]!.sub808).toBeGreaterThan(0.5);
    expect(subTone.frames[4]!.vocal).toBeLessThan(0.08);
    expect(subTone.frames[4]!.hihat).toBeLessThan(0.08);

    const punchTone = analyzePcmAudio({ sampleRate: sr, channels: [makeSine(sr, 0.6, 95, 0.7)] });
    expect(punchTone.frames[4]!.punch).toBeGreaterThan(0.5);

    const vocalTone = analyzePcmAudio({ sampleRate: sr, channels: [makeSine(sr, 0.6, 2000, 0.7)] });
    expect(vocalTone.frames[4]!.vocal).toBeGreaterThan(0.5);
    expect(vocalTone.frames[4]!.sub808).toBeLessThan(0.08);

    const hatTone = analyzePcmAudio({ sampleRate: sr, channels: [makeSine(sr, 0.6, 9500, 0.7)] });
    expect(hatTone.frames[4]!.hihat).toBeGreaterThan(0.5);
    expect(hatTone.frames[4]!.sub808).toBeLessThan(0.08);

    // 2. BPM detection for 90 BPM Boom-Bap & 140 BPM Myanmar Drill
    const bpm90 = detectHipHopBpm(makeBeatImpulseTrain(sr, 12, 90), sr);
    expect(Math.abs(bpm90.bpm - 90)).toBeLessThanOrEqual(2);

    const bpm140 = detectHipHopBpm(makeBeatImpulseTrain(sr, 12, 140), sr);
    expect(Math.abs(bpm140.bpm - 140)).toBeLessThanOrEqual(2);

    // 3. ITU-R BS.1770-4 LUFS scaling (4x amplitude == +12.04 LU) & clipping / quiet guards
    const loudCh = makeSine(sr, 1.5, 1000, 0.5);
    const quietCh = makeSine(sr, 1.5, 1000, 0.125);
    const lufsLoud = computeIntegratedLufs([loudCh, loudCh], sr);
    const lufsQuiet = computeIntegratedLufs([quietCh, quietCh], sr);
    expect(Math.abs(lufsLoud - lufsQuiet - 12.04)).toBeLessThan(0.35);

    const clipAnalysis = analyzePcmAudio({
      sampleRate: sr,
      channels: [makeSine(sr, 0.6, 1000, 0.99)],
    });
    expect(clipAnalysis.truePeakDbfs).toBeGreaterThan(-0.5);
    expect(clipAnalysis.isClipping).toBe(true);

    const quietAnalysis = analyzePcmAudio({
      sampleRate: sr,
      channels: [makeSine(sr, 0.6, 1000, 0.03)],
    });
    expect(quietAnalysis.integratedLufs).toBeLessThan(-16);
    expect(quietAnalysis.isTooQuiet).toBe(true);
    expect(quietAnalysis.gainDbForMinus14).toBeGreaterThan(5);

    // Soft-limited gain keeps output strictly under -0.1 dBFS ceiling
    const mastered = applySoftLimitedGain([makeSine(sr, 0.25, 1000, 0.9)], 12);
    expect(computeTruePeakDbfs(mastered)).toBeLessThanOrEqual(-0.05);

    // Peak buckets preserve min/max polarity
    const buckets = computeWaveformBuckets(loudCh, 1200);
    expect(buckets).toHaveLength(1200);
    expect(Math.max(...buckets.map((b) => b.max))).toBeGreaterThan(0.45);
    expect(Math.min(...buckets.map((b) => b.min))).toBeLessThan(-0.45);
  });

  it("renders deterministic frames across aspect ratios, visualizers, and Burmese lyrics", () => {
    for (const ratio of ["16:9", "9:16", "1:1"] as const) {
      const dim = MV_DIMENSIONS[ratio];
      const layout = computeRenderLayout(dim.width, dim.height, ratio);
      expect(layout.coverSize).toBeGreaterThan(200);
      expect(layout.visY + layout.visHeight).toBeLessThanOrEqual(dim.height);
    }

    const lyrics = parseMvLyricsText("00:02 | ရန်ကုန်ညရဲ့ လမ်းမထက်မှာ\n00:10 | Bass drops hard", 120);
    expect(lyrics).toHaveLength(2);
    expect(lyrics[0]!.startSec).toBe(2);
    expect(lyrics[0]!.endSec).toBe(8);

    const analysis = analyzePcmAudio({
      sampleRate: 48_000,
      channels: [makeSine(48_000, 3, 55, 0.6)],
    });

    for (const vis of ["bars-64", "dual-mirror", "circular-ring", "waveline", "none"] as const) {
      const { ctx, drawnTexts, calls } = createMockCanvasContext();
      const cfg = {
        ...createDefaultRenderConfig(),
        visualizer: vis,
        lyrics,
      };
      const meta = {
        ...createInitialTrackMeta(),
        title: "Yangon Cypher",
        artist: "ALICE",
        featuring: "Guest",
        durationSec: 3,
      };

      drawMusicVideoFrame(
        ctx,
        {
          width: 1920,
          height: 1080,
          meta,
          config: cfg,
          analysis,
        },
        2.5,
      );

      expect(calls.length).toBeGreaterThan(5);
      expect(drawnTexts).toContain("Yangon Cypher");
      expect(drawnTexts).toContain("ALICE ft. Guest");
      expect(drawnTexts).toContain("ALICE MUSIC");
      expect(drawnTexts).toContain("ရန်ကုန်ညရဲ့ လမ်းမထက်မှာ");
    }
  });

  it("renders MusicVideoStudio via SSR in EN & MY and exposes /music-video page", () => {
    const enHtml = renderToStaticMarkup(React.createElement(MusicVideoStudio, { locale: "en" }));
    expect(enHtml).toContain("Hip-Hop Music Video Studio");
    expect(enHtml).toContain(escapeHtml("$0 Browser WebCodecs"));
    expect(enHtml).toContain('data-testid="mv-step-1"');
    expect(enHtml).toContain('data-testid="mv-step-2"');
    expect(enHtml).toContain('data-testid="mv-step-3"');
    expect(enHtml).toContain('data-testid="mv-step-4"');
    expect(enHtml).toContain('data-testid="mv-mood-yangon-boombap"');
    expect(enHtml).toContain('data-testid="mv-mood-myanmar-drill"');
    expect(enHtml).toContain("overflow-x-hidden");
    expect(enHtml).toContain("Padauk");
    expect(enHtml).toContain("Noto Sans Myanmar");
    expect(enHtml).toContain("Pyidaungsu");

    const myHtml = renderToStaticMarkup(React.createElement(MusicVideoStudio, { locale: "my" }));
    expect(myHtml).toContain(escapeHtml(my["mv.step1"]));
    expect(myHtml).toContain(escapeHtml(my["mv.step4"]));
    expect(myHtml).toContain(escapeHtml(my["mv.exportBtn"]));
    expect(myHtml).toContain("ရန်ကုန် Boom-Bap");
    expect(myHtml).toContain("မြန်မာ Drill");

    const pageSource = fs.readFileSync(
      path.resolve(process.cwd(), "apps/web/app/music-video/page.tsx"),
      "utf8",
    );
    expect(pageSource).toContain("MusicVideoStudio");
    expect(pageSource).toContain("normaliseLocale");
  });
});
