import type { HandoffStorageLike } from "./mv-handoff";

export const THUMBNAIL_HANDOFF_STORAGE_KEY = "alice_thumbnail_handoff_v1";

export interface ThumbnailHandoffPayload {
  imageDataUrl: string;
  title?: string;
  badge?: string;
  ratio?: "16:9" | "9:16" | "4:5" | "1:1";
  source?: string;
  createdAt: number;
}

function getStorages(customStorage?: HandoffStorageLike | null): HandoffStorageLike[] {
  if (customStorage !== undefined) {
    return customStorage ? [customStorage] : [];
  }
  if (typeof window === "undefined") return [];
  const list: HandoffStorageLike[] = [];
  try {
    if (window.sessionStorage) list.push(window.sessionStorage);
  } catch {
    // ignore
  }
  try {
    if (window.localStorage) list.push(window.localStorage);
  } catch {
    // ignore
  }
  return list;
}

export function buildThumbnailCreatorHandoffUrl(opts: {
  source?: string;
  ratio?: "16:9" | "9:16" | "4:5" | "1:1";
  title?: string;
  badge?: string;
}): string {
  const params = new URLSearchParams();
  if (opts.source?.trim()) params.set("source", opts.source.trim());
  params.set("ratio", opts.ratio ?? "16:9");
  if (opts.title?.trim()) params.set("title", opts.title.trim());
  if (opts.badge?.trim()) params.set("badge", opts.badge.trim());
  return `/thumbnail?${params.toString()}`;
}

export function saveThumbnailHandoff(
  payload: Omit<ThumbnailHandoffPayload, "createdAt"> & { createdAt?: number },
  customStorage?: HandoffStorageLike | null,
): boolean {
  const cleanUrl = payload.imageDataUrl?.trim();
  if (!cleanUrl) return false;

  const full: ThumbnailHandoffPayload = {
    imageDataUrl: cleanUrl,
    ...(payload.title?.trim() ? { title: payload.title.trim() } : {}),
    ...(payload.badge?.trim() ? { badge: payload.badge.trim() } : {}),
    ...(payload.ratio ? { ratio: payload.ratio } : {}),
    ...(payload.source?.trim() ? { source: payload.source.trim() } : {}),
    createdAt: payload.createdAt ?? Date.now(),
  };

  const raw = JSON.stringify(full);
  const storages = getStorages(customStorage);
  let saved = false;
  for (const s of storages) {
    try {
      s.setItem(THUMBNAIL_HANDOFF_STORAGE_KEY, raw);
      saved = true;
    } catch {
      // ignore quota errors
    }
  }
  return saved;
}

export function readThumbnailHandoff(
  customStorage?: HandoffStorageLike | null,
): ThumbnailHandoffPayload | null {
  const storages = getStorages(customStorage);
  for (const s of storages) {
    try {
      const raw = s.getItem(THUMBNAIL_HANDOFF_STORAGE_KEY);
      if (!raw) continue;
      const parsed = JSON.parse(raw) as Partial<ThumbnailHandoffPayload> | null;
      if (
        !parsed ||
        typeof parsed !== "object" ||
        typeof parsed.imageDataUrl !== "string" ||
        !parsed.imageDataUrl.trim()
      ) {
        continue;
      }
      return {
        imageDataUrl: parsed.imageDataUrl.trim(),
        ...(typeof parsed.title === "string" ? { title: parsed.title } : {}),
        ...(typeof parsed.badge === "string" ? { badge: parsed.badge } : {}),
        ...(parsed.ratio === "16:9" || parsed.ratio === "9:16" || parsed.ratio === "4:5" || parsed.ratio === "1:1"
          ? { ratio: parsed.ratio }
          : {}),
        ...(typeof parsed.source === "string" ? { source: parsed.source } : {}),
        createdAt: typeof parsed.createdAt === "number" ? parsed.createdAt : Date.now(),
      };
    } catch {
      // ignore
    }
  }
  return null;
}

export function clearThumbnailHandoff(customStorage?: HandoffStorageLike | null): void {
  const storages = getStorages(customStorage);
  for (const s of storages) {
    try {
      s.removeItem(THUMBNAIL_HANDOFF_STORAGE_KEY);
    } catch {
      // ignore
    }
  }
}
