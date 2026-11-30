import type {
  MvAspectRatio,
  MvFrameEnergy,
  MvPixelMotionPreset,
  MvPixelPaletteId,
  MvPixelSceneId,
} from "./mv-types";

export interface MvPixelMotionMeta {
  id: MvPixelMotionPreset;
  nameEn: string;
  nameMy: string;
}

export const MV_PIXEL_MOTIONS: readonly MvPixelMotionMeta[] = [
  { id: "rapper-bounce", nameEn: "Rapper Bounce", nameMy: "Rapper Bounce" },
  { id: "head-nod", nameEn: "Head-Nod Beat", nameMy: "Head-Nod စည်းချက်" },
  { id: "rain-neon", nameEn: "Rain & Neon", nameMy: "မိုးစက်နှင့် နီယွန်" },
  { id: "fireflies", nameEn: "Fireflies", nameMy: "ပိုးစုန်းကြူး" },
  { id: "808-shockwave", nameEn: "808 Shockwave", nameMy: "808 Shockwave လှိုင်း" },
];

export function clampPixelLoopSpeed(speed?: number): number {
  if (typeof speed !== "number" || !Number.isFinite(speed)) return 1;
  return Math.max(0.75, Math.min(1.5, Number(speed.toFixed(2))));
}

export interface DerivedPixelSceneConfig {
  sceneId: MvPixelSceneId;
  paletteId: MvPixelPaletteId;
  motionPreset: MvPixelMotionPreset;
  weatherOverlay: "auto" | "rain" | "fireflies" | "none";
}

/**
 * Parses Burmese or English custom pixel scene prompts deterministically ($0 server cost).
 */
export function derivePixelSceneFromPrompt(prompt: string): DerivedPixelSceneConfig {
  const lower = prompt.toLowerCase();

  let sceneId: MvPixelSceneId = "rainy-yangon";
  if (/cyber|neon|alley|blade|နီယွန်|လမ်းကြား|ဟိုလိုဂရမ်/.test(lower)) {
    sceneId = "cyberpunk-alley";
  } else if (/rooftop|sunset|lofi|lo-fi|chill|ခေါင်မိုး|နေဝင်|ဆည်းဆာ/.test(lower)) {
    sceneId = "lofi-rooftop";
  } else if (/subway|metro|train|tunnel|underground|ရထား|ဘူတာ|ဥမင်/.test(lower)) {
    sceneId = "underground-subway";
  } else if (/forest|tree|firefly|fireflies|pond|moon|သစ်တော|ပိုးစုန်းကြူး|တော/.test(lower)) {
    sceneId = "firefly-forest";
  } else if (/rain|yangon|pagoda|city|street|မိုး|ရန်ကုန်|ည/.test(lower)) {
    sceneId = "rainy-yangon";
  }

  let paletteId: MvPixelPaletteId = "scene-default";
  if (/gameboy|dmg|retro|8bit|8-bit|အစိမ်း|ဟောင်း/.test(lower)) {
    paletteId = "gameboy-retro";
  } else if (/cyber|neon|cyan|magenta|purple|နီယွန်|ခရမ်း/.test(lower)) {
    paletteId = "cyberpunk-neon";
  } else if (/sunset|warm|gold|amber|lofi|နေဝင်|ရွှေ/.test(lower)) {
    paletteId = "sunset-lofi";
  } else if (/16bit|16-bit|truecolor|crisp/.test(lower)) {
    paletteId = "truecolor-16bit";
  }

  let motionPreset: MvPixelMotionPreset = "rapper-bounce";
  if (/808|shockwave|bass|boom|drill|shake|ဘေ့စ်/.test(lower)) {
    motionPreset = "808-shockwave";
  } else if (/firefly|fireflies|glow|drift|ပိုးစုန်းကြူး/.test(lower)) {
    motionPreset = "fireflies";
  } else if (/rain|storm|drip|neon|မိုး/.test(lower)) {
    motionPreset = "rain-neon";
  } else if (/nod|chill|boombap|lofi|ခေါင်းညိတ်/.test(lower)) {
    motionPreset = "head-nod";
  }

  const weatherOverlay: DerivedPixelSceneConfig["weatherOverlay"] =
    motionPreset === "rain-neon"
      ? "rain"
      : motionPreset === "fireflies"
        ? "fireflies"
        : "auto";

  return { sceneId, paletteId, motionPreset, weatherOverlay };
}

