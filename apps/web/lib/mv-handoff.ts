export const MV_HANDOFF_STORAGE_KEY = "alice_mv_handoff_v1";

export interface MvHandoffPayload {
  imageDataUrl: string;
  prompt?: string;
  title?: string;
  artist?: string;
  source?: string;
  createdAt: number;
}

export type HandoffStorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function getStorages(customStorage?: HandoffStorageLike | null): HandoffStorageLike[] {
  if (customStorage !== undefined) {
    return customStorage ? [customStorage] : [];
  }
  if (typeof window === "undefined") return [];
  const list: HandoffStorageLike[] = [];
  try {
    if (window.sessionStorage) list.push(window.sessionStorage);
  } catch {
    // ignore storage restriction
  }
  try {
    if (window.localStorage) list.push(window.localStorage);
  } catch {
    // ignore storage restriction
  }
  return list;
}

export function buildMvHandoffUrl(source = "images"): string {
  const params = new URLSearchParams();
  params.set("source", source);
  return `/music-video?${params.toString()}`;
}

export function saveMvHandoff(
  payload: Omit<MvHandoffPayload, "createdAt"> & { createdAt?: number },
  customStorage?: HandoffStorageLike | null,
): boolean {
  const cleanUrl = payload.imageDataUrl?.trim();
  if (!cleanUrl) return false;

  const full: MvHandoffPayload = {
    imageDataUrl: cleanUrl,
    ...(payload.prompt?.trim() ? { prompt: payload.prompt.trim() } : {}),
    ...(payload.title?.trim() ? { title: payload.title.trim() } : {}),
    ...(payload.artist?.trim() ? { artist: payload.artist.trim() } : {}),
    ...(payload.source?.trim() ? { source: payload.source.trim() } : {}),
    createdAt: payload.createdAt ?? Date.now(),
  };
  const raw = JSON.stringify(full);
  const storages = getStorages(customStorage);
  let saved = false;
  for (const s of storages) {
    try {
      s.setItem(MV_HANDOFF_STORAGE_KEY, raw);
      saved = true;
    } catch {
      // fallback to next storage if quota exceeded
    }
  }
  return saved;
}

export function readMvHandoff(
  customStorage?: HandoffStorageLike | null,
): MvHandoffPayload | null {
  const storages = getStorages(customStorage);
  for (const s of storages) {
    try {
      const raw = s.getItem(MV_HANDOFF_STORAGE_KEY);
      if (!raw) continue;
      const parsed = JSON.parse(raw) as Partial<MvHandoffPayload> | null;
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
        ...(typeof parsed.prompt === "string" ? { prompt: parsed.prompt } : {}),
        ...(typeof parsed.title === "string" ? { title: parsed.title } : {}),
        ...(typeof parsed.artist === "string" ? { artist: parsed.artist } : {}),
        ...(typeof parsed.source === "string" ? { source: parsed.source } : {}),
        createdAt: typeof parsed.createdAt === "number" ? parsed.createdAt : Date.now(),
      };
    } catch {
      // malformed JSON -> continue checking fallback
    }
  }
  return null;
}

export function clearMvHandoff(customStorage?: HandoffStorageLike | null): void {
  const storages = getStorages(customStorage);
  for (const s of storages) {
    try {
      s.removeItem(MV_HANDOFF_STORAGE_KEY);
    } catch {
      // ignore
    }
  }
}
