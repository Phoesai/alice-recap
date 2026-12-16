import { AiGatewayFailoverError, generateTextWithFailover } from "@alice/core/ai-gateway";
import { fetchWithPublicDnsPinning } from "@alice/core/ai-gateway-server";
import { ApiError } from "@alice/core/errors";
import { z } from "zod";

export type VideoAnalyzerCharacter = {
  id: string;
  name: string;
  description: string;
  sceneCount: number;
};

export type VideoAnalyzerScene = {
  id: string;
  sceneNumber: number;
  startSec: number;
  endSec: number;
  characterIds: string[];
  videoStyle: string;
  characterDetail: string;
  action: string;
  dialogue: string;
  camera: string;
  imagePrompt: string;
};

export type VideoAnalyzerResult = {
  title: string;
  durationSeconds: number;
  transcript: string;
  transcriptLanguage: string;
  provider: string;
  characters: VideoAnalyzerCharacter[];
  scenes: VideoAnalyzerScene[];
};

export type VideoAnalyzerKeyframe = {
  timestampSec: number;
  mimeType: "image/jpeg" | "image/png" | "image/webp";
  dataBase64: string;
};

const characterSchema = z.object({
  id: z.string().trim().max(64).optional(),
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(1_200).default(""),
});

const sceneSchema = z.object({
  id: z.string().trim().max(64).optional(),
  sceneNumber: z.number().int().positive().optional(),
  startSec: z.number().finite().nonnegative().optional(),
  endSec: z.number().finite().nonnegative().optional(),
  characterIds: z.array(z.string().trim().max(64)).max(24).default([]),
  videoStyle: z.string().trim().max(800).default(""),
  characterDetail: z.string().trim().max(1_600).default(""),
  action: z.string().trim().max(1_600).default(""),
  dialogue: z.string().trim().max(1_200).default(""),
  camera: z.string().trim().max(800).default(""),
  imagePrompt: z.string().trim().max(2_000).default(""),
});

const analysisSchema = z.object({
  characters: z.array(characterSchema).max(24).default([]),
  scenes: z.array(sceneSchema).min(1).max(48),
});

const replacementSchema = z.object({
  scenes: z.array(
    z.object({
      id: z.string().trim().min(1).max(64),
      characterDetail: z.string().trim().min(1).max(1_600),
      action: z.string().trim().min(1).max(1_600),
      imagePrompt: z.string().trim().min(1).max(2_000),
    }),
  ).max(48),
});

function safeId(raw: string | undefined, fallback: string): string {
  const cleaned = (raw ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return cleaned || fallback;
}

function extractJsonObject(raw: string): unknown {
  const text = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "");
  try {
    return JSON.parse(text);
  } catch {
    const first = text.indexOf("{");
    const last = text.lastIndexOf("}");
    if (first >= 0 && last > first) return JSON.parse(text.slice(first, last + 1));
    throw new Error("AI returned invalid JSON.");
  }
}

function normalizeAnalysis(
  input: {
    title: string;
    durationSeconds: number;
    transcript: string;
    transcriptLanguage: string;
  },
  raw: unknown,
  provider: string,
): VideoAnalyzerResult {
  const parsed = analysisSchema.parse(raw);
  const characters = parsed.characters.map((character, index) => ({
    id: safeId(character.id, `character-${index + 1}`),
    name: character.name,
    description: character.description || "Detected on screen; add visual details before replacing.",
    sceneCount: 0,
  }));
  const uniqueCharacters = characters.filter(
    (character, index) => characters.findIndex((candidate) => candidate.id === character.id) === index,
  );
  if (uniqueCharacters.length === 0) {
    uniqueCharacters.push({
      id: "character-main",
      name: "အဓိကဇာတ်ကောင်",
      description: "The primary on-screen character; refine the appearance before replacing.",
      sceneCount: 0,
    });
  }

  const scenes: VideoAnalyzerScene[] = parsed.scenes.map((scene, index) => {
    const characterIds = scene.characterIds
      .map((id) => safeId(id, ""))
      .filter((id) => uniqueCharacters.some((character) => character.id === id));
    const derivedCharacterIds = characterIds.length > 0
      ? characterIds
      : uniqueCharacters.length === 1
        ? [uniqueCharacters[0]!.id]
        : uniqueCharacters
            .filter((character) =>
              `${scene.characterDetail} ${scene.action}`.toLowerCase().includes(character.name.toLowerCase()),
            )
            .map((character) => character.id);
    const startSec = Math.min(input.durationSeconds, Math.max(0, scene.startSec ?? (index * input.durationSeconds) / parsed.scenes.length));
    const endSec = Math.min(
      input.durationSeconds,
      Math.max(startSec, scene.endSec ?? ((index + 1) * input.durationSeconds) / parsed.scenes.length),
    );
    return {
      id: safeId(scene.id, `scene-${String(index + 1).padStart(2, "0")}`),
      sceneNumber: scene.sceneNumber ?? index + 1,
      startSec,
      endSec,
      characterIds: derivedCharacterIds,
      videoStyle: scene.videoStyle || "Cinematic live-action, natural color and motivated light.",
      characterDetail: scene.characterDetail || "Keep facial features, wardrobe and age consistent.",
      action: scene.action || "The character reacts to the moment and advances the story.",
      dialogue: scene.dialogue || "ဇာတ်ကောင်က အခြေအနေကို သေချာကြည့်ပြီး ရှေ့ဆက်ရန် ဆုံးဖြတ်လိုက်သည်။",
      camera: scene.camera || "Medium shot with a gentle push-in and stable composition.",
      imagePrompt: scene.imagePrompt || "Cinematic still, realistic lighting, consistent character design, no text.",
    };
  });
  for (const character of uniqueCharacters) {
    character.sceneCount = scenes.filter((scene) => scene.characterIds.includes(character.id)).length;
  }

  return {
    title: input.title,
    durationSeconds: input.durationSeconds,
    transcript: input.transcript,
    transcriptLanguage: input.transcriptLanguage,
    provider,
    characters: uniqueCharacters,
    scenes,
  };
}

