import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@alice/db";
import { requireLocalSoloOrAuth, isPrismaConnectivityError } from "@/lib/auth";
import { isLocalSoloModeEnabled } from "@/lib/env";
import { jsonError } from "@/lib/http";
import { listLocalSoloJobs } from "@/lib/local-solo-jobs";
import { listVideoAnalyzerProjects } from "@/lib/video-analyzer-store";
import { storage } from "@/lib/storage";

export const dynamic = "force-dynamic";

type HistoryCategory = "job" | "voiceover" | "analyzer";
type HistoryItem = {
  id: string;
  category: HistoryCategory;
  title: string;
  description: string;
  createdAt: string;
  status?: string;
  mode?: string;
  durationSeconds?: number;
  sizeBytes?: number;
  hasDownload: boolean;
  downloadUrl?: string;
};

function safeOwnerId(userId: string): string {
  return userId.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64) || "local";
}

async function getVoiceoverItems(userId: string): Promise<{ items: HistoryItem[]; bytes: number }> {
  const prefix = `voiceovers/${safeOwnerId(userId)}/`;
  const entries = await storage.list(prefix).catch(() => []);
  const metaEntries = entries
    .filter((entry) => entry.key.startsWith(prefix) && entry.key.endsWith(".json"))
    .sort((a, b) => b.lastModified.getTime() - a.lastModified.getTime())
    .slice(0, 100);
  const items: HistoryItem[] = [];
  let bytes = 0;
  for (const entry of metaEntries) {
    const raw = await storage.readFile(entry.key).catch(() => null);
    if (!raw) continue;
    try {
      const meta = JSON.parse(raw.toString("utf8")) as {
        id?: string;
        userId?: string;
        voiceName?: string;
        scriptPreview?: string;
        createdAt?: string;
        durationSeconds?: number;
        extension?: string;
      };
      if (
        !meta.id ||
        !/^vo_[A-Za-z0-9_-]{8,64}$/.test(meta.id) ||
        meta.userId !== userId
      ) continue;
      const audioEntry = entries.find((candidate) => candidate.key === `${prefix}${meta.id}.${meta.extension === "wav" ? "wav" : "mp3"}`);
      if (audioEntry) bytes += audioEntry.size;
      bytes += entry.size;
      items.push({
        id: meta.id,
        category: "voiceover",
        title: meta.voiceName?.trim() || "Voiceover recording",
        description: (meta.scriptPreview ?? "").slice(0, 180),
        createdAt: meta.createdAt ?? entry.lastModified.toISOString(),
        durationSeconds: typeof meta.durationSeconds === "number" ? meta.durationSeconds : undefined,
        sizeBytes: (audioEntry?.size ?? 0) + entry.size,
        hasDownload: Boolean(audioEntry),
        ...(audioEntry ? { downloadUrl: `/api/tools/voiceover?id=${encodeURIComponent(meta.id)}&download=1` } : {}),
      });
    } catch {
      // Ignore incomplete or corrupt metadata so the rest of History stays available.
    }
  }
  return { items, bytes };
}

