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
import { StudioPreviewStage } from "@/components/StudioPreviewStage";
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

describe("Studio stale 404 draft auto-recovery & decluttered 3-step Cloud-First UI", () => {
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

  it("defaults all advanced Studio drawers to collapsed, migrates legacy 5-step drafts, and sanitizes Burmese lexicon rules", () => {
    expect(DEFAULT_STUDIO_UI_STATE).toEqual({
      advancedSourceOpen: false,
      customizeVoiceLookOpen: false,
      advancedExportOpen: false,
      reviewLexiconOpen: false,
    });

    expect(migrateLegacyStudioStep(1)).toBe(1);
    expect(migrateLegacyStudioStep(2)).toBe(2);
    expect(migrateLegacyStudioStep(3)).toBe(2);
    expect(migrateLegacyStudioStep(4)).toBe(2);
    expect(migrateLegacyStudioStep(5)).toBe(3);
    expect(migrateLegacyStudioStep(99)).toBe(1);
    expect(migrateLegacyStudioStep(undefined)).toBe(1);

    expect(normalizeRenderOverrideMode("browser")).toBe("webcodecs");
    expect(normalizeRenderOverrideMode("webcodecs")).toBe("webcodecs");
    expect(normalizeRenderOverrideMode("wasm")).toBe("wasm");
    expect(normalizeRenderOverrideMode("server")).toBe("auto");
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

  it("keeps Look controls full-width and uses the shared Interactive Preview for live overlays", () => {
    const html = renderToStaticMarkup(
      React.createElement(LookEditor, {
        locale: "en",
        lang: "en",
        look: { ...DEFAULT_LOOK, blurSourceSubs: true },
        onChange: () => {},
      }),
    );
    expect(html).toContain('data-testid="look-editor"');
    expect(html).toContain('role="tablist"');
    expect(html).toContain('aria-selected="true"');
    expect(html).not.toContain('data-testid="blur-band-controls"');
    expect(html).toContain('class="alice-look-editor w-full min-w-0"');
    expect(html).toContain("grid-cols-1 gap-2.5 overflow-hidden rounded-xl");
    expect(html).toContain("sm:grid-cols-3");
    expect(html).not.toContain("data-logo-drag");
    expect(html).not.toContain("studio.livePreview");
    expect(html).toContain("Video &amp; Frame");
    expect(html).not.toContain("Logo mask");
    expect(html).not.toContain("Frame border");

    const subtitleSettings = renderToStaticMarkup(React.createElement(LookEditor, {
      locale: "en", lang: "en", mode: "SUBTITLE", look: DEFAULT_LOOK, onChange: () => {},
    }));
    expect(subtitleSettings).toContain("Subtitles");
    expect(subtitleSettings.match(/role="tab"/g)).toHaveLength(4);
    expect(subtitleSettings).not.toContain("Same as voice");
    expect(subtitleSettings).not.toContain("Voice &amp; BGM");
    expect(subtitleSettings).not.toContain("BGM preset");

    const aiSettings = renderToStaticMarkup(React.createElement(LookEditor, {
      locale: "en", lang: "en", mode: "AI", look: DEFAULT_LOOK, onChange: () => {},
    }));
    expect(aiSettings.match(/role="tab"/g)).toHaveLength(5);
    expect(aiSettings).toContain("Voice &amp; BGM");
    expect(aiSettings).not.toContain("BGM preset");

    const collageHtml = renderToStaticMarkup(React.createElement(LookEditor, {
      locale: "en", lang: "en", look: { ...DEFAULT_LOOK, layout: "collage_3stack", ratio: "9:16" }, onChange: () => {},
    }));
    expect(collageHtml).toContain("Hook accent color");
    expect(collageHtml).toContain("Middle clip style");
    expect(collageHtml).toContain('role="switch" aria-checked="true" aria-label="Hook Lines (Line 1 &amp; Line 2)"');
    expect(collageHtml).toContain('role="switch" aria-checked="true" aria-label="Movie Title Tag"');
    expect(collageHtml).not.toContain("Export Mode");
    expect(collageHtml).toContain("Series title badge");
    expect(collageHtml).toContain("Top Image");
    expect(collageHtml).toContain("Bottom Image");
    expect(collageHtml).toContain("Upload Photo");
    expect(collageHtml).toContain("Blur Video BG");
  });

  it("renders collage, draggable logo, frame border, and sub-over-blur on the shared preview stage", () => {
    const look = {
      ...DEFAULT_LOOK,
      layout: "collage_3stack" as const,
      ratio: "9:16" as const,
      blurSourceSubs: true,
      captionStyle: { ...DEFAULT_LOOK.captionStyle, subOverBlur: true },
      fbPoster: { ...DEFAULT_LOOK.fbPoster, hookLine1: "Hook line", hookLine2: "Punch line", seriesTitle: "Series" },
      logo: { ...DEFAULT_LOOK.logo, enabled: true, mask: "circle" as const, xPct: 72, yPct: 18 },
      frameBorder: { enabled: true, color: "#22AAEE", width: 6, inset: 10 },
    };
    const html = renderToStaticMarkup(React.createElement(StudioPreviewStage, {
      locale: "en",
      filePreviewUrl: "/preview/1000105152.mp4",
      previewThumbUrl: null,
      sourceTab: "file",
      linkUrl: "",
      movieTitle: "",
      look,
      onChangeLook: () => {},
      activeJob: null,
      progressPercent: null,
      clientProgressLogs: [],
      activeElapsedSec: 0,
    }));
    expect(html).toContain('data-testid="preview-logo-overlay"');
    expect(html).toContain('data-testid="preview-frame-border"');
    expect(html).toContain('data-testid="preview-blur-band"');
    expect(html).toContain('src="/preview/1000105152.mp4"');
    expect(html).toContain("မြန်မာစာတန်းထိုး နမူနာ");
    expect(html).not.toContain("Blur Y:");
    expect(html).toContain("Hook line");
    expect(html).toContain("Punch line");
    expect(html).toContain("Series");
    expect(html).toContain("left:72%;top:18%");
    expect(html).toContain("border:6px solid #22AAEE");
  });

  it("renders workflow mode cards as a wrapping 2-column grid with contained labels and badges", () => {
    const html = renderToStaticMarkup(React.createElement(StudioWizard, { locale: "en", initialStep: 1 }));
    expect(html).toContain("grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-4");
    expect(html).toContain("studio-mode-subtitle");
    expect(html).toContain("studio-mode-ai");
    expect(html).toContain("studio-mode-pro");
    expect(html).toContain("studio-mode-dubbing");
    expect(html).toContain("Subtitle Only");
    expect(html).toContain("Recap to Recap");
    expect(html).toContain("Original to Recap");
    expect(html).toContain("Dubbing Only");
    expect(html).toContain("Upload &amp; Mode");
  });

  it("renders a decluttered 3-step Cloud-First happy path with Advanced / Link & Cookies collapsed by default", () => {
    const htmlEn = renderToStaticMarkup(React.createElement(StudioWizard, { locale: "en" }));
    expect(htmlEn).toContain("studio-workbench-actionbar");
    expect(htmlEn).toContain("Browser Audio Fast-Path");
    expect(htmlEn).toContain('data-testid="studio-preview-stage"');
    expect(htmlEn).toContain("မြန်မာစာတန်းထိုး နမူနာ");
    expect(htmlEn).not.toContain("နေရာကို ဆွဲရွှေ့နိုင်ပါသည်");
    expect(htmlEn).toContain("Studio Access / Plan");
    expect(htmlEn).toContain("Free Mode · Bring Your Own Keys");
    expect(htmlEn).toContain("Keys Required");

    // Streamlined 3-step stepper visible
    expect(htmlEn).toContain("Upload &amp; Mode");
    expect(htmlEn).toContain("Video Options");
    expect(htmlEn).toContain("Start processing");

    // Legacy 5-step clutter tabs must NOT appear in stepper
    expect(htmlEn).not.toContain("3. Voice &amp; Language");
    expect(htmlEn).not.toContain("4. Look &amp; Preview");
    expect(htmlEn).not.toContain("5. Export");

    // Step 1 renders visible Upload file | Video link switcher AND primary dropzone
    expect(htmlEn).toContain('data-testid="source-tab-file"');
    expect(htmlEn).toContain('data-testid="source-tab-link"');
    expect(htmlEn).toContain("Upload file");
    expect(htmlEn).toContain("Video link");
    expect(htmlEn).toContain("Select video");
    expect(htmlEn).toContain("MP4 · MOV · MKV · WebM");

    // Advanced: Platform Cookies & Movie Vibe drawer renders collapsed by default (aria-expanded="false")
    expect(htmlEn).toContain('data-testid="advanced-source-toggle"');
    expect(htmlEn).toContain('aria-expanded="false"');
    expect(htmlEn).toContain("Advanced: Platform Cookies &amp; Movie Vibe");

    // Heavy secondary controls (URL box, cookie textarea, movie title lookup, upload bandwidth toggle) stay hidden until expanded
    expect(htmlEn).not.toContain("YouTube, TikTok, Facebook, Bilibili, or RedNote link");
    expect(htmlEn).not.toContain("Optional session cookie header");
    expect(htmlEn).not.toContain("Movie / Series Title (optional)");
    expect(htmlEn).not.toContain("Upload audio only");

    // Burmese locale renders all 3 concise Burmese stepper labels cleanly
    const htmlMy = renderToStaticMarkup(React.createElement(StudioWizard, { locale: "my" }));
    expect(htmlMy).toContain("Upload &amp; Mode");
    expect(htmlMy).toContain("Video Options");
    expect(htmlMy).toContain("Start processing");
    expect(htmlMy).toContain('data-testid="advanced-source-toggle"');
    expect(htmlMy).toContain('aria-expanded="false"');

    // Explicit initialStep remains honored for callers and tests; persisted draft step is not restored.
    const htmlStep2 = renderToStaticMarkup(
      React.createElement(StudioWizard, { locale: "en", initialStep: 2 }),
    );
    expect(htmlStep2).not.toContain('data-testid="studio-mode-subtitle"');
    expect(htmlStep2).toContain('data-testid="step2-ai-engine-picker"');
    expect(htmlStep2).toContain("AI Engine");

    const htmlStep3 = renderToStaticMarkup(
      React.createElement(StudioWizard, { locale: "en", initialStep: 3 }),
    );
    expect(htmlStep3).not.toContain('data-testid="studio-mode-subtitle"');
    expect(htmlStep3).not.toContain('data-testid="step2-ai-engine-picker"');
    // Render and Burmese lexicon settings now live only in the LookEditor's Advanced tab.
    expect(htmlStep3).not.toContain('data-testid="advanced-export-toggle"');
    expect(htmlStep3).not.toContain("Burmese Lexicon");

    // Dedicated RenderEnginePicker renders the browser-first engine options cleanly
    const htmlPicker = renderToStaticMarkup(
      React.createElement(RenderEnginePicker, {
        locale: "en",
        value: "wasm",
        onChange: () => {},
      }),
    );
    expect(htmlPicker).toContain("Auto (Browser GPU First)");
    expect(htmlPicker).toContain("Browser Hardware (WebCodecs)");
    expect(htmlPicker).toContain("Browser WASM (ffmpeg.wasm)");
    expect(htmlPicker).not.toContain("Server FFmpeg");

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
    expect(src).toContain("const [step, setStep] = useState<StudioStep>(initialStep ?? 1);");
    expect(src).not.toContain("setStep(migrateLegacyStudioStep(parsed.step))");
    expect(src).toMatch(/<StudioPreviewStage[\s\S]*?filePreviewUrl=\{persistentPreviewUrl\}/);
    expect(src).toMatch(
      /useEffect\(\(\)\s*=>\s*\{\s*if\s*\(didRestoreDraftRef\.current\)\s*return;\s*didRestoreDraftRef\.current\s*=\s*true;/,
    );
    expect(src).toContain("const activeJobIdRef = useRef<string | null>(null);");
    const startHandler = src.slice(src.indexOf("async function handleStart()"), src.indexOf("function handleAddLexiconRule()"));
    expect(startHandler.indexOf('preparedSource?.status === "READY"')).toBeLessThan(startHandler.indexOf("if (file)"));
    expect(src).not.toContain("setTimeout(() => controller.abort(), 10_000)");
    expect(src).toContain('res.status === 499 || res.error.code === "ABORTED"');
    expect(src).toContain('name="studio-export-mode"');
    expect(src).toMatch(
      /const loadJobs = useCallback\(async \(\) => \{[\s\S]*?activeJobIdRef\.current[\s\S]*?\}, \[\]\);/,
    );
  });
});