export interface MvPixelSceneMeta {
  id: MvPixelSceneId;
  nameEn: string;
  nameMy: string;
  descriptionEn: string;
  descriptionMy: string;
  recommendedMoodId: string;
  palette: {
    skyTop: string;
    skyBottom: string;
    silhouette: string;
    midground: string;
    ground: string;
    accent: string;
    secondaryAccent: string;
    glow: string;
  };
}

export const MV_PIXEL_SCENES: readonly MvPixelSceneMeta[] = [
  {
    id: "rainy-yangon",
    nameEn: "Rainy Yangon Midnight",
    nameMy: "မိုးရွာ ရန်ကုန် ညသန်းခေါင်",
    descriptionEn: "Pagoda skyline silhouette, wet street headlights & crimson neon rain.",
    descriptionMy: "ရွှေတိဂုံ မြို့ပြမိုးကုပ်စက်ဝိုင်း၊ မီးရောင်ဟပ် လမ်းမနှင့် မိုးစက်များ။",
    recommendedMoodId: "yangon-boombap",
    palette: {
      skyTop: "#090b16",
      skyBottom: "#1b142d",
      silhouette: "#111322",
      midground: "#1d1b36",
      ground: "#0c0e18",
      accent: "#f43f5e",
      secondaryAccent: "#fbbf24",
      glow: "#fda4af",
    },
  },
  {
    id: "cyberpunk-alley",
    nameEn: "Cyberpunk Neon Alley",
    nameMy: "Cyberpunk နီယွန် လမ်းကြား",
    descriptionEn: "Cyan holographic signs, hovering strobe drone & electric puddle glare.",
    descriptionMy: "Cyan နီယွန် ဆိုင်းဘုတ်များ၊ Drone မီးနှင့် မိုးစို လမ်းကြား။",
    recommendedMoodId: "cyberpunk-night",
    palette: {
      skyTop: "#060814",
      skyBottom: "#1c0e38",
      silhouette: "#0e0a1f",
      midground: "#181336",
      ground: "#080714",
      accent: "#22d3ee",
      secondaryAccent: "#e879f9",
      glow: "#67e8f9",
    },
  },
  {
    id: "lofi-rooftop",
    nameEn: "Lo-Fi Rooftop Sunset",
    nameMy: "Lo-Fi ခေါင်မိုး နေဝင်ချိန်",
    descriptionEn: "Warm twilight horizon, twinkling stars, string lights & rooftop chill.",
    descriptionMy: "နွေးထွေးသော နေဝင်ဆည်းဆာ၊ ကြယ်စင်များနှင့် ခေါင်မိုးပေါ် ညနေခင်း။",
    recommendedMoodId: "lofi-rain",
    palette: {
      skyTop: "#1a1438",
      skyBottom: "#be4b6e",
      silhouette: "#1a132b",
      midground: "#2b1d3d",
      ground: "#140f24",
      accent: "#fb923c",
      secondaryAccent: "#fde047",
      glow: "#fed7aa",
    },
  },
  {
    id: "underground-subway",
    nameEn: "Underground Subway",
    nameMy: "မြေအောက် ရထားဘူတာ",
    descriptionEn: "Tiled tunnel pillars, fluorescent 808 flicker & passing metro cars.",
    descriptionMy: "ဥမင်လိုဏ်ခေါင်း တိုင်များ၊ 808 မီးမှိတ်တုတ်နှင့် ဖြတ်သန်းသော ရထား။",
    recommendedMoodId: "myanmar-drill",
    palette: {
      skyTop: "#090d12",
      skyBottom: "#141d26",
      silhouette: "#0e141c",
      midground: "#1c2633",
      ground: "#090c11",
      accent: "#38bdf8",
      secondaryAccent: "#f59e0b",
      glow: "#bae6fd",
    },
  },
  {
    id: "firefly-forest",
    nameEn: "Firefly Forest",
    nameMy: "ပိုးစုန်းကြူး သစ်တောည",
    descriptionEn: "Midnight pine canopy, moonlit pond ripples & drifting golden fireflies.",
    descriptionMy: "လရောင်တောအုပ်၊ ရေကန်လှိုင်းနှင့် မျောလွင့်နေသော ပိုးစုန်းကြူးများ။",
    recommendedMoodId: "midnight-chill",
    palette: {
      skyTop: "#041114",
      skyBottom: "#0c2b2c",
      silhouette: "#07181a",
      midground: "#0d2626",
      ground: "#051214",
      accent: "#a3e635",
      secondaryAccent: "#fde047",
      glow: "#d9f99d",
    },
  },
];

