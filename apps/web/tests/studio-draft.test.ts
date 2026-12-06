import React from "react";
import fs from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import {
  clearStaleSourceDraft,
  DEFAULT_STUDIO_UI_STATE,
  isMissingSourceNotFound,
  migrateLegacyStudioStep,
  normalizeRenderOverrideMode,
  sanitizeBurmeseLexiconRules,
  STUDIO_DRAFT_STORAGE_KEY,
} from "@/lib/studio-draft";
import { ByokLocalDrawer } from "@/components/ByokLocalDrawer";
import { RenderEnginePicker } from "@/components/RenderEnginePicker";
import { StudioWizard } from "@/components/StudioWizard";
import { LookEditor } from "@/components/LookEditor";
import { DEFAULT_LOOK } from "@alice/core/look";
import { dictionary } from "@/lib/i18n";

const webRequire = createRequire(new URL("../package.json", import.meta.url));
const { renderToStaticMarkup } = webRequire("react-dom/server") as typeof import("react-dom/server");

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

describe("Studio stale 404 draft recovery & five-step workflow", () => {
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

  it("defaults advanced Studio drawers to collapsed, migrates legacy steps, and sanitizes Burmese lexicon rules", () => {
    expect(DEFAULT_STUDIO_UI_STATE).toEqual({
      advancedSourceOpen: false,
      advancedExportOpen: false,
      reviewLexiconOpen: false,
    });

    expect(migrateLegacyStudioStep(1)).toBe(1);
    expect(migrateLegacyStudioStep(2)).toBe(2);
    expect(migrateLegacyStudioStep(3)).toBe(4);
    expect(migrateLegacyStudioStep(4)).toBe(3);
    expect(migrateLegacyStudioStep(5)).toBe(4);
    expect(migrateLegacyStudioStep(99)).toBe(1);
    expect(migrateLegacyStudioStep(undefined)).toBe(1);

    expect(normalizeRenderOverrideMode("browser")).toBe("webcodecs");
    expect(normalizeRenderOverrideMode("webcodecs")).toBe("webcodecs");
    expect(normalizeRenderOverrideMode("wasm")).toBe("wasm");
    expect(normalizeRenderOverrideMode("server")).toBe("server");
    expect(normalizeRenderOverrideMode("auto")).toBe("auto");
    expect(normalizeRenderOverrideMode("unknown")).toBe("auto");

    expect(
      sanitizeBurmeseLexiconRules([
        { from: " John ", to: " ကိုဂျွန် " },
        { from: "john", to: "duplicate-ignored" },
        { from: "   ", to: "ignored" },
        { from: "Alice", to: "အယ်လစ်" },
      ]),
    ).toEqual([
      { from: "John", to: "ကိုဂျွန်" },
      { from: "Alice", to: "အယ်လစ်" },
    ]);
  });

  it("renders Look controls without a duplicate preview and exposes source-blur coordinate sliders", () => {
    const html = renderToStaticMarkup(
      React.createElement(LookEditor, {
        locale: "en",
        lang: "en",
        look: { ...DEFAULT_LOOK, blurSourceSubs: true },
        onChange: () => {},
      }),
    );
    expect(html).toContain('data-testid="look-editor"');
    expect(html).toContain('data-testid="blur-band-controls"');
    expect(html).toContain("Blur band start (Y)");
    expect(html).toContain("Blur band height");
    expect(html).not.toContain("Live Look preview");
    expect(html).not.toContain("Preview BGM");
    expect(html).toContain('type="range" min="0" max="98"');
    expect(html).toContain('type="range" min="2" max="22"');
  });

  it("renders the five-step workflow with source controls and Advanced / Link & Cookies collapsed by default", () => {
    const htmlEn = renderToStaticMarkup(React.createElement(StudioWizard, { locale: "en" }));
    expect(htmlEn).toContain("studio-workbench-root");
    expect(htmlEn).not.toContain("studio-workbench-actionbar");
    expect(htmlEn).toContain("studio-wizard-steps");
    expect(htmlEn).toContain("မြန်မာစာတန်း");
    expect(htmlEn).toContain("1. Source &amp; Mode");
    expect(htmlEn).toContain("2. Language &amp; Voice");
    expect(htmlEn).toContain("3. Look &amp; Captions");
    expect(htmlEn).toContain("4. Export &amp; Render");
    expect(htmlEn).toContain("5. Progress &amp; Output");

    // Step 1 renders visible Upload file | Video link switcher AND primary dropzone
    expect(htmlEn).toContain('data-testid="source-tab-file"');
    expect(htmlEn).toContain('data-testid="source-tab-link"');
    expect(htmlEn).toContain("Upload file");
    expect(htmlEn).toContain("Video link");
    expect(htmlEn).toContain("Select video");
    expect(htmlEn).toContain("MP4 · MOV · MKV · WebM");
    expect(htmlEn).toContain('data-testid="studio-mode-manual"');
    expect(htmlEn).toContain('data-testid="studio-mode-subtitle"');
    expect(htmlEn).toContain('data-testid="step2-ai-engine-picker"');

    // Advanced: Platform Cookies & Movie Vibe drawer renders collapsed by default (aria-expanded="false")
    expect(htmlEn).toContain('data-testid="advanced-source-toggle"');
    expect(htmlEn).toContain('aria-expanded="false"');
    expect(htmlEn).toContain("Advanced: Platform Cookies &amp; Movie Vibe");

    // Heavy secondary controls (URL box, cookie textarea, movie title lookup, upload bandwidth toggle) stay hidden until expanded
    expect(htmlEn).not.toContain("YouTube, TikTok, Facebook, Bilibili, or RedNote link");
    expect(htmlEn).not.toContain("Optional session cookie header");
    expect(htmlEn).not.toContain("Movie / Series Title (optional)");
    expect(htmlEn).not.toContain("Upload audio only");

    // Burmese locale renders all five stepper labels cleanly
    const htmlMy = renderToStaticMarkup(React.createElement(StudioWizard, { locale: "my" }));
    expect(htmlMy).toContain("၁. ရင်းမြစ်နှင့် ပုံစံ");
    expect(htmlMy).toContain("၂. ဘာသာစကားနှင့် အသံ");
    expect(htmlMy).toContain("၃. ရုပ်ပုံနှင့် စာတန်း");
    expect(htmlMy).toContain("၄. ထုတ်ယူနှင့် Render");
    expect(htmlMy).toContain("၅. လုပ်ဆောင်မှုနှင့် ရလဒ်");
    expect(htmlMy).toContain('data-testid="advanced-source-toggle"');
    expect(htmlMy).toContain('aria-expanded="false"');

    // Step 2: Manual workspace is direct; voice and BGM controls do not appear in MANUAL mode.
    const htmlStep2 = renderToStaticMarkup(
      React.createElement(StudioWizard, { locale: "en", initialStep: 2 }),
    );
    expect(htmlStep2).toContain('data-testid="customize-voice-look-toggle"');
    expect(htmlStep2).toContain("Local API Key Setup (BYOK)");
    expect(htmlStep2).toContain('data-testid="step2-glossary-toggle"');
    expect(htmlStep2).not.toContain("Narrator voice");
    expect(htmlStep2).not.toContain("Background music");

    const en = dictionary("en");
    const subtitleStep2 = renderToStaticMarkup(
      React.createElement(StudioWizard, {
        locale: "en",
        initialStep: 2,
        initialMode: "SUBTITLE",
        initialGlossaryOpen: true,
      }),
    );
    const subtitleSettings =
      subtitleStep2.match(
        /data-testid="customize-voice-look-toggle"[\s\S]*?data-testid="step2-glossary-toggle"/,
      )?.[0] ?? "";
    expect(subtitleSettings).toContain(en["studio.langLabel"]);
    expect(subtitleSettings).toContain(en["studio.subLangLabel"]);
    expect(subtitleSettings).toContain(en["studio.subLangDual"]);
    expect(subtitleStep2).toContain("Translation Glossary");
    expect(subtitleSettings).not.toContain(en["studio.voiceLabel"]);
    expect(subtitleSettings).not.toContain(en["studio.speechRateLabel"]);
    expect(subtitleSettings).not.toContain(en["studio.targetLengthLabel"]);
    expect(subtitleSettings).not.toContain(en["studio.bgmFreeLabel"]);
    expect(subtitleStep2).toContain('data-testid="studio-keep-names-input"');

    const aiStep2 = renderToStaticMarkup(
      React.createElement(StudioWizard, {
        locale: "en",
        initialStep: 2,
        initialMode: "AI",
      }),
    );
    const aiSettings =
      aiStep2.match(
        /data-testid="customize-voice-look-toggle"[\s\S]*?data-testid="step2-glossary-toggle"/,
      )?.[0] ?? "";
    expect(aiSettings).toContain(en["studio.langLabel"]);
    expect(aiSettings).toContain(en["studio.voiceLabel"]);
    expect(aiSettings).toContain(en["studio.speechRateLabel"]);
    expect(aiSettings).toContain(en["studio.targetLengthLabel"]);
    expect(aiSettings).toContain(en["studio.bgmFreeLabel"]);
    expect(aiSettings).not.toContain(en["studio.subLangLabel"]);

    // Step 3: LookEditor is the only preview/control surface.
    const htmlStep3 = renderToStaticMarkup(
      React.createElement(StudioWizard, { locale: "en", initialStep: 3 }),
    );
    expect(htmlStep3).toContain('data-testid="look-editor"');
    expect(htmlStep3).not.toContain("Live Look preview");
    expect(htmlStep3).not.toContain("Start processing");

    // Step 4: Export controls and primary CTA are visible.
    const htmlStep4 = renderToStaticMarkup(
      React.createElement(StudioWizard, { locale: "en", initialStep: 4 }),
    );
    expect(htmlStep4).toContain("Start processing");
    expect(htmlStep4).toContain('data-testid="split-mode-none"');
    expect(htmlStep4).toContain('data-testid="split-mode-3min"');
    expect(htmlStep4).toContain('data-testid="advanced-export-toggle"');
    expect(htmlStep4).toContain("Advanced / Render &amp; Burmese Lexicon");
    expect(htmlStep4).toContain('aria-expanded="false"');
    expect(htmlStep4).not.toContain("Force server FFmpeg render");
    expect(htmlStep4).not.toContain("Burmese Lexicon / Custom Names");

    const htmlStep5 = renderToStaticMarkup(
      React.createElement(StudioWizard, { locale: "en", initialStep: 5 }),
    );
    expect(htmlStep5).toContain('data-testid="studio-step5-outputs"');
    expect(htmlStep5).toContain("Recent jobs");

    // Dedicated RenderEnginePicker renders all 4 engine options cleanly
    const htmlPicker = renderToStaticMarkup(
      React.createElement(RenderEnginePicker, {
        locale: "en",
        value: "wasm",
        onChange: () => {},
      }),
    );
    expect(htmlPicker).toContain("Auto (3-Tier Ladder)");
    expect(htmlPicker).toContain("Browser Hardware (WebCodecs)");
    expect(htmlPicker).toContain("Browser WASM (ffmpeg.wasm)");
    expect(htmlPicker).toContain("Server FFmpeg");

    // Dedicated ByokLocalDrawer renders localStorage-only note & Credit fallback prompt cleanly
    const htmlByok = renderToStaticMarkup(
      React.createElement(ByokLocalDrawer, { locale: "en", open: true }),
    );
    expect(htmlByok).toContain("Local API Key Setup (BYOK)");
    expect(htmlByok).toContain("localStorage");
    expect(htmlByok).toContain("/plans");
    expect(htmlByok).toContain("/wallet");
  });

  it("renders the Local / External Download Options card inside Step 1 Video link tab with 1-click yt-dlp copy, SnapTik link, and EN/MY parity (no Cobalt)", () => {
    // Hidden in default Step 1 Upload file tab
    const htmlFileTab = renderToStaticMarkup(React.createElement(StudioWizard, { locale: "en" }));
    expect(htmlFileTab).not.toContain('data-testid="external-downloader-bar"');

    // Rendered inside Step 1 Video link tab (EN)
    const htmlLinkEn = renderToStaticMarkup(
      React.createElement(StudioWizard, { locale: "en", initialSourceTab: "link" }),
    );
    expect(htmlLinkEn).toContain('data-testid="external-downloader-bar"');
    expect(htmlLinkEn).toContain("Local / External Download Options");
    expect(htmlLinkEn).toContain('data-testid="copy-ytdlp-cmd-btn"');
    expect(htmlLinkEn).toContain("Copy yt-dlp Command");
    expect(htmlLinkEn).toContain('yt-dlp -P &quot;$HOME\\Downloads&quot; -f');
    expect(htmlLinkEn).toContain('href="https://snaptik.app/"');
    expect(htmlLinkEn).toContain('target="_blank"');
    expect(htmlLinkEn).toContain('rel="noopener noreferrer"');
    expect(htmlLinkEn).toContain("Open SnapTik");
    expect(htmlLinkEn).toContain("localhost:3000");
    expect(htmlLinkEn).not.toContain("cobalt.tools");
    expect(htmlLinkEn).not.toContain("Open Cobalt");

    // Verify exact panel ordering: link-logs-box -> external-downloader-bar -> Cloud Mode notice
    const logsIdx = htmlLinkEn.indexOf('data-testid="link-logs-box"');
    const extBarIdx = htmlLinkEn.indexOf('data-testid="external-downloader-bar"');
    const cloudIdx = htmlLinkEn.indexOf("Cloud Mode");
    expect(logsIdx).toBeGreaterThan(-1);
    expect(extBarIdx).toBeGreaterThan(logsIdx);
    expect(cloudIdx).toBeGreaterThan(extBarIdx);

    // Rendered inside Step 1 Video link tab (MY)
    const htmlLinkMy = renderToStaticMarkup(
      React.createElement(StudioWizard, { locale: "my", initialSourceTab: "link" }),
    );
    const myDict = dictionary("my");
    const enDict = dictionary("en");
    expect(htmlLinkMy).toContain('data-testid="external-downloader-bar"');
    expect(htmlLinkMy).toContain(myDict["studio.extDownloaderTitle"]);
    expect(htmlLinkMy).toContain(myDict["studio.extDownloaderYtDlp"]);
    expect(htmlLinkMy).toContain(myDict["studio.extDownloaderSnapTik"]);
    expect(htmlLinkMy).toContain('href="https://snaptik.app/"');
    expect(htmlLinkMy).not.toContain("cobalt.tools");

    // Bilingual EN/MY keys & expected confirmation copy
    expect(enDict["studio.extDownloaderCopied"]).toBe(
      "Link copied — paste it in the opened tab, then upload the MP4 here",
    );
    expect(myDict["studio.extDownloaderCopied"]).toBeTruthy();
    expect(myDict["studio.extDownloaderCopied"]).not.toBe(enDict["studio.extDownloaderCopied"]);
    expect(enDict["studio.extDownloaderYtDlpCopied"]).toBeTruthy();
    expect(myDict["studio.extDownloaderYtDlpCopied"]).toBeTruthy();
  });

  it("guards StudioWizard draft restoration with didRestoreDraftRef and keeps loadJobs stable via activeJobIdRef", () => {
    const src = fs.readFileSync(
      new URL("../components/StudioWizard.tsx", import.meta.url),
      "utf8",
    );
    expect(src).toContain("const didRestoreDraftRef = useRef(false);");
    expect(src).toMatch(
      /useEffect\(\(\)\s*=>\s*\{\s*if\s*\(didRestoreDraftRef\.current\)\s*return;\s*didRestoreDraftRef\.current\s*=\s*true;/,
    );
    expect(src).toContain("const activeJobIdRef = useRef<string | null>(null);");
    expect(src).toMatch(
      /const loadJobs = useCallback\(async \(\) => \{[\s\S]*?activeJobIdRef\.current[\s\S]*?\}, \[\]\);/,
    );
  });
});
