import fs from "node:fs/promises";
import path from "node:path";
import { createAiRegistry, type Segment } from "@alice/ai";
import { isUnlimitedAdmin } from "@alice/core/credit";
import { ApiError } from "@alice/core/errors";
import { remapSegmentsToRecapTimeline, segmentsToSrt } from "@alice/core/pipeline";
import { prisma } from "@alice/db";
import { defaultMediaTools, resolveUserKeysFromDb, type JobScriptData } from "@alice/pipeline";
import { env } from "@/lib/env";
import { getLinkSourceMediaAbsPath, readLinkSource } from "@/lib/link-sources";
import { randomToken } from "@/lib/session";
import { resolveSafeStoragePath } from "@/lib/storage";

export type SourcePrepMode = "MANUAL" | "SUBTITLE" | "AI" | "PRO";
export type SourcePrepStatus = "IDLE" | "RUNNING" | "READY" | "FAILED";
export type SourcePrepStage = "probe" | "extract" | "transcribe" | "translate" | "recap-script";

export type SourcePrepManifest = {
  sourceId: string;
  userId: string;
  mode: SourcePrepMode;
  lang: "my" | "en";
  status: SourcePrepStatus;
  stage: SourcePrepStage;
  completedStages: SourcePrepStage[];
  durationSeconds: number | null;
  sourceLanguage: string | null;
  lineCount: number;
  sampleCaption: string | null;
  hasSrt: boolean;
  script?: JobScriptData;
  errorCode: string | null;
  errorMessage: string | null;
  updatedAt: string;
};

type CachedSttData = {
  language: string;
  segments: Segment[];
  provider: string;
};

const activePrepControllers = new Map<string, AbortController>();
const activePrepKeys = new Map<string, string>();

function prepPaths(userId: string, sourceId: string, mode?: SourcePrepMode, lang?: "my" | "en") {
  const baseDir = path.posix.join("sources", userId);
  const manifestRel = path.posix.join(baseDir, `${sourceId}.prep.json`);
  const wavRel = path.posix.join(baseDir, `${sourceId}.wav`);
  const sttRel = path.posix.join(baseDir, `${sourceId}.stt.json`);
  const modeLangRel =
    mode && lang ? path.posix.join(baseDir, `${sourceId}.prep.${mode}.${lang}.json`) : null;
  const srtRel =
    mode && lang ? path.posix.join(baseDir, `${sourceId}.${mode}.${lang}.srt`) : null;

  return {
    manifestAbs: resolveSafeStoragePath(manifestRel),
    wavAbs: resolveSafeStoragePath(wavRel),
    sttAbs: resolveSafeStoragePath(sttRel),
    modeLangAbs: modeLangRel ? resolveSafeStoragePath(modeLangRel) : null,
    srtAbs: srtRel ? resolveSafeStoragePath(srtRel) : null,
  };
}

