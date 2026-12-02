import { describe, expect, it } from "vitest";
import {
  analyzeVideoWithFailover,
  buildFallbackVideoAnalysis,
  replaceVideoAnalyzerCharacter,
} from "../src/video-analyzer";

describe("video analyzer structured output and character replacement", () => {
  it("builds compact keyless scenes with Burmese dialogue and all prompt fields", () => {
    const result = buildFallbackVideoAnalysis({
      title: "Sample",
      durationSeconds: 24,
      transcriptSegments: [
        { start: 0, end: 8, text: "A character enters the room." },
        { start: 8, end: 24, text: "A hidden letter changes everything." },
      ],
    });
    expect(result.provider).toBe("keyless-fallback");
    expect(result.characters[0]?.sceneCount).toBe(2);
    expect(result.scenes).toHaveLength(2);
    expect(result.scenes[0]).toMatchObject({
      videoStyle: expect.any(String),
      characterDetail: expect.any(String),
      action: expect.any(String),
      dialogue: expect.stringMatching(/[\u1000-\u109f]/),
      camera: expect.any(String),
      imagePrompt: expect.any(String),
    });
  });

  it("uses deterministic output in mock mode and rewrites replacement fields across scenes", async () => {
    const analysis = await analyzeVideoWithFailover({
      title: "Mock clip",
      durationSeconds: 12,
      transcript: "A person opens a door.",
      transcriptLanguage: "en",
      aiMock: true,
    });
    const original = analysis.scenes[0]!;
    const replaced = await replaceVideoAnalyzerCharacter({
      analysis,
      characterId: analysis.characters[0]!.id,
      replacementName: "Blue-haired explorer",
      replacementDescription: "A blue-haired explorer in a compact green jacket and round glasses.",
      aiMock: true,
    });

    expect(replaced.characters[0]?.name).toBe("Blue-haired explorer");
    expect(replaced.scenes[0]?.characterDetail).toContain("green jacket");
    expect(replaced.scenes[0]?.action).toContain("Blue-haired explorer");
    expect(replaced.scenes[0]?.imagePrompt).toContain("green jacket");
    expect(replaced.scenes[0]?.dialogue).toBe(original.dialogue);
    expect(replaced.scenes[0]?.camera).toBe(original.camera);
  });
});
