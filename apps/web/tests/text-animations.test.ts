import { describe, expect, it } from "vitest";
import {
  drawAnimatedTextFrame,
  getTextAnimationCssClass,
  getTextAnimationCssTiming,
  getTextAnimationProgress,
  TEXT_ANIMATION_PRESETS,
} from "../lib/editor/text-animations";

function makeRecordingContext() {
  const calls: unknown[][] = [];
  const context = {
    canvas: { width: 1280, height: 720 },
    lineWidth: 0,
    save: () => calls.push(["save"]),
    restore: () => calls.push(["restore"]),
    measureText: (text: string) => ({ width: [...text].length * 12 }),
    fillText: (...args: unknown[]) => calls.push(["fillText", ...args]),
    strokeText: (...args: unknown[]) => calls.push(["strokeText", ...args]),
    fillRect: (...args: unknown[]) => calls.push(["fillRect", ...args]),
    beginPath: () => calls.push(["beginPath"]),
    rect: (...args: unknown[]) => calls.push(["rect", ...args]),
    clip: () => calls.push(["clip"]),
    translate: (...args: unknown[]) => calls.push(["translate", ...args]),
    scale: (...args: unknown[]) => calls.push(["scale", ...args]),
  } as unknown as CanvasRenderingContext2D;
  return { context, calls };
}

describe("browser kinetic text animation presets", () => {
  it("computes stable bounded progress and Canvas frame commands for every preset", () => {
    expect(TEXT_ANIMATION_PRESETS).toHaveLength(8);
    for (const preset of TEXT_ANIMATION_PRESETS) {
      const firstProgress = getTextAnimationProgress(preset, 0.37);
      const secondProgress = getTextAnimationProgress(preset, 0.37);
      expect(firstProgress).toBe(secondProgress);
      expect(firstProgress).toBeGreaterThanOrEqual(0);
      expect(firstProgress).toBeLessThanOrEqual(1);

      const first = makeRecordingContext();
      const second = makeRecordingContext();
      const style = {
        x: 640,
        y: 360,
        maxWidth: 1100,
        font: "700 46px sans-serif",
        fontSize: 46,
        color: "#FACC15",
        strokeColor: "#111111",
        strokeWidth: 3,
        align: "center" as const,
        baseline: "middle" as const,
        backdrop: true,
      };
      expect(() => drawAnimatedTextFrame(first.context, "မင်္ဂလာပါ Alice", preset, 0.37, style)).not.toThrow();
      drawAnimatedTextFrame(second.context, "မင်္ဂလာပါ Alice", preset, 0.37, style);
      expect(first.calls).toEqual(second.calls);
      expect(getTextAnimationCssClass(preset)).toBe(preset === "none" ? "" : `kinetic-text kinetic-text-${preset}`);
      if (preset !== "none") {
        expect(getTextAnimationCssTiming(preset, 0.37)).toEqual(getTextAnimationCssTiming(preset, 0.37));
      }
    }
  });

  it("clamps timestamps before and after the animation interval deterministically", () => {
    for (const preset of TEXT_ANIMATION_PRESETS) {
      expect(getTextAnimationProgress(preset, -5)).toBe(preset === "none" ? 1 : 0);
      expect(getTextAnimationProgress(preset, 99)).toBe(1);
    }
  });
});
