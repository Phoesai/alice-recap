import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { createAiRegistry, synthesizeVoiceoverChunks } from "@alice/ai";
import { ApiError } from "@alice/core/errors";
import {
  MAX_VOICEOVER_CHARACTERS,
  VOICEOVER_VOICES,
  cleanBurmeseScript,
  countVoiceoverCharacters,
  getVoiceoverVoice,
  resolveVoiceoverEngineVoice,
  type VoiceoverLanguage,
  type VoiceoverStyle,
  type VoiceoverVoiceId,
} from "@alice/core/voiceover";
import { concatenateAndMasterVoiceover, storage } from "@alice/pipeline";
import { requireLocalSoloOrAuth } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { env } from "@/lib/env";
import { jsonError, throwIfRequestAborted } from "@/lib/http";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const voiceIdSchema = z.custom<VoiceoverVoiceId>(
  (value) => typeof value === "string" && VOICEOVER_VOICES.some((voice) => voice.id === value),
);

const requestSchema = z.object({
  script: z.string().min(1).max(100_000),
  voiceId: voiceIdSchema.default("my-yay-yint"),
  language: z.enum(["my", "en"]).default("my"),
  rate: z.number().min(0.5).max(2).default(1),
  style: z.enum(["warm", "dramatic", "comedic", "news"]).default("warm"),
}).strict();

type VoiceoverHistoryItem = {
  id: string;
  userId: string;
  voiceId: VoiceoverVoiceId;
  voiceName: string;
  language: VoiceoverLanguage;
  style: VoiceoverStyle;
  rate: number;
  scriptPreview: string;
  createdAt: string;
  durationSeconds: number;
  chunkCount: number;
  contentType: "audio/mpeg" | "audio/wav";
  extension: "mp3" | "wav";
  audioUrl: string;
  downloadUrl: string;
};

function safeOwnerId(userId: string): string {
  return userId.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64) || "local";
}

function voiceoverPrefix(userId: string): string {
  return `voiceovers/${safeOwnerId(userId)}/`;
}

function voiceoverRelPaths(userId: string, id: string, extension: "mp3" | "wav") {
  if (!/^vo_[A-Za-z0-9_-]{8,64}$/.test(id)) {
    throw new ApiError("NOT_FOUND", "Voiceover not found.");
  }
  const prefix = voiceoverPrefix(userId);
  return { audioRel: `${prefix}${id}.${extension}`, metaRel: `${prefix}${id}.json` };
}

async function readHistoryItem(userId: string, id: string): Promise<VoiceoverHistoryItem> {
  if (!/^vo_[A-Za-z0-9_-]{8,64}$/.test(id)) {
    throw new ApiError("NOT_FOUND", "Voiceover not found.");
  }
  const prefix = voiceoverPrefix(userId);
  const raw = await storage.readFile(`${prefix}${id}.json`).catch(() => null);
  if (!raw) throw new ApiError("NOT_FOUND", "Voiceover not found.");
  let parsed: VoiceoverHistoryItem;
  try {
    parsed = JSON.parse(raw.toString("utf8")) as VoiceoverHistoryItem;
  } catch {
    throw new ApiError("NOT_FOUND", "Voiceover history entry is invalid.");
  }
  if (parsed.userId !== userId || parsed.id !== id) {
    throw new ApiError("NOT_FOUND", "Voiceover not found.");
  }
  return parsed;
}

function toPublicHistoryItem(item: VoiceoverHistoryItem): Omit<VoiceoverHistoryItem, "userId"> {
  const { userId, ...publicItem } = item;
  void userId;
  return publicItem;
}

async function listHistory(userId: string): Promise<VoiceoverHistoryItem[]> {
  const prefix = voiceoverPrefix(userId);
  const entries = await storage.list(prefix).catch(() => []);
  const metas = entries
    .filter((entry) => entry.key.startsWith(prefix) && entry.key.endsWith(".json"))
    .sort((a, b) => b.lastModified.getTime() - a.lastModified.getTime())
    .slice(0, 20);
  const items: VoiceoverHistoryItem[] = [];
  for (const entry of metas) {
    const id = entry.key.slice(prefix.length, -5);
    try {
      items.push(await readHistoryItem(userId, id));
    } catch {
      // Ignore incomplete or corrupt entries; an audio write may have been interrupted.
    }
  }
  return items;
}

