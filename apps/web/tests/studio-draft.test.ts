import { describe, expect, it } from "vitest";
import {
  clearStaleSourceDraft,
  isMissingSourceNotFound,
  STUDIO_DRAFT_STORAGE_KEY,
} from "@/lib/studio-draft";

function createMemoryStorage(initial: Record<string, string>) {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    get length() {
      return map.size;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    getItem(k: string) {
      return map.get(k) ?? null;
    },
    setItem(k: string, v: string) {
      map.set(k, v);
    },
    removeItem(k: string) {
      map.delete(k);
    },
    snapshot() {
      return Object.fromEntries(map.entries());
    },
  };
}

describe("Studio stale 404 draft auto-recovery helpers", () => {
  it("detects HTTP 404 and NOT_FOUND API errors cleanly", () => {
    expect(isMissingSourceNotFound({ ok: true })).toBe(false);
    expect(isMissingSourceNotFound({ ok: false, status: 404, error: { code: "NOT_FOUND" } })).toBe(
      true,
    );
    expect(isMissingSourceNotFound({ ok: false, status: 404, error: { code: "INTERNAL" } })).toBe(
      true,
    );
    expect(
      isMissingSourceNotFound({ ok: false, status: 400, error: { code: "NOT_FOUND" } }),
    ).toBe(true);
    expect(
      isMissingSourceNotFound({ ok: false, status: 500, error: { code: "INTERNAL" } }),
    ).toBe(false);
  });

  it("clears the dead sourceId draft and matching upload keys without touching unrelated entries", () => {
    const store = createMemoryStorage({
      [STUDIO_DRAFT_STORAGE_KEY]: JSON.stringify({ step: 4, preparedSourceId: "src_dead" }),
      "alice_upl:movie.mp4:1024:1700:AI:VIDEO:1024": "src_dead",
      "alice_upl:other.mp4:2048:1800:PRO:VIDEO:2048": "src_other",
      alice_locale: "my",
    });

    clearStaleSourceDraft(store, "src_dead");
    const snap = store.snapshot();
    expect(snap[STUDIO_DRAFT_STORAGE_KEY]).toBeUndefined();
    expect(snap["alice_upl:movie.mp4:1024:1700:AI:VIDEO:1024"]).toBeUndefined();
    expect(snap["alice_upl:other.mp4:2048:1800:PRO:VIDEO:2048"]).toBe("src_other");
    expect(snap.alice_locale).toBe("my");
  });
});
