import React from "react";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { VOICEOVER_VOICES } from "@alice/core/voiceover";
import en from "@alice/core/i18n/en.json";
import my from "@alice/core/i18n/my.json";
import { VideoAnalyzerStudio } from "../components/VideoAnalyzerStudio";
import { VoiceoverStudio } from "../components/VoiceoverStudio";
import { getToolById } from "../lib/tool-registry";

const webRequire = createRequire(new URL("../package.json", import.meta.url));
const { renderToStaticMarkup } = webRequire("react-dom/server") as typeof import("react-dom/server");

describe("Part 3 voiceover and video analyzer UI", () => {
  it("shows the ten previewable Burmese narrator voices and compact script controls", () => {
    expect(VOICEOVER_VOICES).toHaveLength(10);
    expect(VOICEOVER_VOICES.filter((voice) => voice.gender === "male")).toHaveLength(5);
    expect(VOICEOVER_VOICES.filter((voice) => voice.gender === "female")).toHaveLength(5);

    const html = renderToStaticMarkup(React.createElement(VoiceoverStudio, { locale: "en" }));
    expect(html).toContain("Burmese Voiceover Studio");
    expect(html).toContain("Paste");
    expect(html).toContain("Clean");
    expect(html).toContain("50,000");
    expect(html).toContain("Generate Voice");
    expect((html.match(/aria-label="Preview /g) ?? []).length).toBe(10);
    for (const voice of VOICEOVER_VOICES) expect(html).toContain(voice.name);
    expect(html).not.toMatch(/text-(?:white|zinc|gray)-/);
  });

  it("renders the upload/link analyzer landing card in Burmese and points the hub tools to the new workspaces", () => {
    const english = renderToStaticMarkup(React.createElement(VideoAnalyzerStudio, { locale: "en" }));
    expect(english).toContain("Video Analyzer &amp; Character Replacement");
    expect(english).toContain("Upload video");
    expect(english).toContain("Paste link");
    expect(english).toContain("Analyze Video");
    expect(english).toContain("Recent projects");
    expect(english).toContain("studio-card");
    expect(english).not.toMatch(/text-(?:white|zinc|gray)-/);

    const burmese = renderToStaticMarkup(React.createElement(VideoAnalyzerStudio, { locale: "my" }));
    expect(burmese).toContain(my["analyzer.title"]);
    expect(burmese).toContain(my["analyzer.analyzeButton"]);
    expect(en["analyzer.block.imagePrompt"]).toBe("IMAGE PROMPT");
    expect(getToolById("analyzer")?.href).toBe("/tools/analyzer");
    expect(getToolById("voices")?.href).toBe("/tools/voice");
  });
});
