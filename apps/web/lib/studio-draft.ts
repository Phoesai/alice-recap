import type { AiEnginePreference } from "@alice/core/ai-gateway";

export const STUDIO_DRAFT_STORAGE_KEY = "alice_studio_draft_v1";

export type StudioStep = 1 | 2 | 3 | 4 | 5;
export const STUDIO_DRAFT_STEP_VERSION = 5;
export type RenderOverrideMode = "auto" | "webcodecs" | "wasm" | "server";
export type AiEngineChoice = AiEnginePreference;

export function isStudioStep(value: unknown): value is StudioStep {
  return value === 1 || value === 2 || value === 3 || value === 4 || value === 5;
}

export function normalizeAiEngineChoice(raw: unknown): AiEngineChoice {
  if (raw === "gemini" || raw === "groq" || raw === "openrouter" || raw === "openai") {
    return raw;
  }
  if (raw === "openai-compat") return "openai";
  return "auto";
}

export function normalizeRenderOverrideMode(raw: unknown): RenderOverrideMode {
  if (raw === "webcodecs" || raw === "wasm" || raw === "server" || raw === "auto") {
    return raw;
  }
  if (raw === "browser") return "webcodecs";
  return "auto";
}

export interface BurmeseLexiconRule {
  from: string;
  to: string;
}

export interface StudioCollapsedUiState {
  advancedSourceOpen: boolean;
  advancedExportOpen: boolean;
  reviewLexiconOpen: boolean;
}

export const DEFAULT_STUDIO_UI_STATE: StudioCollapsedUiState = {
  advancedSourceOpen: false,
  advancedExportOpen: false,
  reviewLexiconOpen: false,
};

/**
 * Maps drafts from the previous 3-step flow to the current 5-step workflow.
 * The old step 3 was Export; steps 4 and 5 are retained for older 5-step drafts.
 */
export function migrateLegacyStudioStep(rawStep: unknown): StudioStep {
  if (rawStep === 1) return 1;
  if (rawStep === 2) return 2;
  if (rawStep === 3 || rawStep === 5) return 4;
  if (rawStep === 4) return 3;
  return 1;
}

export function sanitizeBurmeseLexiconRules(
  rules: ReadonlyArray<{ from?: string; to?: string }> | null | undefined,
): BurmeseLexiconRule[] {
  if (!Array.isArray(rules)) return [];
  const seen = new Set<string>();
  const out: BurmeseLexiconRule[] = [];
  for (const r of rules) {
    const from = (r.from ?? "").trim();
    const to = (r.to ?? "").trim();
    if (!from) continue;
    const key = from.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ from, to });
    if (out.length >= 100) break;
  }
  return out;
}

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
