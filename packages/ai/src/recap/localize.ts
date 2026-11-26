import {
  hasTargetLanguageScript,
  looksLikeRawFilename,
  sanitizeMovieTitle,
  type MovieContext,
  type RecapPlan,
  type TranscriptSegment,
} from "@alice/core/pipeline";
import type { Segment } from "../types";

export async function ensureProRecapLocalized(params: {
  plan: RecapPlan;
  sourceSegments: readonly TranscriptSegment[];
  sourceLanguage?: string;
  targetLang: string;
  titleHint?: string;
  movieContext?: MovieContext;
  translateFn: (input: {
    segments: Segment[];
    from: string;
    to: string;
    style?: "recap" | "literal";
    movieContext?: MovieContext;
  }) => Promise<{ segments: Segment[] }>;
}): Promise<RecapPlan> {
  const { plan, sourceSegments, targetLang, titleHint, movieContext, translateFn } = params;
  const fromLang = params.sourceLanguage || "en";

  const cleanFallbackTitle =
    sanitizeMovieTitle(movieContext?.title) ||
    sanitizeMovieTitle(titleHint) ||
    sanitizeMovieTitle(plan.title) ||
    "Video Recap";

  let nextTitle = (plan.title ?? "").trim();
  if (!nextTitle || looksLikeRawFilename(nextTitle)) {
    nextTitle = cleanFallbackTitle;
  }

  let nextHook = (plan.hook ?? "").trim();
  if (looksLikeRawFilename(nextHook)) {
    nextHook = "";
  }

  const nextKeep = plan.keep.map((clip, idx) => {
    let narration = (clip.narration ?? "").trim();
    if (!narration && sourceSegments.length > 0) {
      const overlapping = sourceSegments
        .filter((s) => Math.min(s.end, clip.end) > Math.max(s.start, clip.start))
        .map((s) => (s.translated ?? s.text ?? "").trim())
        .filter(Boolean);
      if (overlapping.length > 0) {
        narration = overlapping.join(" ");
      } else {
        const seg = sourceSegments[idx % sourceSegments.length];
        narration = (seg?.translated ?? seg?.text ?? "").trim();
      }
    }
    return {
      ...clip,
      ...(narration ? { narration } : {}),
    };
  });

  if (targetLang === "en") {
    return {
      ...plan,
      title: nextTitle,
      hook: nextHook || `The key moments from ${cleanFallbackTitle}`,
      keep: nextKeep,
    };
  }

  const batch: Segment[] = [];
  const targets: Array<
    | { kind: "title" }
    | { kind: "hook" }
    | { kind: "beat"; idx: number }
  > = [];

  if (!hasTargetLanguageScript(nextTitle, targetLang)) {
    batch.push({ start: 0, end: 1, text: nextTitle });
    targets.push({ kind: "title" });
  }

  const hookSource =
    nextHook ||
    nextKeep[0]?.narration ||
    `Why everyone is talking about ${cleanFallbackTitle}`;
  if (!nextHook || !hasTargetLanguageScript(nextHook, targetLang)) {
    batch.push({ start: 0, end: 1, text: hookSource });
    targets.push({ kind: "hook" });
  }

  for (let i = 0; i < nextKeep.length; i += 1) {
    const line = nextKeep[i]?.narration?.trim() ?? "";
    if (!line) continue;
    if (!hasTargetLanguageScript(line, targetLang)) {
      batch.push({
        start: nextKeep[i]!.start,
        end: nextKeep[i]!.end,
        text: line,
      });
      targets.push({ kind: "beat", idx: i });
    }
  }

  if (batch.length > 0) {
    const tr = await translateFn({
      segments: batch,
      from: fromLang,
      to: targetLang,
      style: "recap",
      movieContext,
    }).catch(() => null);

    if (tr) {
      for (let i = 0; i < targets.length; i += 1) {
        const tgt = targets[i]!;
        const translated = (tr.segments[i]?.translated ?? "").trim();
        if (!translated) continue;
        if (tgt.kind === "title") {
          nextTitle = translated;
        } else if (tgt.kind === "hook") {
          nextHook = translated;
        } else {
          nextKeep[tgt.idx]!.narration = translated;
        }
      }
    }
  }

  // Final safety net if target is Burmese and translate failed or produced non-Burmese title/hook
  if (targetLang === "my") {
    if (!hasTargetLanguageScript(nextTitle, "my") || looksLikeRawFilename(nextTitle)) {
      nextTitle = `${cleanFallbackTitle} — ဇာတ်လမ်းအကျဉ်း`;
    }
    if (!hasTargetLanguageScript(nextHook, "my") || looksLikeRawFilename(nextHook)) {
      nextHook =
        nextKeep[0]?.narration && hasTargetLanguageScript(nextKeep[0].narration, "my")
          ? nextKeep[0].narration
          : `${cleanFallbackTitle} ရဲ့ မထင်မှတ်ထားတဲ့ ဇာတ်လမ်းအလှည့်အပြောင်းများ။`;
    }
  }

  return {
    ...plan,
    title: nextTitle,
    hook: nextHook,
    keep: nextKeep,
  };
}
