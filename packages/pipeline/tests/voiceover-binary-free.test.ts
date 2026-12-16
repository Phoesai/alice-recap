import { afterEach, describe, expect, it } from "vitest";
import {
  concatenateAndMasterVoiceover,
  concatenateMp3Frames,
  concatenatePcmWavChunks,
} from "../src/voiceover";

const originalWebSocketPair = (globalThis as { WebSocketPair?: unknown }).WebSocketPair;
const originalEnableServerFfmpeg = process.env.ENABLE_SERVER_FFMPEG;

afterEach(() => {
  if (originalEnableServerFfmpeg === undefined) delete process.env.ENABLE_SERVER_FFMPEG;
  else process.env.ENABLE_SERVER_FFMPEG = originalEnableServerFfmpeg;
  if (originalWebSocketPair === undefined) {
    delete (globalThis as { WebSocketPair?: unknown }).WebSocketPair;
  } else {
    (globalThis as { WebSocketPair?: unknown }).WebSocketPair = originalWebSocketPair;
  }
});

function makePcmWav(samples: number[]): Buffer {
  const data = Buffer.alloc(samples.length * 2);
  samples.forEach((sample, index) => data.writeInt16LE(sample, index * 2));
  const format = Buffer.alloc(16);
  format.writeUInt16LE(1, 0);
  format.writeUInt16LE(1, 2);
  format.writeUInt32LE(16_000, 4);
  format.writeUInt32LE(32_000, 8);
  format.writeUInt16LE(2, 12);
  format.writeUInt16LE(16, 14);
  const output = Buffer.alloc(12 + 8 + format.length + 8 + data.length);
  output.write("RIFF", 0, "ascii");
  output.writeUInt32LE(output.length - 8, 4);
  output.write("WAVE", 8, "ascii");
  output.write("fmt ", 12, "ascii");
  output.writeUInt32LE(format.length, 16);
  format.copy(output, 20);
  output.write("data", 36, "ascii");
  output.writeUInt32LE(data.length, 40);
  data.copy(output, 44);
  return output;
}

function id3Header(): Buffer {
  const header = Buffer.alloc(10);
  header.write("ID3", 0, "ascii");
  header[3] = 4;
  return header;
}

describe("binary-free voiceover concatenation", () => {
  it("does not probe or invoke server FFmpeg when disabled", async () => {
    process.env.ENABLE_SERVER_FFMPEG = "false";
    const first = makePcmWav([100, 200]);
    const second = makePcmWav([-100]);
    const expected = concatenatePcmWavChunks([first, second]);
    const result = await concatenateAndMasterVoiceover({ chunks: [first, second] });
    expect(result.extension).toBe("wav");
    expect(result.audio).toEqual(expected);
  });

  it("concatenates PCM16 WAV payloads and recalculates RIFF/data sizes", async () => {
    const first = makePcmWav([100, 200]);
    const second = makePcmWav([-100]);
    const joined = concatenatePcmWavChunks([first, second]);
    expect(joined).not.toBeNull();
    expect(joined!.readUInt32LE(4)).toBe(joined!.length - 8);
    expect(joined!.readUInt32LE(40)).toBe(6);
    expect([...joined!.subarray(44)]).toEqual([100, 0, 200, 0, 156, 255]);

    Object.defineProperty(globalThis, "WebSocketPair", { value: class {}, configurable: true });
    const result = await concatenateAndMasterVoiceover({ chunks: [first, second] });
    expect(result.extension).toBe("wav");
    expect(result.audio).toEqual(joined);
  });

  it("strips ID3v2 headers and ID3v1 trailers between MP3 chunks", async () => {
    const frameA = Buffer.from([0xff, 0xfb, 0x90, 0x64, 1, 2, 3]);
    const frameB = Buffer.from([0xff, 0xfb, 0x90, 0x64, 4, 5, 6]);
    const id3v1 = Buffer.alloc(128);
    id3v1.write("TAG", 0, "ascii");
    const first = Buffer.concat([id3Header(), frameA, id3v1]);
    const second = Buffer.concat([id3Header(), frameB, id3v1]);
    expect(concatenateMp3Frames([first, second])).toEqual(Buffer.concat([frameA, frameB]));

    Object.defineProperty(globalThis, "WebSocketPair", { value: class {}, configurable: true });
    const result = await concatenateAndMasterVoiceover({ chunks: [first, second] });
    expect(result.extension).toBe("mp3");
    expect(result.contentType).toBe("audio/mpeg");
    expect(result.audio).toEqual(Buffer.concat([frameA, frameB]));
  });
});