async function getJobItems(userId: string): Promise<{ items: HistoryItem[]; bytes: number }> {
  const [localResult, localErrorResult] = await Promise.allSettled([
    prisma.job.findMany({
      where: { userId },
      orderBy: { createdAt: "desc" },
      take: 200,
      select: {
        id: true,
        mode: true,
        status: true,
        sourceName: true,
        sourceKind: true,
        sourceSeconds: true,
        outputSeconds: true,
        lang: true,
        sourceSize: true,
        outputBytes: true,
        createdAt: true,
        outputPath: true,
        srtPath: true,
        thumbPath: true,
        postKitPath: true,
      },
    }),
    listLocalSoloJobs(userId, { page: 1, limit: 200 }),
  ]);
  let dbJobs = localResult.status === "fulfilled" ? localResult.value : [];
  let localJobs = localErrorResult.status === "fulfilled" ? localErrorResult.value.items : [];
  if (localResult.status === "rejected") {
    if (!(isLocalSoloModeEnabled() || isPrismaConnectivityError(localResult.reason))) {
      throw localResult.reason;
    }
    dbJobs = [];
  }
  if (localErrorResult.status === "rejected") localJobs = [];

  const dbItems: HistoryItem[] = dbJobs.map((job) => {
    const path = job.outputPath ?? job.srtPath ?? job.thumbPath ?? job.postKitPath;
    const kind = job.outputPath ? "video" : job.srtPath ? "srt" : job.thumbPath ? "thumb" : job.postKitPath ? "postkit" : null;
    const sizeBytes = Number(job.sourceSize ?? 0n) + Number(job.outputBytes ?? 0n);
    return {
      id: job.id,
      category: "job",
      title: job.sourceName?.trim() || `${job.mode} video job`,
      description: `${job.mode} · ${job.sourceKind}${job.lang ? ` · ${job.lang.toUpperCase()}` : ""}`,
      createdAt: job.createdAt.toISOString(),
      status: job.status,
      mode: job.mode,
      durationSeconds: job.outputSeconds ?? job.sourceSeconds ?? undefined,
      sizeBytes,
      hasDownload: Boolean(path && kind),
      ...(path && kind ? { downloadUrl: `/api/jobs/${encodeURIComponent(job.id)}/download-url?kind=${kind}` } : {}),
    };
  });
  const localItems: HistoryItem[] = localJobs.map((job) => {
    const canDownload = Boolean(job.hasVideo || job.hasSrt || job.hasThumb || job.hasPostKit);
    const kind = job.hasVideo ? "video" : job.hasSrt ? "srt" : job.hasThumb ? "thumb" : job.hasPostKit ? "postkit" : null;
    const sourceBytes = Number(job.sourceSize ?? job.sourceReceived ?? 0);
    return {
      id: job.id,
      category: "job",
      title: job.sourceName?.trim() || `${job.mode} video job`,
      description: `${job.mode} · ${job.sourceKind}${job.lang ? ` · ${job.lang.toUpperCase()}` : ""}`,
      createdAt: new Date(job.createdAt).toISOString(),
      status: job.status,
      mode: job.mode,
      durationSeconds: job.outputSeconds ?? job.sourceSeconds ?? undefined,
      sizeBytes: sourceBytes,
      hasDownload: canDownload,
      ...(kind ? { downloadUrl: `/api/jobs/${encodeURIComponent(job.id)}/download-url?kind=${kind}` } : {}),
    };
  });
  const items = [...dbItems, ...localItems];
  const localBytes = await Promise.all(localJobs.map(async (job) => {
    const files = await storage.list(`jobs/${job.id}/`).catch(() => []);
    return files.reduce((sum, file) => sum + file.size, 0);
  }));
  const dbBytes = dbJobs.reduce((sum, job) => sum + Number(job.sourceSize ?? 0n) + Number(job.outputBytes ?? 0n), 0);
  return { items, bytes: dbBytes + localBytes.reduce((sum, item) => sum + item, 0) };
}

export async function GET(request: NextRequest) {
  try {
    const ctx = await requireLocalSoloOrAuth(request);
    const [jobs, voiceovers, analyzerProjects] = await Promise.all([
      getJobItems(ctx.user.id),
      getVoiceoverItems(ctx.user.id),
      listVideoAnalyzerProjects(ctx.user.id, 200),
    ]);
    const analyzerEntries = await storage.list(`video-analyzer/${safeOwnerId(ctx.user.id)}/`).catch(() => []);
    const analyzerBytes = analyzerEntries.reduce((sum, item) => sum + item.size, 0);
    const analyzerItems: HistoryItem[] = analyzerProjects.map((project) => {
      const projectPath = `video-analyzer/${safeOwnerId(ctx.user.id)}/${project.id}.json`;
      return {
        id: project.id,
        category: "analyzer",
        title: project.title,
        description: `${project.sceneCount} scenes · ${project.characterCount} characters`,
        createdAt: project.createdAt,
        durationSeconds: project.durationSeconds,
        sizeBytes: analyzerEntries.find((item) => item.key === projectPath)?.size ?? 0,
        hasDownload: true,
        downloadUrl: `/api/tools/video-analyzer?id=${encodeURIComponent(project.id)}&download=1`,
      };
    });
    let items = [...jobs.items, ...voiceovers.items, ...analyzerItems];

    const params = request.nextUrl.searchParams;
    const category = params.get("category") ?? "all";
    const query = (params.get("q") ?? "").trim().toLocaleLowerCase();
    const sort = params.get("sort") ?? "newest";
    if (category !== "all" && ["job", "voiceover", "analyzer"].includes(category)) {
      items = items.filter((item) => item.category === category);
    }
    if (query) {
      items = items.filter((item) => `${item.title} ${item.description} ${item.status ?? ""} ${item.mode ?? ""}`.toLocaleLowerCase().includes(query));
    }
    items.sort((a, b) => {
      if (sort === "oldest") return Date.parse(a.createdAt) - Date.parse(b.createdAt);
      if (sort === "name") return a.title.localeCompare(b.title);
      return Date.parse(b.createdAt) - Date.parse(a.createdAt);
    });
    const limit = Math.max(1, Math.min(200, Number.parseInt(params.get("limit") ?? "100", 10) || 100));
    const usedBytes = jobs.bytes + voiceovers.bytes + analyzerBytes;
    const quotaBytes = ctx.wallet.planId === "free" ? 2 * 1024 ** 3 : 20 * 1024 ** 3;

    return NextResponse.json({
      items: items.slice(0, limit),
      total: items.length,
      storage: {
        usedBytes,
        quotaBytes,
        projectCount: jobs.items.length + voiceovers.items.length + analyzerItems.length,
        categories: {
          jobs: jobs.items.length,
          voiceovers: voiceovers.items.length,
          analyzers: analyzerItems.length,
        },
      },
    }, { status: 200, headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return jsonError(err);
  }
}
