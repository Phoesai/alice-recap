export const KEEP_NAMES_MAX_TERMS = 100;

/**
 * Parses comma- or newline-separated proper nouns / glossary terms
 * (e.g. "Mg Mg, Yangon, Drill"), preserving original capitalization and order.
 */
export function parseKeepNamesGlossary(raw: string | null | undefined): string[] {
  if (typeof raw !== "string" || !raw.trim()) return [];
  const seen = new Set<string>();
  const terms: string[] = [];

  for (const piece of raw.split(/[,\n;]+/)) {
    const clean = piece.trim().replace(/\s+/g, " ");
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    terms.push(clean.slice(0, 120));
    if (terms.length >= KEEP_NAMES_MAX_TERMS) break;
  }
  return terms;
}

export function sanitizeKeepNamesList(raw: unknown): string[] {
  if (typeof raw === "string") return parseKeepNamesGlossary(raw);
  if (!Array.isArray(raw)) return [];
  const joined = raw
    .filter((item): item is string => typeof item === "string")
    .map((s) => s.trim())
    .filter(Boolean)
    .join(", ");
  return parseKeepNamesGlossary(joined);
}

export function formatKeepNamesInput(terms: readonly string[] | null | undefined): string {
  if (!Array.isArray(terms) || terms.length === 0) return "";
  return sanitizeKeepNamesList(terms).join(", ");
}

/**
 * Builds an explicit translation prompt lock instructing the LLM to keep all listed
 * proper nouns, character names, artist names, and specialized terms verbatim.
 */
export function buildKeepNamesPromptInstruction(
  terms: readonly string[] | null | undefined,
): string {
  const clean = sanitizeKeepNamesList(terms);
  if (clean.length === 0) return "";
  return `PROPER-NOUN GLOSSARY LOCK (KEEP EXACT): Keep these exact names and terms unchanged in spelling and script without translating or transliterating: ${clean.join(", ")}.`;
}

export function appendGlossaryToPrompt(
  basePrompt: string,
  terms: readonly string[] | null | undefined,
): string {
  const instruction = buildKeepNamesPromptInstruction(terms);
  if (!instruction) return basePrompt;
  return `${basePrompt.trim()}\n${instruction}`;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isAsciiTerm(term: string): boolean {
  return /^[\x00-\x7F]+$/.test(term);
}

function buildCaseInsensitiveTermRegex(term: string): RegExp {
  const escaped = escapeRegExp(term);
  if (isAsciiTerm(term)) {
    return new RegExp(`(^|[^A-Za-z0-9_])(${escaped})(?=$|[^A-Za-z0-9_])`, "gi");
  }
  return new RegExp(escaped, "g");
}

export function textMentionsGlossaryTerm(text: string, term: string): boolean {
  if (!text || !term) return false;
  if (isAsciiTerm(term)) {
    const re = buildCaseInsensitiveTermRegex(term);
    return re.test(text);
  }
  return text.includes(term);
}

/**
 * Restores exact canonical glossary casing whenever a case-altered variant appears
 * inside a translated cue (e.g. "mg mg" or "YANGON" -> "Mg Mg" or "Yangon").
 */
export function restoreGlossaryTermsCase(
  translatedText: string,
  terms: readonly string[] | null | undefined,
): string {
  const clean = sanitizeKeepNamesList(terms);
  if (clean.length === 0 || !translatedText) return translatedText;

  let next = translatedText;
  for (const term of clean) {
    if (!isAsciiTerm(term)) continue;
    const re = buildCaseInsensitiveTermRegex(term);
    next = next.replace(re, (_full, prefix: string) => `${prefix}${term}`);
  }
  return next;
}

export interface GlossaryCueViolation {
  index: number;
  missingTerms: string[];
  sourceText: string;
  translatedText: string;
}

export interface GlossaryValidationResult<T extends { text: string; translated?: string }> {
  valid: boolean;
  terms: string[];
  totalViolations: number;
  violations: GlossaryCueViolation[];
  normalizedSegments: T[];
}

/**
 * Validates translated cues against the user's Keep Names glossary:
 * - Normalizes case-variant ASCII matches back to the exact user spelling.
 * - Flags any cue whose source contains a glossary term that is absent from the translation.
 */
export function validateGlossaryCues<T extends { text: string; translated?: string }>(
  segments: readonly T[],
  terms: readonly string[] | null | undefined,
): GlossaryValidationResult<T> {
  const cleanTerms = sanitizeKeepNamesList(terms);
  if (cleanTerms.length === 0) {
    return {
      valid: true,
      terms: [],
      totalViolations: 0,
      violations: [],
      normalizedSegments: [...segments],
    };
  }

  const violations: GlossaryCueViolation[] = [];
  const normalizedSegments = segments.map((seg, index) => {
    const rawTranslated = seg.translated ?? "";
    const normalized = seg.translated !== undefined
      ? restoreGlossaryTermsCase(rawTranslated, cleanTerms)
      : undefined;

    const targetText = normalized ?? seg.text;
    const missingTerms: string[] = [];

    for (const term of cleanTerms) {
      if (textMentionsGlossaryTerm(seg.text, term) && !targetText.includes(term)) {
        missingTerms.push(term);
      }
    }

    if (missingTerms.length > 0) {
      violations.push({
        index,
        missingTerms,
        sourceText: seg.text,
        translatedText: targetText,
      });
    }

    return normalized !== undefined ? { ...seg, translated: normalized } : { ...seg };
  });

  return {
    valid: violations.length === 0,
    terms: cleanTerms,
    totalViolations: violations.length,
    violations,
    normalizedSegments,
  };
}
