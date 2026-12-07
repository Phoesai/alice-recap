import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AliceMascotGuideCard } from "../components/AliceMascotGuideCard";
import { PartReviewCard } from "../components/PartReviewCard";
import { CastVoiceManager } from "../components/CastVoiceManager";
import { SmartDubbingEditor } from "../components/SmartDubbingEditor";
import { DEFAULT_CAST_VOICE_SLOTS } from "@alice/core/look";
import { getPartSpeedBadge, formatPartTimecode } from "../lib/part-review";

describe("Studio part review and contextual guide", () => {
  it("formats timecodes and resolves synchronized, fast, and freeze badges", () => {
    expect(formatPartTimecode(65.29)).toBe("01:05.2");
    expect(getPartSpeedBadge(10, 8).kind).toBe("synced");
    expect(getPartSpeedBadge(10, 11).kind).toBe("fast");
    expect(getPartSpeedBadge(10, 15).kind).toBe("freeze");
  });

  it.each(["en", "my"] as const)("renders review controls and guidance for all wizard steps in %s", (locale) => {
    for (const step of [1, 2, 3, 4]) {
      const guide = renderToStaticMarkup(React.createElement(AliceMascotGuideCard, { step, mode: "AI", locale }));
      expect(guide).toContain("alice-mascot-guide");
      expect(guide).toContain(`${step}/6`);
      expect(guide).not.toContain(`studio.guide.step${step}.title`);
    }
    const card = renderToStaticMarkup(React.createElement(PartReviewCard, {
      locale,
      index: 1,
      start: 0,
      end: 4,
      text: "A line for voiceover.",
      lang: "en",
      speechRate: 1,
      playing: false,
      loading: false,
      onTextChange: () => {},
      onListen: () => {},
      onRegenerate: () => {},
      onSpeechRateChange: () => {},
    }));
    expect(card).toContain("part-review-card");
    expect(card).toContain("part-listen-btn");
    expect(card).toContain("part-regenerate-btn");
    expect(card).toContain("part-speech-rate");
    for (const rate of ["0.85×", "0.95×", "1.00×", "1.10×", "1.20×", "1.30×"]) {
      expect(card).toContain(rate);
    }
  });

  it.each(["en", "my"] as const)("renders all cast slots and line timing controls in %s", (locale) => {
    const cast = renderToStaticMarkup(React.createElement(CastVoiceManager, {
      locale,
      lang: locale,
      slots: DEFAULT_CAST_VOICE_SLOTS,
      onChange: () => {},
      onPreview: () => {},
    }));
    expect(cast).toContain("cast-voice-manager");
    expect(cast).toContain("cast-slot-cast_14");
    const editor = renderToStaticMarkup(React.createElement(SmartDubbingEditor, {
      locale,
      lang: locale,
      cues: [{ index: 0, start: 1.2, end: 1.4, speaker: "MALE", speakerLabel: "Speaker 1", speakerId: "speaker_1", castVoiceId: "cast_01", originalText: "Original", translatedText: "A much longer line that should overflow its very short timing slot." }],
      slots: DEFAULT_CAST_VOICE_SLOTS,
      speechRate: 1,
      onCuesChange: () => {},
      onSlotsChange: () => {},
      onPreview: () => {},
    }));
    expect(editor).toContain("smart-dubbing-editor");
    expect(editor).toContain("dubbing-summary");
    expect(editor).toContain("dubbing-gender-toggle");
    expect(editor).toContain("dubbing-cast-select");
    expect(editor).toContain("dubbing-slow-badge");
  });
});
