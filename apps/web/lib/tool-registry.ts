/**
 * ALICE Recap — Single Source of Truth for all 9 Creator Studio Tools & Workflows.
 * Pure client/SSR-safe registry + recent-tool tracker in localStorage (`alice_recent_tools_v1`).
 */

export const TOOL_CATEGORIES = ["video", "audio", "visual", "workspace"] as const;
export type ToolCategory = (typeof TOOL_CATEGORIES)[number];

export type ToolBadge = "$0" | "BYOK" | "Core" | "Free";

export const CREATOR_TOOL_IDS = [
  "studio",
  "music-video",
  "splitter",
  "analyzer",
  "voices",
  "thumbnail",
  "images",
  "creator",
  "library",
  "thumbnail"
  "creator"
  "library"
  "web";
] as const;

export type CreatorToolId = (typeof CREATOR_TOOL_IDS)[number];

export interface ToolHandoffLink {
  toolId: CreatorToolId;
  href: string;
  i18nTitleKey: string;
}

export interface CreatorTool {
  id: CreatorToolId;
  href: string;
  category: ToolCategory;
  i18nTitleKey: string;
  i18nDescKey: string;
  badge: ToolBadge;
  nextSteps: readonly ToolHandoffLink[];
}

export const CREATOR_TOOLS: readonly CreatorTool[] = [
  {
    id: "studio",
    href: "/studio",
    category: "video",
    i18nTitleKey: "hub.tool.studio.title",
    i18nDescKey: "hub.tool.studio.desc",
    badge: "Core",
    nextSteps: [
      { toolId: "thumbnail", href: "/thumbnail", i18nTitleKey: "hub.tool.thumbnail.title" },
      { toolId: "splitter", href: "/splitter", i18nTitleKey: "hub.tool.splitter.title" },
      { toolId: "library", href: "/library", i18nTitleKey: "hub.tool.library.title" },
    ],
  },
  {
    id: "music-video",
    href: "/music-video",
    category: "video",
    i18nTitleKey: "hub.tool.music-video.title",
    i18nDescKey: "hub.tool.music-video.desc",
    badge: "$0",
    nextSteps: [
      { toolId: "thumbnail", href: "/thumbnail", i18nTitleKey: "hub.tool.thumbnail.title" },
      { toolId: "images", href: "/images", i18nTitleKey: "hub.tool.images.title" },
      { toolId: "creator", href: "/creator", i18nTitleKey: "hub.tool.creator.title" },
    ],
  },
  {
    id: "splitter",
    href: "/splitter",
    category: "video",
    i18nTitleKey: "hub.tool.splitter.title",
    i18nDescKey: "hub.tool.splitter.desc",
    badge: "$0",
    nextSteps: [
      { toolId: "studio", href: "/studio", i18nTitleKey: "hub.tool.studio.title" },
      { toolId: "thumbnail", href: "/thumbnail", i18nTitleKey: "hub.tool.thumbnail.title" },
    ],
  },
  {
    id: "analyzer",
    href: "/tools/analyzer",
    category: "video",
    i18nTitleKey: "hub.tool.analyzer.title",
    i18nDescKey: "hub.tool.analyzer.desc",
    badge: "BYOK",
    nextSteps: [
      { toolId: "creator", href: "/creator", i18nTitleKey: "hub.tool.creator.title" },
      { toolId: "studio", href: "/studio", i18nTitleKey: "hub.tool.studio.title" },
    ],
  },
  {
    id: "voices",
    href: "/tools/voice",
    category: "audio",
    i18nTitleKey: "hub.tool.voices.title",
    i18nDescKey: "hub.tool.voices.desc",
    badge: "$0",
    nextSteps: [
      { toolId: "studio", href: "/studio", i18nTitleKey: "hub.tool.studio.title" },
      { toolId: "creator", href: "/creator", i18nTitleKey: "hub.tool.creator.title" },
    ],
  },
  {
    id: "thumbnail",
    href: "/thumbnail",
    category: "visual",
    i18nTitleKey: "hub.tool.thumbnail.title",
    i18nDescKey: "hub.tool.thumbnail.desc",
    badge: "$0",
    nextSteps: [
      { toolId: "studio", href: "/studio", i18nTitleKey: "hub.tool.studio.title" },
      { toolId: "library", href: "/library", i18nTitleKey: "hub.tool.library.title" },
    ],
  },
  {
    id: "images",
    href: "/images",
    category: "visual",
    i18nTitleKey: "hub.tool.images.title",
    i18nDescKey: "hub.tool.images.desc",
    badge: "BYOK",
    nextSteps: [
      { toolId: "thumbnail", href: "/thumbnail", i18nTitleKey: "hub.tool.thumbnail.title" },
      { toolId: "studio", href: "/studio", i18nTitleKey: "hub.tool.studio.title" },
    ],
  },
  {
    id: "creator",
    href: "/creator",
    category: "visual",
    i18nTitleKey: "hub.tool.creator.title",
    i18nDescKey: "hub.tool.creator.desc",
    badge: "BYOK",
    nextSteps: [
      { toolId: "images", href: "/images", i18nTitleKey: "hub.tool.images.title" },
      { toolId: "thumbnail", href: "/thumbnail", i18nTitleKey: "hub.tool.thumbnail.title" },
      { toolId: "voices", href: "/tools/voice", i18nTitleKey: "hub.tool.voices.title" },
    ],
  },
  {
    id: "web",
    href: "/web",
    category: "workspace",
    i18nTitleKey: "hub.tool.web.title",
    i18nDescKey: "hub.tool.web.desc",
    badge: "Free",
    nextSteps: [
      { toolId: "studio", href: "/studio", i18nTitleKey: "hub.tool.studio.title" },
      { toolId: "voices", href: "/tools/voice", i18nTitleKey: "hub.tool.voices.title" },
    ],
  },
  {
    id: "library",
    href: "/library",
    category: "workspace",
    i18nTitleKey: "hub.tool.library.title",
    i18nDescKey: "hub.tool.library.desc",
    badge: "Core",
    nextSteps: [
      { toolId: "studio", href: "/studio", i18nTitleKey: "hub.tool.studio.title" },
      { toolId: "thumbnail", href: "/thumbnail", i18nTitleKey: "hub.tool.thumbnail.title" },
    ],
  },
];

