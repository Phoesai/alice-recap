import { describe, expect, it } from "vitest";
import { DEFAULT_LOOK, lookSchema } from "../src/look.js";

describe("lookSchema", () => {
  it("fills defaults", () => {
    expect(lookSchema.parse({}).ratio).toBe("original");
    expect(DEFAULT_LOOK.captionStyle.position).toBe("bottom");
  });
  it("accepts a full object", () => {
    const look = lookSchema.parse({
      ratio: "9:16",
      zoom: 1.2,
      mirror: true,
      speed: 1.05,
      fontId: "noto-serif-myanmar",
      captionStyle: { size: 110, color: "#FFFFFF", strokeColor: "#000000", strokeWidth: 4 },
      bgm: { preset: "calm", volume: 0.2 },
      logo: { enabled: true, corner: "br", opacity: 0.6, text: "ALICE" },
      originalAudio: "mute",
      quality: "720p",
    });
    expect(look.ratio).toBe("9:16");
    expect(look.logo.corner).toBe("br");
  });
  it("rejects out-of-range values", () => {
    expect(() => lookSchema.parse({ zoom: 3 })).toThrow();
    expect(() => lookSchema.parse({ ratio: "21:9" })).toThrow();
    expect(() => lookSchema.parse({ captionStyle: { color: "white" } })).toThrow();
  });
});
