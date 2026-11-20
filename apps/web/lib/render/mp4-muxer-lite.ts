/**
 * Minimal self-contained ISO-BMFF (MP4) muxer for H.264 Annex-B / AVCC video + optional AAC audio.
 * Zero external dependencies so browser WebCodecs output always packs into a valid playable MP4.
 */

export type EncodedVideoSample = {
  data: Uint8Array;
  timestampUs: number;
  durationUs: number;
  isKeyframe: boolean;
  avcConfig?: Uint8Array; // AVCDecoderConfigurationRecord from WebCodecs decoderConfig.description
};

export type EncodedAudioSample = {
  data: Uint8Array;
  timestampUs: number;
  durationUs: number;
  ascConfig?: Uint8Array; // AudioSpecificConfig from WebCodecs decoderConfig.description
};

function u32(n: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n >>> 0, false);
  return b;
}

function u16(n: number): Uint8Array {
  const b = new Uint8Array(2);
  new DataView(b.buffer).setUint16(0, n & 0xffff, false);
  return b;
}

function ascii(s: string): Uint8Array {
  const b = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i += 1) b[i] = s.charCodeAt(i);
  return b;
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, p) => sum + p.byteLength, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.byteLength;
  }
  return out;
}

function box(type: string, ...children: Uint8Array[]): Uint8Array {
  const payload = concatBytes(children);
  return concatBytes([u32(8 + payload.byteLength), ascii(type), payload]);
}

function fullBox(type: string, version: number, flags: number, ...children: Uint8Array[]): Uint8Array {
  const hdr = new Uint8Array([version & 0xff, (flags >> 16) & 0xff, (flags >> 8) & 0xff, flags & 0xff]);
  return box(type, hdr, ...children);
}

function buildStts(durations: number[]): Uint8Array {
  const entries: Array<{ count: number; delta: number }> = [];
  for (const d of durations) {
    const delta = Math.max(1, Math.round(d));
    const last = entries[entries.length - 1];
    if (last && last.delta === delta) last.count += 1;
    else entries.push({ count: 1, delta });
  }
  const parts: Uint8Array[] = [u32(entries.length)];
  for (const e of entries) {
    parts.push(u32(e.count), u32(e.delta));
  }
  return fullBox("stts", 0, 0, ...parts);
}

function buildStsz(sizes: number[]): Uint8Array {
  const parts: Uint8Array[] = [u32(0), u32(sizes.length)];
  for (const s of sizes) parts.push(u32(s));
  return fullBox("stsz", 0, 0, ...parts);
}

function buildStss(keyframes1Based: number[]): Uint8Array {
  const parts: Uint8Array[] = [u32(keyframes1Based.length)];
  for (const k of keyframes1Based) parts.push(u32(k));
  return fullBox("stss", 0, 0, ...parts);
}

function buildStco(offsets: number[]): Uint8Array {
  const parts: Uint8Array[] = [u32(offsets.length)];
  for (const o of offsets) parts.push(u32(o));
  return fullBox("stco", 0, 0, ...parts);
}

function buildAvcCBox(avcConfig?: Uint8Array): Uint8Array {
  const fallback =
    avcConfig && avcConfig.byteLength >= 7
      ? avcConfig
      : new Uint8Array([0x01, 0x42, 0xc0, 0x1f, 0xff, 0xe1, 0x00, 0x00, 0x01, 0x00, 0x00]);
  return box("avcC", fallback);
}

function buildEsdsBox(ascConfig?: Uint8Array): Uint8Array {
  const asc = ascConfig && ascConfig.byteLength >= 2 ? ascConfig : new Uint8Array([0x12, 0x10]); // 44.1kHz stereo AAC-LC
  const decSpecific = concatBytes([new Uint8Array([0x05, asc.byteLength]), asc]);
  const decConfig = concatBytes([
    new Uint8Array([0x04, 13 + decSpecific.byteLength, 0x40, 0x15, 0x00, 0x00, 0x00, 0x00, 0x01, 0xf4, 0x00, 0x00, 0x01, 0xf4, 0x00]),
    decSpecific,
  ]);
  const slConfig = new Uint8Array([0x06, 0x01, 0x02]);
  const esDesc = concatBytes([
    new Uint8Array([0x03, 3 + decConfig.byteLength + slConfig.byteLength, 0x00, 0x02, 0x00]),
    decConfig,
    slConfig,
  ]);
  return fullBox("esds", 0, 0, esDesc);
}

