import { describe, expect, it } from "vitest";
import { detectMediaFormat, isAllowedSourceUrl } from "@alice/core/upload";

describe("@alice/core/upload", () => {
  it("detects valid MP4/MOV/MKV-WebM signatures and rejects PNG/EXE", () => {
    const mp4 = Buffer.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
    expect(detectMediaFormat(mp4, "VIDEO")).toBe("mp4");

    // QuickTime / MP4 starting with leading 'wide' box before 'ftyp'
    const wideMp4 = Buffer.from([0, 0, 0, 0x08, 0x77, 0x69, 0x64, 0x65, 0, 0, 0, 0x14, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
    expect(detectMediaFormat(wideMp4, "VIDEO")).toBe("mp4");

    const avi = Buffer.from("RIFF\x24\x00\x00\x00AVI LIST");
    expect(detectMediaFormat(avi, "VIDEO")).toBe("avi");

    const flv = Buffer.from([0x46, 0x4c, 0x56, 0x01, 0x05, 0, 0, 0, 0x09, 0, 0, 0]);
    expect(detectMediaFormat(flv, "VIDEO")).toBe("flv");

    const mov = Buffer.from([0, 0, 0, 0x14, 0x66, 0x74, 0x79, 0x70, 0x71, 0x74, 0x20, 0x20]);
    expect(detectMediaFormat(mov, "VIDEO")).toBe("mov");

    const webm = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x42, 0xf7, 0x81]);
    expect(detectMediaFormat(webm, "VIDEO")).toBe("webm");

    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    expect(detectMediaFormat(png, "VIDEO")).toBeNull();
    expect(detectMediaFormat(png, "AUDIO")).toBeNull();

    const exe = Buffer.from("MZ\x90\x00\x03\x00\x00\x00\x04\x00\x00\x00");
    expect(detectMediaFormat(exe, "VIDEO")).toBeNull();
  });

  it("allows WAV/OGG/MP3 only for AUDIO uploads", () => {
    const wav = Buffer.from("RIFF\x24\x00\x00\x00WAVEfmt ");
    expect(detectMediaFormat(wav, "VIDEO")).toBeNull();
    expect(detectMediaFormat(wav, "AUDIO")).toBe("wav");

    const ogg = Buffer.from("OggS\x00\x02\x00\x00\x00\x00\x00\x00");
    expect(detectMediaFormat(ogg, "AUDIO")).toBe("ogg");

    const mp3 = Buffer.from("ID3\x04\x00\x00\x00\x00\x00\x00\x00\x00");
    expect(detectMediaFormat(mp3, "AUDIO")).toBe("mp3");
  });

  it("enforces SSRF host allowlist on LINK sourceUrl", () => {
    expect(isAllowedSourceUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ")).toBe(true);
    expect(isAllowedSourceUrl("https://youtu.be/dQw4w9WgXcQ")).toBe(true);
    expect(isAllowedSourceUrl("https://www.tiktok.com/@alice/video/123")).toBe(true);

    expect(isAllowedSourceUrl("http://127.0.0.1:8080/secret")).toBe(false);
    expect(isAllowedSourceUrl("http://169.254.169.254/latest/meta-data/")).toBe(false);
    expect(isAllowedSourceUrl("https://localhost/admin")).toBe(false);
    expect(isAllowedSourceUrl("https://10.0.0.5/video.mp4")).toBe(false);
    expect(isAllowedSourceUrl("https://evil.example.com/payload.mp4")).toBe(false);
    expect(isAllowedSourceUrl("file:///etc/passwd")).toBe(false);
  });
});