async function writeJsonAtomic(absPath: string, data: unknown): Promise<void> {
  await fs.mkdir(path.dirname(absPath), { recursive: true });
  const tmp = `${absPath}.${randomToken(4)}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(data), "utf8");
  await fs.rename(tmp, absPath);
}

async function readJsonSafe<T>(absPath: string | null): Promise<T | null> {
  if (!absPath) return null;
  const raw = await fs.readFile(absPath, "utf8").catch(() => null);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function pickSampleCaption(script: JobScriptData | undefined): {
  lineCount: number;
  sampleCaption: string | null;
} {
  const segs = script?.segments ?? [];
  const lines = segs
    .map((s) => (s.translated ?? s.text ?? "").trim())
    .filter(Boolean);
  if (lines.length > 0) {
    return { lineCount: lines.length, sampleCaption: lines[0] ?? null };
  }
  const beats = (script?.recap?.keep ?? [])
    .map((k) => (k.narration ?? "").trim())
    .filter(Boolean);
  if (beats.length > 0) {
    return { lineCount: beats.length, sampleCaption: beats[0] ?? null };
  }
  return { lineCount: 0, sampleCaption: null };
}

export async function readSourcePrep(
  userId: string,
  sourceId: string,
): Promise<SourcePrepManifest | null> {
  await readLinkSource(userId, sourceId);
  const { manifestAbs } = prepPaths(userId, sourceId);
  return readJsonSafe<SourcePrepManifest>(manifestAbs);
}

export async function readSourcePrepSrt(
  userId: string,
  sourceId: string,
): Promise<{ srtText: string; fileName: string } | null> {
  const src = await readLinkSource(userId, sourceId);
  const manifest = await readSourcePrep(userId, sourceId);
  if (!manifest?.hasSrt) return null;
  const { srtAbs } = prepPaths(userId, sourceId, manifest.mode, manifest.lang);
  if (!srtAbs) return null;
  const srtText = await fs.readFile(srtAbs, "utf8").catch(() => null);
  if (!srtText) return null;
  const baseName = (src.title ?? "subtitles").replace(/\.[^./\\]+$/, "");
  return {
    srtText,
    fileName: `${baseName}.${manifest.lang}.srt`,
  };
}

export function toPublicPrep(m: SourcePrepManifest | null) {
  if (!m) return null;
  return {
    sourceId: m.sourceId,
    mode: m.mode,
    lang: m.lang,
    status: m.status,
    stage: m.stage,
    completedStages: m.completedStages,
    durationSeconds: m.durationSeconds,
    sourceLanguage: m.sourceLanguage,
    lineCount: m.lineCount,
    sampleCaption: m.sampleCaption,
    hasSrt: m.hasSrt,
    errorCode: m.errorCode,
    errorMessage: m.errorMessage,
    updatedAt: m.updatedAt,
  };
}

export async function startSourcePrep(opts: {
  userId: string;
  sourceId: string;
  mode: SourcePrepMode;
  lang: "my" | "en";
  forceRetry?: boolean;
}): Promise<SourcePrepManifest> {
  const source = await readLinkSource(opts.userId, opts.sourceId);
  if (source.status !== "READY") {
    throw new ApiError("JOB_NOT_READY", "Source media is still preparing.");
  }

  const paths = prepPaths(opts.userId, opts.sourceId, opts.mode, opts.lang);
  const targetKey = `${opts.sourceId}:${opts.mode}:${opts.lang}`;

  // If this exact mode+lang prep is already running, return current manifest
  const currentRunning = activePrepKeys.get(opts.sourceId);
  if (currentRunning === targetKey && !opts.forceRetry) {
    const cur = await readJsonSafe<SourcePrepManifest>(paths.manifestAbs);
    if (cur && cur.status === "RUNNING") return cur;
  }

  // Return immediately if exact mode+lang checkpoint already succeeded
  if (!opts.forceRetry && paths.modeLangAbs) {
    const cached = await readJsonSafe<SourcePrepManifest>(paths.modeLangAbs);
    if (cached && cached.status === "READY") {
      await writeJsonAtomic(paths.manifestAbs, cached);
      return cached;
    }
  }

  // Abort any superseded prep on the same sourceId
  activePrepControllers.get(opts.sourceId)?.abort();
  const controller = new AbortController();
  activePrepControllers.set(opts.sourceId, controller);
  activePrepKeys.set(opts.sourceId, targetKey);

  const initial: SourcePrepManifest = {
    sourceId: opts.sourceId,
    userId: opts.userId,
    mode: opts.mode,
    lang: opts.lang,
    status: "RUNNING",
    stage: "extract",
    completedStages: [],
    durationSeconds: source.durationSeconds,
    sourceLanguage: null,
    lineCount: 0,
    sampleCaption: null,
    hasSrt: false,
    errorCode: null,
    errorMessage: null,
    updatedAt: new Date().toISOString(),
  };
  await writeJsonAtomic(paths.manifestAbs, initial);

  const runAsync = async () => {
    const cfg = env();
    const aiMock = cfg.AI_MOCK;
    const ai = createAiRegistry({ aiMock });
    const signal = controller.signal;
    const { mediaAbs } = getLinkSourceMediaAbsPath(opts.userId, opts.sourceId);

    const state: SourcePrepManifest = { ...initial };
    const saveProgress = async (patch: Partial<SourcePrepManifest>) => {
      Object.assign(state, patch, { updatedAt: new Date().toISOString() });
      await writeJsonAtomic(paths.manifestAbs, state);
    };

    try {
      if (signal.aborted) return;

      // 1. Probe + Extract 16 kHz audio (reused across all modes/langs)
      const wavStat = await fs.stat(paths.wavAbs).catch(() => null);
      if (!wavStat?.isFile() || wavStat.size <= 0) {
        const probeRes = await defaultMediaTools.probe({
          absPath: mediaAbs,
          sourceKind: source.sourceKind === "AUDIO" ? "AUDIO" : "VIDEO",
          durationHintSec: source.durationSeconds,
          maxLenMin: 240,
          aiMock,
          signal,
        });
        state.durationSeconds = probeRes.durationSeconds;
        state.completedStages = ["probe"];
        await saveProgress({ stage: "extract" });

        await defaultMediaTools.extractAudio({
          sourceAbsPath: mediaAbs,
          outAudioAbsPath: paths.wavAbs,
          sourceKind: source.sourceKind === "AUDIO" ? "AUDIO" : "VIDEO",
          aiMock,
          signal,
        });
      }
      state.completedStages = ["probe", "extract"];
      await saveProgress({ stage: "transcribe" });
      if (signal.aborted) return;

      // 2. Check user eligibility / keys before running STT + LLM
      const user = await prisma.user.findUnique({ where: { id: opts.userId } });
      if (!user || user.banned) {
        await saveProgress({ status: "READY", stage: "extract" });
        return;
      }

      const plan = await prisma.plan.findUnique({ where: { id: user.planId } });
      const admin = isUnlimitedAdmin(user);
      const userKeys =
        opts.mode === "MANUAL" ? await resolveUserKeysFromDb(prisma, opts.userId) : undefined;

      if (opts.mode === "MANUAL") {
        const hasSttKey = Boolean(userKeys?.groq || userKeys?.assemblyai);
        if (!aiMock && !hasSttKey) {
          await saveProgress({ status: "READY", stage: "extract" });
          return;
        }
      } else {
        const manualOnly = plan ? plan.id === "free" : false;
        const canPaid = admin || (!manualOnly && user.credits > 0);
        if (!canPaid) {
          await saveProgress({ status: "READY", stage: "extract" });
          return;
        }
      }

      // 3. Transcribe (reused from .stt.json across mode/lang changes!)
      let stt = await readJsonSafe<CachedSttData>(paths.sttAbs);
      if (!stt || !Array.isArray(stt.segments) || stt.segments.length === 0) {
        const audioBuf = await fs.readFile(paths.wavAbs);
        const sttRes = await ai.transcribe(
          {
            audio: audioBuf,
            durationHintSec: state.durationSeconds ?? 60,
          },
          { mode: opts.mode, userKeys, signal },
        );
        stt = {
          language: sttRes.language,
          segments: sttRes.segments,
          provider: sttRes.provider,
        };
        await writeJsonAtomic(paths.sttAbs, stt);
      }

      if (signal.aborted) return;
      state.sourceLanguage = stt.language;
      state.completedStages = ["probe", "extract", "transcribe"];

      let script: JobScriptData = {
        sourceLanguage: stt.language,
        segments: stt.segments,
      };

      // Write source-language SRT checkpoint immediately
      if (paths.srtAbs) {
        const rawSrt = segmentsToSrt(stt.segments, stt.language);
        await fs.writeFile(paths.srtAbs, rawSrt, "utf8");
        state.hasSrt = true;
      }

      // For MANUAL mode without user LLM key, stop cleanly after transcribe with downloadable .srt
      if (opts.mode === "MANUAL") {
        const hasLlmKey = Boolean(userKeys?.gemini || userKeys?.openrouter);
        if (!aiMock && !hasLlmKey) {
          const preview = pickSampleCaption(script);
          state.script = script;
          await saveProgress({
            status: "READY",
            stage: "transcribe",
            lineCount: preview.lineCount,
            sampleCaption: preview.sampleCaption,
          });
          if (paths.modeLangAbs) await writeJsonAtomic(paths.modeLangAbs, state);
          return;
        }
      }

      // 4. Translate (unless PRO direct Gemini story recap skips separate translate)
      const proCanDirect =
        opts.mode === "PRO" && (aiMock || Boolean(process.env.GEMINI_API_KEY?.trim()));

      if (!proCanDirect) {
        await saveProgress({ stage: "translate" });
        const trRes = await ai.translate(
          {
            segments: stt.segments,
            from: stt.language || "en",
            to: opts.lang,
            style: opts.mode === "SUBTITLE" ? "literal" : "recap",
          },
          { mode: opts.mode, userKeys, signal },
        );
        if (signal.aborted) return;
        script = {
          sourceLanguage: stt.language,
          segments: trRes.segments,
        };
        state.completedStages = ["probe", "extract", "transcribe", "translate"];

        if (paths.srtAbs) {
          const trSrt = segmentsToSrt(trRes.segments, opts.lang);
          await fs.writeFile(paths.srtAbs, trSrt, "utf8");
          state.hasSrt = true;
        }
      }

      // 5. Recap script planning for AI / PRO
      if (opts.mode === "AI" || opts.mode === "PRO") {
        await saveProgress({ stage: "recap-script" });
        const isPro = opts.mode === "PRO";
        const sourceSegments = script.segments ?? stt.segments;
        const durationSec = state.durationSeconds ?? 60;

        const keyframes =
          isPro && source.sourceKind !== "AUDIO" && defaultMediaTools.extractKeyframes
            ? await defaultMediaTools
                .extractKeyframes({
                  sourceAbsPath: mediaAbs,
                  durationSeconds: durationSec,
                  maxFrames: 14,
                  aiMock,
                  signal,
                })
                .catch(() => [])
            : [];

        const planRes = await ai.planRecap(
          {
            segments: sourceSegments,
            durationSeconds: durationSec,
            mode: isPro ? "PRO" : "AI",
            lang: opts.lang,
            keyframes,
            titleHint: source.title ?? undefined,
          },
          { signal },
        );
        if (signal.aborted) return;

        script = { ...script, recap: planRes };
        if (isPro) {
          const recapSegs = remapSegmentsToRecapTimeline(planRes, sourceSegments, opts.lang);
          planRes.narrationSegments = recapSegs;
          script = {
            sourceLanguage: stt.language,
            sourceSegments,
            segments: recapSegs,
            recap: planRes,
          };
        }

        if (paths.srtAbs) {
          const finalSrt = segmentsToSrt(script.segments ?? [], opts.lang);
          await fs.writeFile(paths.srtAbs, finalSrt, "utf8");
          state.hasSrt = true;
        }
        state.completedStages = [
          "probe",
          "extract",
          "transcribe",
          ...(proCanDirect ? ([] as SourcePrepStage[]) : (["translate"] as SourcePrepStage[])),
          "recap-script",
        ];
      }

      const preview = pickSampleCaption(script);
      state.script = script;
      await saveProgress({
        status: "READY",
        lineCount: preview.lineCount,
        sampleCaption: preview.sampleCaption,
        errorCode: null,
        errorMessage: null,
      });
      if (paths.modeLangAbs) {
        await writeJsonAtomic(paths.modeLangAbs, state);
      }
    } catch (err) {
      if (signal.aborted || (err instanceof DOMException && err.name === "AbortError")) {
        return;
      }
      const apiErr = err instanceof ApiError ? err : null;
      await saveProgress({
        status: "FAILED",
        errorCode: apiErr?.code ?? "INTERNAL",
        errorMessage: apiErr?.message ?? (err instanceof Error ? err.message : "Preparation failed."),
      }).catch(() => {});
    } finally {
      if (activePrepControllers.get(opts.sourceId) === controller) {
        activePrepControllers.delete(opts.sourceId);
        activePrepKeys.delete(opts.sourceId);
      }
    }
  };

  setImmediate(() => {
    void runAsync();
  });

  return initial;
}

export async function copySourcePrepToJob(opts: {
  userId: string;
  sourceId: string;
  jobId: string;
  mode: string;
  lang: string;
}): Promise<{
  hasAudio: boolean;
  prepCopied: boolean;
  srtPath: string | null;
  script: JobScriptData | null;
}> {
  const mode = (["MANUAL", "SUBTITLE", "AI", "PRO"].includes(opts.mode)
    ? opts.mode
    : "MANUAL") as SourcePrepMode;
  const lang = opts.lang === "en" ? "en" : "my";

  // Abort any in-flight prep for this source before moving source files
  activePrepControllers.get(opts.sourceId)?.abort();
  activePrepControllers.delete(opts.sourceId);
  activePrepKeys.delete(opts.sourceId);

  const paths = prepPaths(opts.userId, opts.sourceId, mode, lang);
  const jobDirAbs = resolveSafeStoragePath(path.posix.join("jobs", opts.jobId));
  await fs.mkdir(jobDirAbs, { recursive: true });

  let hasAudio = false;
  const wavStat = await fs.stat(paths.wavAbs).catch(() => null);
  if (wavStat?.isFile() && wavStat.size > 0) {
    const jobAudioAbs = path.join(jobDirAbs, "audio.wav");
    try {
      await fs.rename(paths.wavAbs, jobAudioAbs);
    } catch {
      await fs.copyFile(paths.wavAbs, jobAudioAbs);
    }
    hasAudio = true;
  }

  let srtPath: string | null = null;
  if (paths.srtAbs) {
    const srtStat = await fs.stat(paths.srtAbs).catch(() => null);
    if (srtStat?.isFile() && srtStat.size > 0) {
      const jobSrtRel = path.posix.join("jobs", opts.jobId, "subtitles.srt");
      const jobSrtAbs = resolveSafeStoragePath(jobSrtRel);
      await fs.copyFile(paths.srtAbs, jobSrtAbs);
      srtPath = jobSrtRel;
    }
  }

  const cachedModeLang = await readJsonSafe<SourcePrepManifest>(paths.modeLangAbs);
  const cachedStt = await readJsonSafe<CachedSttData>(paths.sttAbs);

  let prepCopied = false;
  let script: JobScriptData | null = null;

  if (cachedModeLang?.status === "READY" && cachedModeLang.script) {
    script = cachedModeLang.script;
    await writeJsonAtomic(path.join(jobDirAbs, "prep.json"), {
      mode,
      lang,
      completedStages: cachedModeLang.completedStages,
      durationSeconds: cachedModeLang.durationSeconds,
      sourceLanguage: cachedModeLang.sourceLanguage,
      script: cachedModeLang.script,
    });
    prepCopied = true;
  } else if (cachedStt && Array.isArray(cachedStt.segments) && cachedStt.segments.length > 0) {
    script = {
      sourceLanguage: cachedStt.language,
      segments: cachedStt.segments,
    };
    await writeJsonAtomic(path.join(jobDirAbs, "prep.json"), {
      mode,
      lang,
      completedStages: hasAudio ? ["probe", "extract", "transcribe"] : ["probe", "transcribe"],
      durationSeconds: cachedModeLang?.durationSeconds ?? null,
      sourceLanguage: cachedStt.language,
      script,
    });
    prepCopied = true;
  } else if (hasAudio) {
    await writeJsonAtomic(path.join(jobDirAbs, "prep.json"), {
      mode,
      lang,
      completedStages: ["probe", "extract"],
      durationSeconds: null,
      sourceLanguage: null,
      script: null,
    });
    prepCopied = true;
  }

  return { hasAudio, prepCopied, srtPath, script };
}
