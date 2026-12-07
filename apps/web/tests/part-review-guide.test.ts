import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AliceMascotGuideCard } from "../components/AliceMascotGuideCard";
import { PartReviewCard } from "../components/PartReviewCard";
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
    }));
    expect(card).toContain("part-review-card");
    expect(card).toContain("part-listen-btn");
    expect(card).toContain("part-regenerate-btn");
  });
});
