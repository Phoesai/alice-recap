import { describe, expect, it } from "vitest";
import { DEFAULT_LOOK, lookSchema, resolveLookSplitSeconds } from "../src/look.js";

describe("lookSchema", () => {
  it("fills defaults", () => {
    expect(lookSchema.parse({}).ratio).toBe("original");
    expect(DEFAULT_LOOK.layout).toBe("standard");
    expect(DEFAULT_LOOK.blurSourceSubs).toBe(false);
    expect(DEFAULT_LOOK.fbPoster.bgMode).toBe("auto_blur");
    expect(DEFAULT_LOOK.logo.mask).toBe("original");
    expect(DEFAULT_LOOK.logo.sizePct).toBe(12);
    expect(DEFAULT_LOOK.logo.xPct).toBe(82);
    expect(DEFAULT_LOOK.frameBorder.enabled).toBe(false);
    expect(DEFAULT_LOOK.captionStyle.boxOpacity).toBe(0.6);
    expect(DEFAULT_LOOK.captionStyle.position).toBe("bottom");
    expect(DEFAULT_LOOK.doNotDisturbAutoRetry).toBe(false);
    expect(DEFAULT_LOOK.skipSilentOrBgmSegments).toBe(false);
    expect(DEFAULT_LOOK.maxAutoRetries).toBe(3);
    expect(lookSchema.parse({}).maxAutoRetries).toBe(3);
    expect(lookSchema.parse({ blurSourceSubs: true }).blurSourceSubs).toBe(true);
  });
  it("accepts fb_poster_bg composite fields", () => {
    const posterLook = lookSchema.parse({
      layout: "fb_poster_bg",
      fbPoster: {
        hookLine1: "ဆုမဲပေါက်လို့ ပျော်ရွှင်နေတဲ့",
        hookLine2: "ကောင်မလေး",
        titleTag: "Lucky Strike (2026)",
        bgMode: "poster_image",
        bgImagePath: "posters/u1/bg.jpg",
        bgBlur: 8,
        bgDim: 0.4,
        clipGrade: "noir_bw",
      },
    });
    expect(posterLook.layout).toBe("fb_poster_bg");
    expect(posterLook.fbPoster.titleTag).toBe("Lucky Strike (2026)");
    expect(posterLook.fbPoster.clipGrade).toBe("noir_bw");
  });
  it("defaults source-blur coordinates and preserves split preferences in the Look payload", () => {
    expect(DEFAULT_LOOK.blurBandY).toBe(78);
    expect(DEFAULT_LOOK.blurBandHeight).toBe(18);
    expect(resolveLookSplitSeconds({ splitMode: "none", chunkSeconds: 180 })).toBe(0);

    const customized = lookSchema.parse({
      blurBandY: 62,
      blurBandHeight: 24,
      splitMode: "3min",
      chunkSeconds: 180,
      captionStyle: { verticalPct: 72 },
    });
    expect(customized.blurBandY).toBe(62);
    expect(customized.blurBandHeight).toBe(24);
    expect(customized.captionStyle.verticalPct).toBe(72);
    expect(resolveLookSplitSeconds(customized)).toBe(180);
  });

  it("accepts a full object", () => {
    const look = lookSchema.parse({
      ratio: "9:16",
      frameBg: "blur_fill",
      blurStrength: 18,
      frameDim: 0.45,
      zoom: 1.2,
      mirror: true,
      speed: 1.05,
      fontId: "noto-serif-myanmar",
      captionStyle: {
        size: 110,
        verticalPct: 74,
        bold: false,
        boxBg: true,
        color: "#FFFFFF",
        strokeColor: "#000000",
        strokeWidth: 4,
      },
      bgm: { preset: "calm", volume: 0.2 },
      logo: { enabled: true, corner: "br", opacity: 0.6, text: "ALICE" },
      originalAudio: "mute",
      quality: "720p",
    });
    expect(look.ratio).toBe("9:16");
    expect(look.frameBg).toBe("blur_fill");
    expect(look.blurStrength).toBe(18);
    expect(look.captionStyle.verticalPct).toBe(74);
    expect(look.captionStyle.bold).toBe(false);
    expect(look.captionStyle.boxBg).toBe(true);
    expect(look.logo.corner).toBe("br");
    expect(look.logo.mask).toBe("original");
    expect(look.frameBorder.color).toBe("#FACC15");
  });
  it("rejects out-of-range values", () => {
    expect(() => lookSchema.parse({ zoom: 3 })).toThrow();
    expect(() => lookSchema.parse({ ratio: "21:9" })).toThrow();
    expect(() => lookSchema.parse({ captionStyle: { color: "white" } })).toThrow();
  });
});
