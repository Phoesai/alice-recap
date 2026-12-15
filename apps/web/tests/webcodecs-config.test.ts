import { describe, expect, it, vi } from "vitest";
import {
  getEvenVideoDimensions,
  resolveSupportedVideoEncoderConfig,
} from "../lib/render/browser-hw";

describe("WebCodecs output geometry and H.264 negotiation", () => {
  it("rounds requested output dimensions down to even integers", () => {
    expect(getEvenVideoDimensions(721, 1281)).toEqual({ width: 720, height: 1280 });
    expect(getEvenVideoDimensions(1080, 1920)).toEqual({ width: 1080, height: 1920 });
    expect(getEvenVideoDimensions(1, 3)).toEqual({ width: 2, height: 2 });
  });

  it("tries ordered H.264 levels and hardware preferences until a supported config is found", async () => {
    const configs: VideoEncoderConfig[] = [];
    const probe = vi.fn(async (config: VideoEncoderConfig) => {
      configs.push(config);
      return { supported: config.codec === "avc1.420028" && config.hardwareAcceleration === "no-preference", config };
    });

    const supported = await resolveSupportedVideoEncoderConfig(1281, 721, probe, {
      bitrate: 2_200_000,
      framerate: 24,
    });

    expect(configs.map(({ codec, hardwareAcceleration }) => [codec, hardwareAcceleration])).toEqual([
      ["avc1.4d002a", "prefer-hardware"],
      ["avc1.4d002a", "no-preference"],
      ["avc1.420028", "prefer-hardware"],
      ["avc1.420028", "no-preference"],
    ]);
    expect(configs.every(({ width, height }) => width % 2 === 0 && height % 2 === 0)).toBe(true);
    expect(supported).toMatchObject({
      codec: "avc1.420028",
      width: 1280,
      height: 720,
      hardwareAcceleration: "no-preference",
      bitrate: 2_200_000,
      framerate: 24,
    });
  });

  it("falls back to even 720p dimensions when larger video configs are unsupported", async () => {
    const probe = vi.fn(async (config: VideoEncoderConfig) => ({
      supported: config.width === 1280 && config.height === 720,
      config,
    }));
    const supported = await resolveSupportedVideoEncoderConfig(1920, 1080, probe);
    expect(supported).toMatchObject({ width: 1280, height: 720 });
    expect(probe.mock.calls[0]?.[0]).toMatchObject({ width: 1920, height: 1080 });
    expect(probe.mock.calls[8]?.[0]).toMatchObject({ width: 1280, height: 720 });
  });

  it("returns null when all supported codec-level and hardware combinations fail", async () => {
    const probe = vi.fn(async (config: VideoEncoderConfig) => ({ supported: false, config }));
    await expect(resolveSupportedVideoEncoderConfig(720, 1280, probe)).resolves.toBeNull();
    expect(probe).toHaveBeenCalledTimes(8);
    expect(probe.mock.calls.map(([config]) => config.codec)).toEqual([
      "avc1.4d002a", "avc1.4d002a",
      "avc1.420028", "avc1.420028",
      "avc1.640028", "avc1.640028",
      "avc1.42001f", "avc1.42001f",
    ]);
  });
});