const PIXEL_SCENE_MAP = new Map<string, MvPixelSceneMeta>(
  MV_PIXEL_SCENES.map((s) => [s.id, s]),
);

export function getMvPixelSceneById(id: string): MvPixelSceneMeta {
  return PIXEL_SCENE_MAP.get(id) ?? MV_PIXEL_SCENES[0]!;
}

export function getPixelBufferDimensions(aspectRatio: MvAspectRatio): {
  width: number;
  height: number;
} {
  if (aspectRatio === "9:16") return { width: 180, height: 320 };
  if (aspectRatio === "1:1") return { width: 240, height: 240 };
  return { width: 320, height: 180 };
}

function hash01(seed: number): number {
  const s = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return s - Math.floor(s);
}

function px(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  color: string,
  alpha = 1,
) {
  const ix = Math.round(x);
  const iy = Math.round(y);
  const iw = Math.max(1, Math.round(w));
  const ih = Math.max(1, Math.round(h));
  if (alpha !== 1) ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
  ctx.fillStyle = color;
  ctx.fillRect(ix, iy, iw, ih);
  if (alpha !== 1) ctx.globalAlpha = 1;
}

function resolveSceneWithPaletteOverride(
  scene: MvPixelSceneMeta,
  paletteId?: MvPixelPaletteId,
): MvPixelSceneMeta {
  if (!paletteId || paletteId === "scene-default" || paletteId === "truecolor-16bit") {
    return scene;
  }
  if (paletteId === "gameboy-retro") {
    return {
      ...scene,
      palette: {
        skyTop: "#0f380f",
        skyBottom: "#306230",
        silhouette: "#0f380f",
        midground: "#306230",
        ground: "#0f380f",
        accent: "#9bbc0f",
        secondaryAccent: "#8bac0f",
        glow: "#9bbc0f",
      },
    };
  }
  if (paletteId === "cyberpunk-neon") {
    return {
      ...scene,
      palette: {
        skyTop: "#080716",
        skyBottom: "#261552",
        silhouette: "#130e2e",
        midground: "#22144b",
        ground: "#080716",
        accent: "#22d3ee",
        secondaryAccent: "#e879f9",
        glow: "#67e8f9",
      },
    };
  }
  // sunset-lofi
  return {
    ...scene,
    palette: {
      skyTop: "#140f24",
      skyBottom: "#92335d",
      silhouette: "#1d142c",
      midground: "#3b1d45",
      ground: "#140f24",
      accent: "#fb923c",
      secondaryAccent: "#fde047",
      glow: "#fed7aa",
    },
  };
}

/**
 * Draws a beat-synced hooded Hip-Hop MC + producer boombox/deck silhouette onto the pixel grid.
 */