export function buildFallbackVideoAnalysis(input: {
  title: string;
  durationSeconds: number;
  transcript?: string;
  transcriptLanguage?: string;
  transcriptSegments?: Array<{ start: number; end: number; text: string }>;
  provider?: string;
}): VideoAnalyzerResult {
  const durationSeconds = Math.max(1, input.durationSeconds || 30);
  const segments = (input.transcriptSegments ?? [])
    .filter((segment) => segment.text.trim())
    .slice(0, 12);
  const fallbackLines = [
    "အဓိကဇာတ်ကောင်က ပတ်ဝန်းကျင်ကို သတိထားကြည့်ပြီး ရှေ့ဆက်ဖို့ ဆုံးဖြတ်လိုက်သည်။",
    "အရေးကြီးတဲ့ အဖြစ်အပျက်တစ်ခုကြောင့် ဇာတ်လမ်းရဲ့ အခြေအနေ ပြောင်းလဲလာသည်။",
    "ဇာတ်ကောင်များက ပြဿနာကို ဖြေရှင်းရန် အတူတကွ လှုပ်ရှားကြသည်။",
  ];
  const sceneCount = Math.max(1, Math.min(6, segments.length || 3));
  const transcriptText = input.transcript?.trim() || segments.map((segment) => segment.text).join(" ");
  const characters: VideoAnalyzerCharacter[] = [
    {
      id: "character-main",
      name: "အဓိကဇာတ်ကောင်",
      description: "အဓိကဇာတ်ကောင်၏ မျက်နှာ၊ အသက်အရွယ်၊ ဝတ်စုံနှင့် ထင်ရှားသောအင်္ဂါရပ်များကို ဖော်ပြပါ။",
      sceneCount,
    },
  ];
  const scenes = Array.from({ length: sceneCount }, (_, index) => {
    const sourceSegment = segments[index] ?? segments[Math.min(index, segments.length - 1)];
    const startSec = sourceSegment?.start ?? (index * durationSeconds) / sceneCount;
    const endSec = sourceSegment?.end ?? ((index + 1) * durationSeconds) / sceneCount;
    const context = sourceSegment?.text?.trim();
    return {
      id: `scene-${String(index + 1).padStart(2, "0")}`,
      sceneNumber: index + 1,
      startSec: Math.max(0, Math.min(durationSeconds, startSec)),
      endSec: Math.max(0, Math.min(durationSeconds, Math.max(startSec, endSec))),
      characterIds: ["character-main"],
      videoStyle: "Cinematic live-action, balanced contrast, natural color palette and soft motivated lighting.",
      characterDetail: characters[0]!.description,
      action: context
        ? `ဇာတ်လမ်းအခြေအနေ: ${context}`
        : fallbackLines[index % fallbackLines.length]!,
      dialogue: fallbackLines[index % fallbackLines.length]!,
      camera: index % 2 === 0
        ? "Medium establishing shot with a gentle push-in; keep the subject centered."
        : "Close reaction shot with a steady eye-level camera and shallow depth of field.",
      imagePrompt: `Cinematic video still from “${input.title || "Untitled video"}”; ${characters[0]!.description} ${fallbackLines[index % fallbackLines.length]} Realistic lighting, consistent wardrobe, no text or watermark.`,
    } satisfies VideoAnalyzerScene;
  });

  return {
    title: input.title || "Untitled video",
    durationSeconds,
    transcript: transcriptText,
    transcriptLanguage: input.transcriptLanguage || "unknown",
    provider: input.provider || "keyless-fallback",
    characters,
    scenes,
  };
}

