import { ApiError } from "@alice/core/errors";
import type { VideoAnalyzerResult } from "@alice/ai";
import { storage } from "@alice/pipeline";

export type VideoAnalyzerProject = VideoAnalyzerResult & {
  id: string;
  userId: string;
  sourceName: string;
  sourceUrl?: string;
  createdAt: string;
  updatedAt: string;
  transcriptionProvider: string;
  transcriptStatus: "success" | "failed";
  transcriptError?: string;
};

export type PublicVideoAnalyzerProject = Omit<VideoAnalyzerProject, "userId">;

export function toPublicVideoAnalyzerProject(project: VideoAnalyzerProject): PublicVideoAnalyzerProject {
  return {
    id: project.id,
    title: project.title,
    durationSeconds: project.durationSeconds,
    transcript: project.transcript,
    transcriptLanguage: project.transcriptLanguage,
    provider: project.provider,
    characters: project.characters,
    scenes: project.scenes,
    sourceName: project.sourceName,
    ...(project.sourceUrl ? { sourceUrl: project.sourceUrl } : {}),
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
    transcriptionProvider: project.transcriptionProvider,
    transcriptStatus: project.transcriptStatus ?? (project.transcript ? "success" : "failed"),
    ...(project.transcriptError ? { transcriptError: project.transcriptError } : {}),
  };
}

export type RecentVideoAnalyzerProject = {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  durationSeconds: number;
  characterCount: number;
  sceneCount: number;
  provider: string;
};

function safeOwnerId(userId: string): string {
  return userId.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64) || "local";
}

function projectPrefix(userId: string): string {
  return `video-analyzer/${safeOwnerId(userId)}/`;
}

export function videoAnalyzerProjectRelPath(userId: string, projectId: string): string {
  if (!/^va_[A-Za-z0-9_-]{8,64}$/.test(projectId)) {
    throw new ApiError("NOT_FOUND", "Analyzer project not found.");
  }
  return `${projectPrefix(userId)}${projectId}.json`;
}

export async function readVideoAnalyzerProject(
  userId: string,
  projectId: string,
): Promise<VideoAnalyzerProject> {
  const raw = await storage.readFile(videoAnalyzerProjectRelPath(userId, projectId)).catch(() => null);
  if (!raw) throw new ApiError("NOT_FOUND", "Analyzer project not found.");
  let project: VideoAnalyzerProject;
  try {
    project = JSON.parse(raw.toString("utf8")) as VideoAnalyzerProject;
  } catch {
    throw new ApiError("NOT_FOUND", "Analyzer project data is invalid.");
  }
  if (project.id !== projectId || project.userId !== userId) {
    throw new ApiError("NOT_FOUND", "Analyzer project not found.");
  }
  return project;
}

export async function writeVideoAnalyzerProject(project: VideoAnalyzerProject): Promise<void> {
  await storage.writeFile(videoAnalyzerProjectRelPath(project.userId, project.id), JSON.stringify(project), {
    contentType: "application/json; charset=utf-8",
  });
}

export async function listVideoAnalyzerProjects(userId: string, limit = 20): Promise<RecentVideoAnalyzerProject[]> {
  const prefix = projectPrefix(userId);
  const entries = await storage.list(prefix).catch(() => []);
  const projectFiles = entries
    .filter((entry) => entry.key.startsWith(prefix) && entry.key.endsWith(".json"))
    .sort((a, b) => b.lastModified.getTime() - a.lastModified.getTime())
    .slice(0, Math.max(1, Math.min(200, limit)));
  const projects: RecentVideoAnalyzerProject[] = [];
  for (const entry of projectFiles) {
    try {
      const id = entry.key.slice(prefix.length, -5);
      const project = await readVideoAnalyzerProject(userId, id);
      projects.push({
        id: project.id,
        title: project.title,
        createdAt: project.createdAt,
        updatedAt: project.updatedAt,
        durationSeconds: project.durationSeconds,
        characterCount: project.characters.length,
        sceneCount: project.scenes.length,
        provider: project.provider,
      });
    } catch {
      // Ignore corrupt project entries without making the recent list unavailable.
    }
  }
  return projects;
}