function drawBeatSyncedMcSprite(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  cx: number,
  groundY: number,
  frame: MvFrameEnergy,
  scene: MvPixelSceneMeta,
  t: number,
  motionPreset: MvPixelMotionPreset = "rapper-bounce",
) {
  const bounceAmp =
    motionPreset === "head-nod"
      ? 1
      : motionPreset === "808-shockwave"
        ? 4
        : 3;
  const bounceY = Math.round(
    frame.sub808 * bounceAmp +
      frame.punch * (motionPreset === "head-nod" ? 1 : 2) +
      Math.abs(Math.sin(t * 4)) * (motionPreset === "head-nod" ? 0.5 : 1),
  );
  const headBob = Math.round(
    frame.punch * (motionPreset === "head-nod" ? 3 : 2) +
      Math.sin(t * (motionPreset === "head-nod" ? 8 : 6)) * (motionPreset === "head-nod" ? 2 : 1),
  );
  const baseX = Math.round(cx);
  const baseY = Math.round(groundY);

  // Legs
  px(ctx, baseX - 7, baseY - 12, 5, 12, "#090a10");
  px(ctx, baseX + 2, baseY - 12, 5, 12, "#090a10");
  // Sneakers accent
  px(ctx, baseX - 8, baseY - 2, 6, 2, scene.palette.accent);
  px(ctx, baseX + 2, baseY - 2, 6, 2, scene.palette.accent);

  // Hoodie torso (bounces with 808)
  const torsoY = baseY - 27 + bounceY;
  px(ctx, baseX - 9, torsoY, 18, 16, "#141624");
  px(ctx, baseX - 7, torsoY + 1, 14, 14, "#1e2236");
  // Glowing hoodie seam / chain accent
  px(ctx, baseX - 2, torsoY + 5, 4, 3, scene.palette.secondaryAccent, 0.75 + frame.vocal * 0.25);

  // Mic / producer hand gesture bouncing on vocal energy
  const micLift = Math.round(frame.vocal * 3);
  px(ctx, baseX + 8, torsoY + 3 - micLift, 4, 8, "#141624");
  px(ctx, baseX + 10, torsoY - 1 - micLift, 3, 4, scene.palette.glow);

  // Hood + Head
  const headY = torsoY - 13 + headBob;
  px(ctx, baseX - 8, headY, 16, 14, "#10121e");
  px(ctx, baseX - 6, headY + 2, 12, 10, "#1c1f30");
  // Face visor shadow + glowing eyes / shades
  px(ctx, baseX - 4, headY + 5, 9, 4, "#06070c");
  px(ctx, baseX - 3, headY + 6, 3, 1, scene.palette.accent, 0.7 + frame.hihat * 0.3);
  px(ctx, baseX + 2, headY + 6, 3, 1, scene.palette.accent, 0.7 + frame.hihat * 0.3);
  // Headphone cup glowing with vocal presence
  px(ctx, baseX - 9, headY + 4, 2, 6, scene.palette.accent);
  px(ctx, baseX + 7, headY + 4, 2, 6, scene.palette.accent);

  // Beat-reactive retro boombox next to character
  const boxX = baseX - 34;
  const boxY = baseY - 14 - Math.round(frame.sub808 * 2);
  px(ctx, boxX, boxY, 20, 12, "#121521");
  px(ctx, boxX + 2, boxY - 2, 16, 2, "#2a3047"); // handle
  const conePulse = Math.round(frame.sub808 * 2);
  px(ctx, boxX + 2, boxY + 3, 5, 6, "#06080f");
  px(ctx, boxX + 3, boxY + 4, 3, 4, scene.palette.accent, 0.55 + conePulse * 0.2);
  px(ctx, boxX + 13, boxY + 3, 5, 6, "#06080f");
  px(ctx, boxX + 14, boxY + 4, 3, 4, scene.palette.accent, 0.55 + conePulse * 0.2);
  // Center VU LED strip
  const eqH = Math.max(1, Math.round((frame.rms + frame.vocal) * 3));
  px(ctx, boxX + 8, boxY + 8 - eqH, 4, eqH, scene.palette.secondaryAccent);
}

/**
 * Deterministic procedural pixel art frame renderer ($0 server compute).
 * Outputs strictly integer pixel coordinates onto the low-res pixel buffer.
 */