export async function analyzeVideoWithFailover(input: {
  title: string;
  durationSeconds: number;
  transcript: string;
  transcriptLanguage: string;
  transcriptSegments?: Array<{ start: number; end: number; text: string }>;
  keyframes?: VideoAnalyzerKeyframe[];
  aiMock?: boolean;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}): Promise<VideoAnalyzerResult> {
  if (input.aiMock) return buildFallbackVideoAnalysis({ ...input, provider: "mock-fallback" });

  const keyframes = (input.keyframes ?? []).slice(0, 6);
  const timeline = keyframes.map((frame, index) => ({
    frame: index + 1,
    timeSeconds: Number(frame.timestampSec.toFixed(1)),
  }));
  const userPrompt = JSON.stringify({
    title: input.title,
    durationSeconds: input.durationSeconds,
    transcript: input.transcript.slice(0, 40_000),
    transcriptLanguage: input.transcriptLanguage,
    keyframeTimeline: timeline,
    outputSchema: {
      characters: [{ id: "character-1", name: "short display name", description: "visual appearance" }],
      scenes: [{
        id: "scene-01",
        sceneNumber: 1,
        startSec: 0,
        endSec: 5,
        characterIds: ["character-1"],
        videoStyle: "style, lighting and visual tone",
        characterDetail: "appearance, wardrobe, age, facial features and continuity",
        action: "visible action and emotional beat",
        dialogue: "localized Burmese dialogue in Myanmar script",
        camera: "shot size, angle, movement and lens feel",
        imagePrompt: "standalone text-to-image prompt with consistent character details",
      }],
    },
  });

  try {
    const generated = await generateTextWithFailover({
      systemPrompt: [
        "You are a video continuity analyst and scene-prompt writer.",
        "Inspect the supplied keyframes and transcript together. Return only valid JSON matching outputSchema.",
        "Detect recurring visible characters and use stable character IDs across scenes.",
        "Create 1 to 24 characters and 1 to 48 chronological scenes. Do not invent dialogue absent from the transcript.",
        "Write every dialogue field as a concise, natural Burmese localization in Myanmar script; if speech is absent, use an empty string.",
        "Keep imagePrompt self-contained and repeat relevant character appearance details for continuity.",
        "Use timestamps in seconds, within the supplied video duration.",
      ].join(" "),
      userPrompt,
      userImages: keyframes.map((frame) => ({ mimeType: frame.mimeType, dataBase64: frame.dataBase64 })),
      responseMimeType: "application/json",
      temperature: 0.2,
      maxTokens: 8_000,
      timeoutMs: 90_000,
      providerOrder: ["gemini", "groq", "openrouter", "openai-compat"],
      signal: input.signal,
      fetchImpl: input.fetchImpl ?? fetchWithPublicDnsPinning,
    });
    return normalizeAnalysis(input, extractJsonObject(generated.text), generated.providerUsed);
  } catch (err) {
    if (input.signal?.aborted || (err instanceof DOMException && err.name === "AbortError")) {
      throw new DOMException("Aborted", "AbortError");
    }
    if (err instanceof AiGatewayFailoverError && err.code === "GEMINI_KEY_NEEDED") {
      return buildFallbackVideoAnalysis({ ...input, provider: "keyless-fallback" });
    }
    if (err instanceof z.ZodError || (err instanceof Error && /invalid json/i.test(err.message))) {
      return buildFallbackVideoAnalysis({ ...input, provider: "structured-fallback" });
    }
    throw err;
  }
}

function replaceTextReferences(text: string, oldName: string, newName: string): string {
  const cleanText = text.trim();
  if (!cleanText) return `${newName} follows the scene action naturally.`;
  if (!oldName.trim()) return `${newName}: ${cleanText}`;
  const replaced = cleanText.replaceAll(oldName, newName);
  return replaced === cleanText ? `${newName}: ${cleanText}` : replaced;
}

