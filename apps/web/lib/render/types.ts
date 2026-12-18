import type { Look } from "@alice/core/look";
import type { DubbingCue, RecapKeepRange, RecapPlan, TranscriptSegment } from "@alice/core/pipeline";
import type { RenderJobMode } from "@alice/core/render";

export type EditorHookLine = {
  text: string;
  enabled: boolean;
  color: string;
  size: number;
  yPercent: number;
  backdrop: boolean;
};

export type EditorHookLines = { line1: EditorHookLine; line2: EditorHookLine };

export type EditorBlurBox = {
  id: string;
  xPct: number;
  yPct: number;
  wPct: number;
  hPct: number;
  blurPx: number;
};

export type BrowserRenderInput = {
  videoUrl: string;
  audioUrl: string | null;
  bgmUrl?: string | null;
  audioGains?: { source: number; narration: number; bgm: number };
  assUrl?: string | null;
  srtUrl?: string | null;
  mode?: RenderJobMode;
  lang?: "my" | "en" | string;
  segments: TranscriptSegment[];
  recap?: RecapPlan | null;
  recapClips?: RecapKeepRange[] | null;
  dubbingCues?: DubbingCue[] | null;
  look: Look;
  width: number;
  height: number;
  durationSeconds: number;
  sourceVideoSeconds?: number;
  sourceSize?: number | null;
  hasSourceAudio?: boolean;
  /** Explicitly assert source/output geometry matches and the video needs no filter or overlay. */
  copyVideo?: boolean;
  onProgress?: (pct: number, detail: string) => void;
  signal?: AbortSignal;
  editorHookLines?: EditorHookLines;
  blurBoxes?: EditorBlurBox[];
};

export type BrowserRenderResult = {
  blob: Blob;
  thumbBase64: string;
  durationSeconds: number;
  engine: "browser-hw" | "browser-wasm";
};