const TOOL_BY_ID = new Map<string, CreatorTool>(CREATOR_TOOLS.map((t) => [t.id, t]));

export function getToolById(id: string): CreatorTool | null {
  return TOOL_BY_ID.get(id) ?? null;
}

export function filterToolsByCategory(category: ToolCategory | "all"): CreatorTool[] {
  if (category === "all") return [...CREATOR_TOOLS];
  return CREATOR_TOOLS.filter((tool) => tool.category === category);
}

export function groupToolsByCategory(): Record<ToolCategory, CreatorTool[]> {
  return {
    video: CREATOR_TOOLS.filter((t) => t.category === "video"),
    audio: CREATOR_TOOLS.filter((t) => t.category === "audio"),
    visual: CREATOR_TOOLS.filter((t) => t.category === "visual"),
    workspace: CREATOR_TOOLS.filter((t) => t.category === "workspace"),
  };
}

export function isRouteActive(pathname: string, href: string): boolean {
  const cleanPath = pathname.split("?")[0] || "/";
  if (href === "/") return cleanPath === "/";
  return cleanPath === href || cleanPath.startsWith(`${href}/`);
}

export function findToolByPath(pathname: string): CreatorTool | null {
  const cleanPath = pathname.split("?")[0] || "/";
  for (const tool of CREATOR_TOOLS) {
    if (isRouteActive(cleanPath, tool.href)) {
      return tool;
    }
  }
  return null;
}

export const RECENT_TOOLS_STORAGE_KEY = "alice_recent_tools_v1";
export const MAX_RECENT_TOOLS = 3;

export type RecentToolsStorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function resolveStorage(storage?: RecentToolsStorageLike | null): RecentToolsStorageLike | null {
  if (storage !== undefined) return storage;
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function sanitizeRecentIds(raw: unknown): CreatorToolId[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<CreatorToolId>();
  const out: CreatorToolId[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const tool = TOOL_BY_ID.get(item);
    if (!tool || seen.has(tool.id)) continue;
    seen.add(tool.id);
    out.push(tool.id);
    if (out.length >= MAX_RECENT_TOOLS) break;
  }
  return out;
}

export function readRecentToolIds(storage?: RecentToolsStorageLike | null): CreatorToolId[] {
  const target = resolveStorage(storage);
  if (!target) return [];
  try {
    const raw = target.getItem(RECENT_TOOLS_STORAGE_KEY);
    if (!raw) return [];
    return sanitizeRecentIds(JSON.parse(raw));
  } catch {
    return [];
  }
}

export function recordRecentTool(
  toolId: string,
  storage?: RecentToolsStorageLike | null,
): CreatorToolId[] {
  const tool = TOOL_BY_ID.get(toolId);
  const current = readRecentToolIds(storage);
  if (!tool) return current;

  const next = sanitizeRecentIds([tool.id, ...current]);
  const target = resolveStorage(storage);
  if (target) {
    try {
      target.setItem(RECENT_TOOLS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore localStorage quota errors
    }
  }
  return next;
}

export function getRecentTools(storage?: RecentToolsStorageLike | null): CreatorTool[] {
  return readRecentToolIds(storage)
    .map((id) => TOOL_BY_ID.get(id))
    .filter((t): t is CreatorTool => Boolean(t));
}
