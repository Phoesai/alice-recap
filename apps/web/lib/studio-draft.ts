export const STUDIO_DRAFT_STORAGE_KEY = "alice_studio_draft_v1";

export type DraftApiFailureLike =
  | { ok: true }
  | { ok: false; status?: number; error?: { code?: string | null } | null };

export type DraftStorageLike = Pick<
  Storage,
  "getItem" | "setItem" | "removeItem" | "key" | "length"
>;

/**
 * Returns true when an API call for a restored Step-1 sourceId failed because
 * the server no longer has that source (e.g. HTTP 404 / NOT_FOUND after restart).
 */
export function isMissingSourceNotFound(res: DraftApiFailureLike): boolean {
  if (res.ok) return false;
  return res.status === 404 || res.error?.code === "NOT_FOUND";
}

/**
 * Clears the persisted studio draft key (and any cached resumable upload key
 * tied to `deadSourceId`) from localStorage after a 404 / server restart.
 */
export function clearStaleSourceDraft(
  storage?: DraftStorageLike | null,
  deadSourceId?: string | null,
): void {
  if (!storage) return;
  try {
    storage.removeItem(STUDIO_DRAFT_STORAGE_KEY);
    for (let i = storage.length - 1; i >= 0; i -= 1) {
      const k = storage.key(i);
      if (!k || !k.startsWith("alice_upl:")) continue;
      if (!deadSourceId || storage.getItem(k) === deadSourceId) {
        storage.removeItem(k);
      }
    }
  } catch {
    // ignore storage errors
  }
}