export async function GET(request: NextRequest) {
  try {
    const ctx = await requireLocalSoloOrAuth(request);
    const id = request.nextUrl.searchParams.get("id");
    if (!id) {
      const history = (await listHistory(ctx.user.id)).map(toPublicHistoryItem);
      return NextResponse.json({ history }, { status: 200, headers: { "Cache-Control": "no-store" } });
    }

    const item = await readHistoryItem(ctx.user.id, id);
    const { audioRel } = voiceoverRelPaths(ctx.user.id, item.id, item.extension);
    const audio = await storage.readFile(audioRel).catch(() => null);
    if (!audio?.byteLength) throw new ApiError("NOT_FOUND", "Voiceover audio is not available.");
    const download = request.nextUrl.searchParams.get("download") === "1";
    const disposition = download ? "attachment" : "inline";
    return new NextResponse(new Uint8Array(audio), {
      status: 200,
      headers: {
        "Content-Type": item.contentType,
        "Content-Length": String(audio.byteLength),
        "Content-Disposition": `${disposition}; filename="voiceover-${item.id}.${item.extension}"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    verifyCsrf(request);
    const ctx = await requireLocalSoloOrAuth(request);
    const body = requestSchema.parse(await request.json().catch(() => null));
    const script = cleanBurmeseScript(body.script);
    const characterCount = countVoiceoverCharacters(script);
    if (characterCount === 0) {
      throw new ApiError("VALIDATION_FAILED", "Enter a voiceover script before generating audio.");
    }
    if (characterCount > MAX_VOICEOVER_CHARACTERS) {
      throw new ApiError("VALIDATION_FAILED", `Script must be ${MAX_VOICEOVER_CHARACTERS.toLocaleString()} characters or fewer.`);
    }

    const runtime = env();
    const ai = createAiRegistry({ aiMock: runtime.AI_MOCK });
    const voiceId = resolveVoiceoverEngineVoice(body.voiceId, body.language);
    const synthesized = await synthesizeVoiceoverChunks({
      script,
      voiceId,
      language: body.language,
      rate: body.rate,
      style: body.style,
      signal: request.signal,
      synthesize: (input, callOpts) => ai.synthesizeTts(input, callOpts),
    });
    const mastered = await concatenateAndMasterVoiceover({
      chunks: synthesized.chunks,
      aiMock: runtime.AI_MOCK,
      signal: request.signal,
    });

    const id = `vo_${randomUUID().replace(/-/g, "")}`;
    const paths = voiceoverRelPaths(ctx.user.id, id, mastered.extension);
    const createdAt = new Date().toISOString();
    const voice = getVoiceoverVoice(body.voiceId);
    const audioUrl = `/api/tools/voiceover?id=${encodeURIComponent(id)}`;
    const item: VoiceoverHistoryItem = {
      id,
      userId: ctx.user.id,
      voiceId: body.voiceId,
      voiceName: voice.name,
      language: body.language,
      style: body.style,
      rate: body.rate,
      scriptPreview: script.slice(0, 240),
      createdAt,
      durationSeconds: synthesized.seconds,
      chunkCount: synthesized.chunkCount,
      contentType: mastered.contentType,
      extension: mastered.extension,
      audioUrl,
      downloadUrl: `${audioUrl}&download=1`,
    };
    try {
      throwIfRequestAborted(request);
      await storage.writeFile(paths.audioRel, mastered.audio, { contentType: mastered.contentType });
      throwIfRequestAborted(request);
      await storage.writeFile(paths.metaRel, JSON.stringify(item), {
        contentType: "application/json; charset=utf-8",
      });
      throwIfRequestAborted(request);
    } catch (err) {
      await Promise.allSettled([storage.remove(paths.audioRel), storage.remove(paths.metaRel)]);
      throw err;
    }

    return NextResponse.json(
      {
        voiceover: {
          ...item,
          userId: undefined,
          audioUrl,
          downloadUrl: item.downloadUrl,
          provider: synthesized.providers.join(" → ") || (runtime.AI_MOCK ? "mock" : "edge"),
        },
      },
      { status: 201, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}