export function renderPixelArtSceneFrame(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  params: {
    width: number;
    height: number;
    sceneId: MvPixelSceneId;
    frame: MvFrameEnergy;
    t: number;
    showCrtScanlines?: boolean;
    motionPreset?: MvPixelMotionPreset;
    loopSpeed?: number;
    paletteId?: MvPixelPaletteId;
    weatherOverlay?: "auto" | "rain" | "fireflies" | "none";
    customBackdropImage?: CanvasImageSource | null;
  },
): void {
  const {
    width,
    height,
    sceneId,
    frame,
    t: rawT,
    showCrtScanlines = true,
    motionPreset = "rapper-bounce",
    loopSpeed = 1,
    paletteId = "scene-default",
    weatherOverlay = "auto",
    customBackdropImage = null,
  } = params;
  const t = rawT * clampPixelLoopSpeed(loopSpeed);
  const scene = resolveSceneWithPaletteOverride(getMvPixelSceneById(sceneId), paletteId);
  const horizonY = Math.round(height * 0.68);

  if (customBackdropImage) {
    // Photo -> Pixel Art quantized custom backdrop with beat-synced zoom/pan
    const imgW =
      (customBackdropImage as HTMLImageElement).naturalWidth ||
      (customBackdropImage as { width?: number }).width ||
      width;
    const imgH =
      (customBackdropImage as HTMLImageElement).naturalHeight ||
      (customBackdropImage as { height?: number }).height ||
      height;
    const pulseZoom =
      motionPreset === "808-shockwave" ? 1.03 + frame.sub808 * 0.05 : 1.02 + frame.sub808 * 0.025;
    const scale = Math.max(width / Math.max(1, imgW), height / Math.max(1, imgH)) * pulseZoom;
    const dw = Math.round(imgW * scale);
    const dh = Math.round(imgH * scale);
    const panX = Math.round(Math.sin(t * 1.1) * 4);
    const panY = Math.round(Math.cos(t * 0.9) * 3);

    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(
      customBackdropImage,
      Math.round((width - dw) / 2) + panX,
      Math.round((height - dh) / 2) + panY,
      dw,
      dh,
    );
    ctx.restore();
    // Contrast floor gradient scrim so foreground MC & lyrics remain sharp
    px(ctx, 0, Math.round(height * 0.56), width, Math.round(height * 0.44), scene.palette.ground, 0.45);
  } else {

  // 1. Stepped pixel sky gradient bands (keeps genuine pixel art banding)
  const bands = 12;
  const bandH = Math.ceil(horizonY / bands);
  for (let b = 0; b < bands; b++) {
    const color = b < bands * 0.55 ? scene.palette.skyTop : scene.palette.skyBottom;
    px(ctx, 0, b * bandH, width, bandH + 1, color, b < bands * 0.55 ? 1 : 0.72 + (b / bands) * 0.28);
  }
  // Fill backdrop solidly underneath
  px(ctx, 0, Math.round(horizonY * 0.5), width, height - Math.round(horizonY * 0.5), scene.palette.skyBottom, 0.35);

  // Moon or sunset orb
  const moonX = Math.round(width * 0.76);
  const moonY = Math.round(height * 0.2);
  const moonR = sceneId === "lofi-rooftop" ? 16 : 9;
  for (let dy = -moonR; dy <= moonR; dy++) {
    for (let dx = -moonR; dx <= moonR; dx++) {
      if (dx * dx + dy * dy <= moonR * moonR) {
        px(
          ctx,
          moonX + dx,
          moonY + dy,
          1,
          1,
          sceneId === "lofi-rooftop" ? scene.palette.accent : scene.palette.glow,
          0.9,
        );
      }
    }
  }

  // Stars for night/rooftop/forest skies
  if (sceneId !== "underground-subway") {
    for (let i = 0; i < 34; i++) {
      const sx = Math.floor(hash01(i * 3 + 1) * width);
      const sy = Math.floor(hash01(i * 7 + 2) * (horizonY * 0.75));
      const twinkle = 0.25 + 0.65 * Math.abs(Math.sin(t * 2.1 + i));
      px(ctx, sx, sy, 1, 1, "#ffffff", twinkle);
    }
  }

  // 2. Scene-specific architecture & ambient motion
  if (sceneId === "rainy-yangon") {
    // Distant pagoda spire silhouette
    const pagX = Math.round(width * 0.28);
    px(ctx, pagX - 18, horizonY - 12, 36, 12, scene.palette.midground);
    px(ctx, pagX - 11, horizonY - 26, 22, 14, scene.palette.midground);
    px(ctx, pagX - 5, horizonY - 40, 10, 14, scene.palette.midground);
    px(ctx, pagX - 1, horizonY - 52, 2, 12, scene.palette.secondaryAccent, 0.75 + frame.sub808 * 0.25);

    // City blocks with flickering windows
    for (let b = 0; b < 11; b++) {
      const bw = 20 + Math.floor(hash01(b + 10) * 18);
      const bh = 28 + Math.floor(hash01(b + 20) * 52);
      const bx = Math.round((b / 11) * width);
      px(ctx, bx, horizonY - bh, bw, bh, scene.palette.silhouette);
      for (let wy = horizonY - bh + 4; wy < horizonY - 6; wy += 6) {
        for (let wx = bx + 3; wx < bx + bw - 4; wx += 5) {
          if (hash01(wx * 13 + wy * 7) > 0.45) {
            const lit = 0.35 + 0.55 * Math.abs(Math.sin(t * 1.4 + wx));
            px(ctx, wx, wy, 2, 3, scene.palette.secondaryAccent, lit);
          }
        }
      }
    }

    // Ground & wet asphalt reflections
    px(ctx, 0, horizonY, width, height - horizonY, scene.palette.ground);
    // Passing car headlights sweeping deterministically by t
    const carX = ((t * 95) % (width + 80)) - 40;
    px(ctx, carX, horizonY + 12, 18, 6, "#1f2437");
    px(ctx, carX + 16, horizonY + 14, 4, 2, scene.palette.secondaryAccent);
    px(ctx, carX + 20, horizonY + 14, 22, 3, scene.palette.secondaryAccent, 0.28);
    px(ctx, carX - 2, horizonY + 14, 3, 2, scene.palette.accent);
  } else if (sceneId === "cyberpunk-alley") {
    // High-rise neon corridor
    for (let b = 0; b < 10; b++) {
      const bx = Math.round((b / 10) * width);
      const bw = Math.ceil(width / 10) - 2;
      const bh = 48 + Math.floor(hash01(b + 41) * 65);
      px(ctx, bx, horizonY - bh, bw, bh, scene.palette.silhouette);
      // Neon vertical sign strips pulsing on hi-hat
      if (b % 2 === 0) {
        const signColor = b % 4 === 0 ? scene.palette.accent : scene.palette.secondaryAccent;
        px(ctx, bx + 4, horizonY - bh + 8, 4, 24, signColor, 0.65 + frame.hihat * 0.35);
      }
    }
    // Hovering security drone moving smoothly with t
    const droneX = Math.round(width * 0.5 + Math.sin(t * 1.2) * (width * 0.28));
    const droneY = Math.round(height * 0.28 + Math.cos(t * 2.4) * 5);
    px(ctx, droneX - 4, droneY, 8, 3, "#312e81");
    px(ctx, droneX - 1, droneY + 3, 2, 2, scene.palette.accent, 0.7 + frame.hihat * 0.3);

    px(ctx, 0, horizonY, width, height - horizonY, scene.palette.ground);
    // Neon wet puddle glares
    for (let r = 0; r < 14; r++) {
      const rx = Math.round((r / 14) * width + Math.sin(t * 2 + r) * 3);
      const ry = horizonY + 6 + (r % 5) * 6;
      px(ctx, rx, ry, 10, 1, r % 2 === 0 ? scene.palette.accent : scene.palette.secondaryAccent, 0.38);
    }
  } else if (sceneId === "lofi-rooftop") {
    // Distant skyline
    for (let b = 0; b < 14; b++) {
      const bx = Math.round((b / 14) * width);
      const bh = 18 + Math.floor(hash01(b + 60) * 44);
      px(ctx, bx, horizonY - bh, Math.ceil(width / 14) + 1, bh, scene.palette.midground);
    }
    // Rooftop brick deck & railing + warm string lights
    px(ctx, 0, horizonY, width, height - horizonY, scene.palette.ground);
    px(ctx, 0, horizonY - 8, width, 2, scene.palette.silhouette);
    for (let p = 8; p < width; p += 24) {
      px(ctx, p, horizonY - 8, 2, 8, scene.palette.silhouette);
      const bulbAlpha = 0.6 + 0.4 * Math.abs(Math.sin(t * 2 + p * 0.1));
      px(ctx, p - 1, horizonY - 12, 3, 3, scene.palette.secondaryAccent, bulbAlpha);
    }
  } else if (sceneId === "underground-subway") {
    // Station back wall tiles & overhead beams
    px(ctx, 0, 0, width, horizonY, scene.palette.midground);
    for (let y = 12; y < horizonY; y += 12) {
      px(ctx, 0, y, width, 1, scene.palette.silhouette, 0.4);
    }
    // Fluorescent ceiling light bars flickering on sub808
    for (let lx = 20; lx < width - 20; lx += 56) {
      px(ctx, lx, 10, 28, 3, scene.palette.glow, 0.55 + frame.sub808 * 0.45);
    }
    // Passing subway train cars streaming past deterministically
    const trainLen = Math.round(width * 0.85);
    const trainX = ((t * 140) % (width + trainLen + 40)) - trainLen;
    const trainY = horizonY - 38;
    px(ctx, trainX, trainY, trainLen, 36, "#1e293b");
    px(ctx, trainX, trainY + 26, trainLen, 3, scene.palette.accent);
    for (let wx = 8; wx < trainLen - 14; wx += 20) {
      px(ctx, trainX + wx, trainY + 6, 12, 12, scene.palette.secondaryAccent, 0.8);
    }
    // Station steel pillars + platform floor
    for (let pxPos = 24; pxPos < width; pxPos += 84) {
      px(ctx, pxPos, 0, 8, horizonY, scene.palette.silhouette);
    }
    px(ctx, 0, horizonY, width, height - horizonY, scene.palette.ground);
    px(ctx, 0, horizonY, width, 2, scene.palette.secondaryAccent); // yellow platform edge
  } else {
    // Firefly Forest: layered midnight pines + moonlit pond + orbiting fireflies
    for (let tree = 0; tree < 18; tree++) {
      const tx = Math.round((tree / 18) * width);
      const th = 28 + Math.floor(hash01(tree + 91) * 42);
      for (let tier = 0; tier < 4; tier++) {
        const w = 16 - tier * 3;
        px(ctx, tx - Math.floor(w / 2), horizonY - th + tier * 9, w, 10, scene.palette.silhouette);
      }
    }
    px(ctx, 0, horizonY, width, height - horizonY, scene.palette.ground);
    // Moonlit pond strip
    px(ctx, Math.round(width * 0.55), horizonY + 10, Math.round(width * 0.38), 16, scene.palette.midground);
    for (let r = 0; r < 6; r++) {
      const rx = Math.round(width * 0.62 + Math.sin(t * 2.5 + r) * 10);
      px(ctx, rx, horizonY + 13 + r * 2, 14, 1, scene.palette.glow, 0.4);
    }
    // Drifting golden/lime fireflies
    for (let f = 0; f < 22; f++) {
      const fx =
        ((hash01(f * 5 + 3) * width + Math.sin(t * (0.9 + (f % 3) * 0.3) + f) * 18 + width) %
          width);
      const fy =
        horizonY * 0.35 +
        hash01(f * 11 + 4) * (height * 0.45) +
        Math.cos(t * 1.6 + f * 2) * 8;
      const glow = 0.35 + 0.65 * Math.abs(Math.sin(t * 3.1 + f)) * (0.7 + frame.vocal * 0.3);
      px(
        ctx,
        fx,
        fy,
        2,
        2,
        f % 2 === 0 ? scene.palette.accent : scene.palette.secondaryAccent,
        glow,
      );
    }
    }
  }

  // 3. Weather & motion FX overlays (Rain & Neon, Fireflies, 808 Shockwave)
  const wantRain =
    weatherOverlay === "rain" ||
    motionPreset === "rain-neon" ||
    (weatherOverlay === "auto" && (sceneId === "rainy-yangon" || sceneId === "cyberpunk-alley"));
  if (wantRain && weatherOverlay !== "none") {
    const dropCount = motionPreset === "rain-neon" ? 58 : 46;
    for (let i = 0; i < dropCount; i++) {
      const speed = 135 + (i % 4) * 35;
      const ry = (hash01(i * 19) * height + t * speed) % height;
      const rx = (hash01(i * 23) * width - t * 28 + width * 10) % width;
      px(
        ctx,
        rx,
        ry,
        1,
        motionPreset === "rain-neon" ? 6 : 5,
        i % 3 === 0 && motionPreset === "rain-neon" ? scene.palette.accent : scene.palette.glow,
        0.34 + frame.hihat * 0.25,
      );
    }
  }

  const wantExtraFireflies =
    (weatherOverlay === "fireflies" || motionPreset === "fireflies") &&
    (customBackdropImage !== null || sceneId !== "firefly-forest");
  if (wantExtraFireflies && weatherOverlay !== "none") {
    for (let f = 0; f < 18; f++) {
      const fx =
        (hash01(f * 7 + 5) * width + Math.sin(t * (1.1 + (f % 3) * 0.25) + f) * 16 + width) %
        width;
      const fy =
        height * 0.25 + hash01(f * 13 + 6) * (height * 0.52) + Math.cos(t * 1.8 + f * 2) * 7;
      const glow = 0.4 + 0.6 * Math.abs(Math.sin(t * 3.4 + f)) * (0.7 + frame.vocal * 0.3);
      px(ctx, fx, fy, 2, 2, f % 2 === 0 ? scene.palette.accent : scene.palette.secondaryAccent, glow);
    }
  }

  if (motionPreset === "808-shockwave") {
    const pulsePhase = (t * 2.2) % 1;
    const waveR = Math.round(16 + pulsePhase * (width * 0.38) + frame.sub808 * 10);
    const waveAlpha = Math.max(0.08, (1 - pulsePhase) * (0.35 + frame.sub808 * 0.45));
    const waveCx = Math.round(width * 0.38);
    const waveCy = Math.round(horizonY + Math.min(26, (height - horizonY) * 0.48) - 10);
    // Stepped pixel octagon shockwave ring
    for (let a = 0; a < 24; a++) {
      const ang = (a / 24) * Math.PI * 2;
      const wx = waveCx + Math.round(Math.cos(ang) * waveR);
      const wy = waveCy + Math.round(Math.sin(ang) * (waveR * 0.72));
      px(ctx, wx, wy, 2, 2, a % 2 === 0 ? scene.palette.accent : scene.palette.glow, waveAlpha);
    }
  }

  // 4. Beat-synced Hooded MC + Boombox character in foreground
  drawBeatSyncedMcSprite(
    ctx,
    Math.round(width * 0.38),
    Math.round(horizonY + Math.min(26, (height - horizonY) * 0.48)),
    frame,
    scene,
    t,
    motionPreset,
  );

  // 5. Optional subtle CRT scanlines overlay
  if (showCrtScanlines) {
    ctx.save();
    ctx.fillStyle = "#000000";
    ctx.globalAlpha = 0.22;
    for (let y = 0; y < height; y += 2) {
      ctx.fillRect(0, y, width, 1);
    }
    ctx.restore();
  }
}