function applyReplacementFallback(
  analysis: VideoAnalyzerResult,
  characterId: string,
  replacementName: string,
  replacementDescription: string,
): VideoAnalyzerResult {
  const target = analysis.characters.find((character) => character.id === characterId);
  if (!target) throw new ApiError("NOT_FOUND", "Detected character not found in this project.");
  const newName = replacementName.trim() || "Custom character";
  const newDescription = replacementDescription.trim();
  if (!newDescription) throw new ApiError("VALIDATION_FAILED", "Enter a replacement character description.");

  const scenes = analysis.scenes.map((scene) => {
    const isTargetScene =
      scene.characterIds.includes(characterId) ||
      `${scene.characterDetail} ${scene.action} ${scene.imagePrompt}`.toLowerCase().includes(target.name.toLowerCase());
    if (!isTargetScene) return scene;
    const detail = `${newName}: ${newDescription}`;
    return {
      ...scene,
      characterDetail: detail,
      action: replaceTextReferences(scene.action, target.name, newName),
      imagePrompt: `${newDescription}. ${replaceTextReferences(scene.imagePrompt, target.name, newName)}`,
    };
  });
  const characters = analysis.characters.map((character) =>
    character.id === characterId
      ? { ...character, name: newName, description: newDescription }
      : character,
  );
  return { ...analysis, characters, scenes };
}

export async function replaceVideoAnalyzerCharacter(input: {
  analysis: VideoAnalyzerResult;
  characterId: string;
  replacementName: string;
  replacementDescription: string;
  aiMock?: boolean;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}): Promise<VideoAnalyzerResult> {
  const target = input.analysis.characters.find((character) => character.id === input.characterId);
  if (!target) throw new ApiError("NOT_FOUND", "Detected character not found in this project.");
  if (!input.replacementDescription.trim()) {
    throw new ApiError("VALIDATION_FAILED", "Enter a replacement character description.");
  }
  if (input.aiMock) {
    return applyReplacementFallback(
      input.analysis,
      input.characterId,
      input.replacementName,
      input.replacementDescription,
    );
  }

  try {
    const generated = await generateTextWithFailover({
      systemPrompt: [
        "Update only the requested character in this scene analysis.",
        "Return valid JSON: {\"scenes\":[{\"id\":string,\"characterDetail\":string,\"action\":string,\"imagePrompt\":string}]}.",
        "Preserve each scene's meaning, camera, style and dialogue. Replace the old appearance everywhere in characterDetail, action and imagePrompt.",
      ].join(" "),
      userPrompt: JSON.stringify({
        oldCharacter: target,
        replacement: {
          name: input.replacementName.trim() || "Custom character",
          description: input.replacementDescription.trim(),
        },
        scenes: input.analysis.scenes.map(({ id, characterIds, characterDetail, action, imagePrompt }) => ({
          id,
          characterIds,
          characterDetail,
          action,
          imagePrompt,
        })),
      }),
      responseMimeType: "application/json",
      temperature: 0.15,
      maxTokens: 6_000,
      timeoutMs: 90_000,
      providerOrder: ["gemini", "groq", "openrouter", "openai-compat"],
      signal: input.signal,
      fetchImpl: input.fetchImpl ?? fetchWithPublicDnsPinning,
    });
    const parsed = replacementSchema.parse(extractJsonObject(generated.text));
    const scenesById = new Map(parsed.scenes.map((scene) => [scene.id, scene]));
    if (input.analysis.scenes.some((scene) => !scenesById.has(scene.id))) {
      throw new Error("Replacement response omitted a scene.");
    }
    const scenes = input.analysis.scenes.map((scene) => {
      const updated = scenesById.get(scene.id)!;
      return {
        ...scene,
        characterDetail: updated.characterDetail,
        action: updated.action,
        imagePrompt: updated.imagePrompt,
      };
    });
    const replacementName = input.replacementName.trim() || "Custom character";
    const replacementDescription = input.replacementDescription.trim();
    const characters = input.analysis.characters.map((character) =>
      character.id === input.characterId
        ? { ...character, name: replacementName, description: replacementDescription }
        : character,
    );
    return { ...input.analysis, characters, scenes, provider: generated.providerUsed };
  } catch (err) {
    if (input.signal?.aborted || (err instanceof DOMException && err.name === "AbortError")) {
      throw new DOMException("Aborted", "AbortError");
    }
    if (err instanceof AiGatewayFailoverError && err.code === "GEMINI_KEY_NEEDED") {
      return applyReplacementFallback(
        input.analysis,
        input.characterId,
        input.replacementName,
        input.replacementDescription,
      );
    }
    if (err instanceof z.ZodError || (err instanceof Error && /omitted a scene|invalid json/i.test(err.message))) {
      return applyReplacementFallback(
        input.analysis,
        input.characterId,
        input.replacementName,
        input.replacementDescription,
      );
    }
    throw err;
  }
}