export function muxMp4(opts: {
  width: number;
  height: number;
  videoSamples: EncodedVideoSample[];
  audioSamples?: EncodedAudioSample[];
  audioSampleRate?: number;
  audioChannels?: number;
}): Uint8Array {
  const timescale = 90_000;
  const videoChunks = opts.videoSamples;
  const audioChunks = opts.audioSamples ?? [];

  const ftyp = box(
    "ftyp",
    ascii("isom"),
    u32(0x200),
    ascii("isom"),
    ascii("iso2"),
    ascii("avc1"),
    ascii("mp41"),
  );

  // Build raw mdat payload in deterministic order: video samples then audio samples
  const mediaParts: Uint8Array[] = [];
  let cursor = 0;
  const vOffsets: number[] = [];
  const vSizes: number[] = [];
  const vDurations: number[] = [];
  const vKeyframes: number[] = [];

  for (let i = 0; i < videoChunks.length; i += 1) {
    const s = videoChunks[i];
    if (!s) continue;
    vOffsets.push(cursor);
    vSizes.push(s.data.byteLength);
    vDurations.push(Math.max(1, Math.round((s.durationUs * timescale) / 1_000_000)));
    if (s.isKeyframe) vKeyframes.push(i + 1);
    mediaParts.push(s.data);
    cursor += s.data.byteLength;
  }

  const aOffsets: number[] = [];
  const aSizes: number[] = [];
  const aDurations: number[] = [];
  const aRate = opts.audioSampleRate ?? 48_000;
  const aCh = opts.audioChannels ?? 2;

  for (const s of audioChunks) {
    aOffsets.push(cursor);
    aSizes.push(s.data.byteLength);
    aDurations.push(Math.max(1, Math.round((s.durationUs * aRate) / 1_000_000)));
    mediaParts.push(s.data);
    cursor += s.data.byteLength;
  }

  const totalVideoTicks = vDurations.reduce((a, b) => a + b, 0) || timescale;
  const mdatPayload = concatBytes(mediaParts);

  const buildMoov = (mdatDataStartOffset: number): Uint8Array => {
    const mvhd = fullBox(
      "mvhd",
      0,
      0,
      u32(0),
      u32(0),
      u32(timescale),
      u32(totalVideoTicks),
      u32(0x00010000),
      u16(0x0100),
      new Uint8Array(10),
      // identity matrix 9*4 = 36 bytes
      u32(0x00010000),
      u32(0),
      u32(0),
      u32(0),
      u32(0x00010000),
      u32(0),
      u32(0),
      u32(0),
      u32(0x40000000),
      new Uint8Array(24),
      u32(audioChunks.length > 0 ? 3 : 2),
    );

    const tkhdV = fullBox(
      "tkhd",
      0,
      3,
      u32(0),
      u32(0),
      u32(1),
      u32(0),
      u32(totalVideoTicks),
      new Uint8Array(8),
      u16(0),
      u16(0),
      u16(0),
      u16(0),
      u32(0x00010000),
      u32(0),
      u32(0),
      u32(0),
      u32(0x00010000),
      u32(0),
      u32(0),
      u32(0),
      u32(0x40000000),
      u32(opts.width << 16),
      u32(opts.height << 16),
    );

    const mdhdV = fullBox("mdhd", 0, 0, u32(0), u32(0), u32(timescale), u32(totalVideoTicks), u16(0x55c4), u16(0));
    const hdlrV = fullBox("hdlr", 0, 0, u32(0), ascii("vide"), new Uint8Array(12), ascii("VideoHandler\0"));
    const vmhd = fullBox("vmhd", 0, 1, new Uint8Array(8));
    const dref = fullBox("dref", 0, 0, u32(1), fullBox("url ", 0, 1));
    const dinf = box("dinf", dref);

    const avcCfg = videoChunks.find((v) => v.avcConfig)?.avcConfig;
    const avc1 = box(
      "avc1",
      new Uint8Array(6),
      u16(1),
      new Uint8Array(16),
      u16(opts.width),
      u16(opts.height),
      u32(0x00480000),
      u32(0x00480000),
      u32(0),
      u16(1),
      new Uint8Array(32),
      u16(0x0018),
      u16(0xffff),
      buildAvcCBox(avcCfg),
    );
    const stsdV = fullBox("stsd", 0, 0, u32(1), avc1);
    const stscV = fullBox("stsc", 0, 0, u32(1), u32(1), u32(1), u32(1));
    const stblV = box(
      "stbl",
      stsdV,
      buildStts(vDurations),
      ...(vKeyframes.length > 0 ? [buildStss(vKeyframes)] : []),
      stscV,
      buildStsz(vSizes),
      buildStco(vOffsets.map((o) => o + mdatDataStartOffset)),
    );
    const minfV = box("minf", vmhd, dinf, stblV);
    const mdiaV = box("mdia", mdhdV, hdlrV, minfV);
    const trakV = box("trak", tkhdV, mdiaV);

    const traks: Uint8Array[] = [trakV];

    if (audioChunks.length > 0) {
      const totalAudioTicks = aDurations.reduce((a, b) => a + b, 0) || aRate;
      const tkhdA = fullBox(
        "tkhd",
        0,
        3,
        u32(0),
        u32(0),
        u32(2),
        u32(0),
        u32(totalVideoTicks),
        new Uint8Array(8),
        u16(0),
        u16(0),
        u16(0x0100),
        u16(0),
        u32(0x00010000),
        u32(0),
        u32(0),
        u32(0),
        u32(0x00010000),
        u32(0),
        u32(0),
        u32(0),
        u32(0x40000000),
        u32(0),
        u32(0),
      );
      const mdhdA = fullBox("mdhd", 0, 0, u32(0), u32(0), u32(aRate), u32(totalAudioTicks), u16(0x55c4), u16(0));
      const hdlrA = fullBox("hdlr", 0, 0, u32(0), ascii("soun"), new Uint8Array(12), ascii("SoundHandler\0"));
      const smhd = fullBox("smhd", 0, 0, new Uint8Array(4));
      const ascCfg = audioChunks.find((a) => a.ascConfig)?.ascConfig;
      const mp4a = box(
        "mp4a",
        new Uint8Array(6),
        u16(1),
        new Uint8Array(8),
        u16(aCh),
        u16(16),
        u16(0),
        u16(0),
        u32(aRate << 16),
        buildEsdsBox(ascCfg),
      );
      const stsdA = fullBox("stsd", 0, 0, u32(1), mp4a);
      const stscA = fullBox("stsc", 0, 0, u32(1), u32(1), u32(1), u32(1));
      const stblA = box(
        "stbl",
        stsdA,
        buildStts(aDurations),
        stscA,
        buildStsz(aSizes),
        buildStco(aOffsets.map((o) => o + mdatDataStartOffset)),
      );
      const minfA = box("minf", smhd, dinf, stblA);
      const mdiaA = box("mdia", mdhdA, hdlrA, minfA);
      traks.push(box("trak", tkhdA, mdiaA));
    }

    return box("moov", mvhd, ...traks);
  };

  // Two-pass offset calculation: first compute moov size, then fill absolute mdat offsets
  const moovPass1 = buildMoov(0);
  const mdatDataOffset = ftyp.byteLength + moovPass1.byteLength + 8;
  const moovFinal = buildMoov(mdatDataOffset);
  const mdat = box("mdat", mdatPayload);

  return concatBytes([ftyp, moovFinal, mdat]);
}
