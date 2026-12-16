import { ApiError } from "./errors.js";

export const AI_FAILOVER_PROVIDERS = [
  "gemini",
  "deepseek",
  "groq",
  "openrouter",
  "openai-compat",
] as const;

export type AiFailoverProviderId = (typeof AI_FAILOVER_PROVIDERS)[number];

export const AI_ENGINE_PREFERENCES = [
  "auto",
  "gemini",
  "deepseek",
  "groq",
  "openrouter",
  "openai",
] as const;

export type AiEnginePreference = (typeof AI_ENGINE_PREFERENCES)[number];

export interface AiGatewayKeys {
  geminiKey?: string;
  geminiKeys?: string[];
  geminiModel?: string;
  openrouterKey?: string;
  openrouterKeys?: string[];
  openrouterModel?: string;
  groqKey?: string;
  groqKeys?: string[];
  groqModel?: string;
  openaiCompatKey?: string;
  openaiCompatKeys?: string[];
  openaiCompatBaseUrl?: string;
  openaiCompatModel?: string;
}

export type AiFailoverFailureReason =
  | "rate_limit"
  | "service_unavailable"
  | "timeout"
  | "region_blocked"
  | "network_error"
  | "empty_response"
  | "invalid_json"
  | "bad_request"
  | "model_not_found"
  | "auth_error"
  | "provider_error";

export interface AiGatewayAttempt {
  provider: AiFailoverProviderId;
  model: string;
  ok: boolean;
  status?: number;
  reason?: AiFailoverFailureReason;
  detail?: string;
  durationMs: number;
}

export interface GenerateTextFailoverParams {
  systemPrompt?: string;
  userPrompt: string;
  userImages?: Array<{
    mimeType: "image/jpeg" | "image/png" | "image/webp";
    dataBase64: string;
  }>;
  keys?: AiGatewayKeys;
  envMap?: Record<string, string | undefined>;
  providerPreference?: AiEnginePreference | string | null;
  providerOrder?: readonly string[] | string | null;
  temperature?: number;
  maxTokens?: number;
  responseMimeType?: "application/json" | "text/plain";
  validateJson?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  onAttempt?: (
    attempt: AiGatewayAttempt,
    info: { index: number; total: number; nextProvider?: AiFailoverProviderId },
  ) => void;
}

export interface GenerateTextFailoverResult {
  text: string;
  providerUsed: AiFailoverProviderId;
  modelUsed: string;
  failoverUsed: boolean;
  attempts: AiGatewayAttempt[];
}

export class AiGatewayFailoverError extends Error {
  readonly code: "RATE_LIMITED_PROVIDER" | "TRANSLATE_UNREACHABLE" | "GEMINI_KEY_NEEDED";
  readonly attempts: AiGatewayAttempt[];
  readonly lastStatus?: number;

  constructor(
    code: "RATE_LIMITED_PROVIDER" | "TRANSLATE_UNREACHABLE" | "GEMINI_KEY_NEEDED",
    message: string,
    attempts: AiGatewayAttempt[],
    lastStatus?: number,
  ) {
    super(message);
    this.name = "AiGatewayFailoverError";
    this.code = code;
    this.attempts = attempts;
    this.lastStatus = lastStatus;
  }
}

const DEFAULT_GEMINI_MODEL = "gemini-2.5-flash";
const DEFAULT_OPENROUTER_MODEL = "google/gemini-2.0-flash-001";
const DEFAULT_GROQ_MODEL = "llama-3.3-70b-versatile";
const DEFAULT_OPENAI_COMPAT_MODEL = "gpt-4o-mini";
const DEFAULT_OPENAI_COMPAT_BASE_URL = "https://api.openai.com/v1";
const DEFAULT_TIMEOUT_MS = 25_000;

const REGION_BLOCK_RE =
  /region|country|location|geo[-_ ]?block|not available in your|not supported in your|user location is not supported/i;

const SECRET_TOKEN_RE =
  /(?:AIza[0-9A-Za-z_-]{15,}|AQ\.[0-9A-Za-z_-]{12,}(?:\.[0-9A-Za-z_-]+)*|gsk_[0-9A-Za-z_-]{10,}|sk-[0-9A-Za-z_-]{10,})/g;

const SUPPORTED_GEMINI_GENERATION_CONFIG_KEYS = new Set([
  "temperature",
  "topP",
  "topK",
  "candidateCount",
  "maxOutputTokens",
  "stopSequences",
  "responseMimeType",
  "responseSchema",
  "responseJsonSchema",
  "responseModalities",
  "mediaResolution",
  "speechConfig",
  "audioTimestamp",
  "thinkingConfig",
  "seed",
  "presencePenalty",
  "frequencyPenalty",
  "responseLogprobs",
  "logprobs",
]);

const UNSUPPORTED_GEMINI_SCHEMA_KEYS = new Set([
  "$schema",
  "$id",
  "$ref",
  "$defs",
  "definitions",
  "additionalProperties",
  "patternProperties",
  "default",
  "examples",
]);

/**
 * Strips whitespace, carriage returns, and matching wrapping single/double quotes
 * from `.env` values or copy-pasted API keys.
 */
export function sanitizeEnvValue(raw?: string | null): string | undefined {
  if (typeof raw !== "string") return undefined;
  let cleaned = raw.replace(/\r/g, "").trim();
  while (
    cleaned.length >= 2 &&
    ((cleaned.startsWith('"') && cleaned.endsWith('"')) ||
      (cleaned.startsWith("'") && cleaned.endsWith("'")))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  return cleaned || undefined;
}

/**
 * Normalizes and validates a Gemini model ID.
 * Falls back to `fallback` (default `gemini-2.5-flash`) if empty or malformed.
 */
export function normalizeGeminiModelId(
  raw?: string | null,
  fallback = DEFAULT_GEMINI_MODEL,
): string {
  const cleaned = sanitizeEnvValue(raw)?.replace(/^models\//i, "").trim();
  if (!cleaned) return fallback;
  if (!/^gemini-[a-z0-9._-]+$/i.test(cleaned)) {
    return fallback;
  }
  if (/^gemini-(?:1\.[05]|2\.0-flash-exp)/i.test(cleaned)) {
    return fallback;
  }
  return cleaned;
}

function sanitizeSchemaNode(node: unknown): unknown {
  if (Array.isArray(node)) {
    return node.map((item) => sanitizeSchemaNode(item));
  }
  if (!node || typeof node !== "object") {
    return node;
  }
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(node as Record<string, unknown>)) {
    if (UNSUPPORTED_GEMINI_SCHEMA_KEYS.has(key) || val === undefined) continue;
    out[key] = sanitizeSchemaNode(val);
  }
  return out;
}

function sanitizeGeminiParts(parts: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(parts)) return [];
  const valid: Array<Record<string, unknown>> = [];
  for (const rawPart of parts) {
    if (!rawPart || typeof rawPart !== "object") continue;
    const part = rawPart as Record<string, unknown>;
    if (typeof part.text === "string") {
      if (part.text.trim().length > 0) {
        valid.push({ text: part.text });
      }
      continue;
    }
    if (part.inlineData || part.fileData) {
      valid.push(part);
    }
  }
  return valid;
}

/**
 * Sanitizes a Gemini `generateContent` request payload to prevent preventable HTTP 400
 * errors caused by empty text parts, empty `systemInstruction`, invalid `generationConfig`
 * numbers, or unsupported JSON-Schema keywords inside `responseSchema`.
 */
export function sanitizeGeminiRequestBody(
  rawBody: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};

  if (rawBody.systemInstruction && typeof rawBody.systemInstruction === "object") {
    const sys = rawBody.systemInstruction as Record<string, unknown>;
    const sysParts = sanitizeGeminiParts(sys.parts);
    if (sysParts.length > 0) {
      out.systemInstruction = { parts: sysParts };
    }
  }

  if (Array.isArray(rawBody.contents)) {
    const cleanContents: Array<Record<string, unknown>> = [];
    for (const rawEntry of rawBody.contents) {
      if (!rawEntry || typeof rawEntry !== "object") continue;
      const entry = rawEntry as Record<string, unknown>;
      const cleanParts = sanitizeGeminiParts(entry.parts);
      if (cleanParts.length === 0) continue;
      cleanContents.push({
        ...(typeof entry.role === "string" && entry.role.trim() ? { role: entry.role.trim() } : {}),
        parts: cleanParts,
      });
    }
    out.contents = cleanContents;
  }

  if (rawBody.generationConfig && typeof rawBody.generationConfig === "object") {
    const cfg = rawBody.generationConfig as Record<string, unknown>;
    const cleanCfg: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(cfg)) {
      if (
        v === undefined ||
        v === null ||
        !SUPPORTED_GEMINI_GENERATION_CONFIG_KEYS.has(k)
      ) continue;
      if (typeof v === "number" && !Number.isFinite(v)) continue;
      if (k === "responseMimeType") {
        if (typeof v === "string" && v.trim()) {
          cleanCfg.responseMimeType = v.trim();
        }
        continue;
      }
      if ((k === "responseSchema" || k === "responseJsonSchema") && typeof v === "object") {
        cleanCfg[k] = sanitizeSchemaNode(v);
        continue;
      }
      cleanCfg[k] = v;
    }
    if (Object.keys(cleanCfg).length > 0) {
      out.generationConfig = cleanCfg;
    }
  }

  for (const [k, v] of Object.entries(rawBody)) {
    if (k === "systemInstruction" || k === "contents" || k === "generationConfig") continue;
    if (v !== undefined) {
      out[k] = v;
    }
  }

  return out;
}

export function normalizeAiEnginePreference(
  raw?: string | null,
): AiEnginePreference {
  const clean = sanitizeEnvValue(raw)?.toLowerCase();
  if (clean === "gemini" || clean === "google") return "gemini";
  if (clean === "groq") return "groq";
  if (clean === "openrouter") return "openrouter";
  if (
    clean === "openai" ||
    clean === "openai-compat" ||
    clean === "openai_compat" ||
    clean === "openai-compatible"
  ) {
    return "openai";
  }
  return "auto";
}

export function normalizeAiFailoverProviderId(
  raw?: string | null,
): AiFailoverProviderId | null {
  const clean = sanitizeEnvValue(raw)?.toLowerCase();
  if (!clean) return null;
  if (clean === "gemini" || clean === "google") return "gemini";
  if (clean === "deepseek") return "deepseek";
  if (clean === "groq") return "groq";
  if (clean === "openrouter") return "openrouter";
  if (
    clean === "openai" ||
    clean === "openai-compat" ||
    clean === "openai_compat" ||
    clean === "openai-compatible"
  ) {
    return "openai-compat";
  }
  return null;
}

export function resolveAiProviderOrder(opts?: {
  providerPreference?: string | null;
  providerOrder?: readonly string[] | string | null;
  envMap?: Record<string, string | undefined>;
}): AiFailoverProviderId[] {
  const envMap =
    opts?.envMap ?? (typeof process !== "undefined" ? process.env : {});

  const parseOrderList = (
    raw: readonly string[] | string | null | undefined,
  ): AiFailoverProviderId[] => {
    if (!raw) return [];
    const tokens = Array.isArray(raw) ? raw : String(raw).split(/[\s,;]+/);
    const out: AiFailoverProviderId[] = [];
    for (const token of tokens) {
      const normalized = normalizeAiFailoverProviderId(token);
      if (normalized && !out.includes(normalized)) {
        out.push(normalized);
      }
    }
    return out;
  };

  let base = parseOrderList(opts?.providerOrder);
  if (base.length === 0) {
    base = parseOrderList(envMap.AI_PROVIDER_ORDER);
  }
  if (base.length === 0) {
    base = [...AI_FAILOVER_PROVIDERS];
  } else {
    // Keep explicitly listed providers first, then append any omitted canonical backups
    // unless caller explicitly picked a single-provider restriction? Always having backups
    // ensures configured fallback providers still rescue failures unless omitted keys exist.
    for (const fallbackProvider of AI_FAILOVER_PROVIDERS) {
      if (!base.includes(fallbackProvider)) {
        base.push(fallbackProvider);
      }
    }
  }

  const prefRaw = sanitizeEnvValue(opts?.providerPreference)?.toLowerCase();
  if (prefRaw && prefRaw !== "auto") {
    const preferred = normalizeAiFailoverProviderId(prefRaw);
    if (preferred) {
      return [preferred, ...base.filter((p) => p !== preferred)];
    }
  }

  return base;
}

function firstNonEmpty(...values: Array<string | undefined | null>): string | undefined {
  for (const raw of values) {
    const cleaned = sanitizeEnvValue(raw);
    if (cleaned) return cleaned;
  }
  return undefined;
}

function collectNumberedEnvKeys(
  envMap: Record<string, string | undefined>,
  prefix: string,
  extraValues: Array<string | undefined | null> = [],
): string[] {
  const list: string[] = [];
  const push = (raw: string | undefined | null) => {
    const cleaned = sanitizeEnvValue(raw);
    if (cleaned && !list.includes(cleaned)) {
      list.push(cleaned);
    }
  };
  for (const val of extraValues) {
    push(val);
  }
  const csv = sanitizeEnvValue(envMap[`${prefix}S`]);
  if (csv) {
    for (const part of csv.split(",")) {
      push(part);
    }
  }
  for (let i = 1; i <= 20; i += 1) {
    push(envMap[`${prefix}_${i}`]);
  }
  push(envMap[prefix]);
  return list;
}

export interface OpenAiCompatUrlOptions {
  /** Override NODE_ENV for deterministic validation in tests. */
  nodeEnv?: string;
  /** Explicitly permit http://localhost outside production only. */
  allowHttpLocalhost?: boolean;
}

function parseIpv4(hostname: string): number[] | null {
  if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname)) return null;
  const parts = hostname.split(".").map(Number);
  return parts.every((part) => Number.isInteger(part) && part >= 0 && part <= 255) ? parts : null;
}

function parseIpv6(hostname: string): number[] | null {
  let value = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!value || value.includes("%")) return null;

  let ipv4Tail: number[] | null = null;
  if (value.includes(".")) {
    const splitAt = value.lastIndexOf(":");
    if (splitAt < 0) return null;
    ipv4Tail = parseIpv4(value.slice(splitAt + 1));
    if (!ipv4Tail) return null;
    const high = ((ipv4Tail[0]! << 8) | ipv4Tail[1]!).toString(16);
    const low = ((ipv4Tail[2]! << 8) | ipv4Tail[3]!).toString(16);
    const prefix = value.slice(0, splitAt);
    value = `${prefix}${prefix.endsWith(":") ? "" : ":"}${high}:${low}`;
  }

  const halves = value.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0]!.split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1]!.split(":") : [];
  if (halves.length === 1 && left.length !== 8) return null;
  const missing = 8 - left.length - right.length;
  if ((halves.length === 2 && missing < 1) || missing < 0) return null;
  const words = [...left, ...Array.from({ length: missing }, () => "0"), ...right].map((word) => {
    if (!/^[0-9a-f]{1,4}$/.test(word)) return Number.NaN;
    return Number.parseInt(word, 16);
  });
  return words.length === 8 && words.every(Number.isFinite) ? words : null;
}

function isUnsafeIpv4(parts: number[]): boolean {
  const [a, b, c] = parts;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b! >= 64 && b! <= 127) ||
    (a === 168 && b === 63 && c === 129 && parts[3] === 16) || // Azure platform virtual IP
    (a === 169 && b === 254) ||
    (a === 172 && b! >= 16 && b! <= 31) ||
    (a === 192 && b === 0) || // protocol assignments, documentation, and special-use
    (a === 192 && b === 31 && c === 196) ||
    (a === 192 && b === 52 && c === 193) ||
    (a === 192 && b === 88 && c === 99) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 175 && c === 48) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113) ||
    a! >= 224
  );
}

/** True only for IP addresses that are not safe public-unicast provider targets. */
export function isUnsafeOpenAiCompatIpAddress(rawAddress: string): boolean {
  const address = rawAddress.trim().replace(/^\[|\]$/g, "").toLowerCase();
  const ipv4 = parseIpv4(address);
  if (ipv4) return isUnsafeIpv4(ipv4);

  const words = parseIpv6(address);
  if (!words) return true;
  const allZero = words.every((word) => word === 0);
  const loopback = words.slice(0, 7).every((word) => word === 0) && words[7] === 1;
  if (allZero || loopback) return true;

  const isIpv4Mapped = words.slice(0, 5).every((word) => word === 0) && words[5] === 0xffff;
  const isIpv4Compatible = words.slice(0, 6).every((word) => word === 0);
  const isWellKnownNat64 = words[0] === 0x0064 && words[1] === 0xff9b && words.slice(2, 6).every((word) => word === 0);
  const isLocalUseNat64 = words[0] === 0x0064 && words[1] === 0xff9b && words[2] === 1;
  if (isIpv4Mapped || isIpv4Compatible || isWellKnownNat64) {
    const embedded = [(words[6]! >> 8) & 0xff, words[6]! & 0xff, (words[7]! >> 8) & 0xff, words[7]! & 0xff];
    if (isUnsafeIpv4(embedded)) return true;
  }
  if (isWellKnownNat64 || isLocalUseNat64) return true;

  // Public global-unicast IPv6 currently lives in 2000::/3. Failing closed on
  // every other range also blocks ULA, link-local, multicast, site-local,
  // unspecified, IPv4-compatible, and reserved transition ranges.
  if ((words[0]! & 0xe000) !== 0x2000) return true;
  if (words[0] === 0x2001 && (words[1]! <= 0x01ff || words[1] === 0x0db8)) return true; // special-purpose and documentation ranges
  if (words[0] === 0x2002) return true; // 6to4 transition addresses
  if (words[0] === 0x3fff && (words[1]! & 0xf000) === 0) return true; // IPv6 documentation prefix
  return false;
}

function isUnsafeIpLiteral(hostname: string): boolean {
  const ipv4 = parseIpv4(hostname);
  if (ipv4) return isUnsafeIpv4(ipv4);
  return parseIpv6(hostname) !== null && isUnsafeOpenAiCompatIpAddress(hostname);
}

const BLOCKED_PROVIDER_HOSTNAMES = new Set([
  "metadata",
  "metadata.google",
  "metadata.azure.com",
  "instance-data",
]);

/** Reject known local/metadata names and unsafe IP literals before DNS resolution. */
export function isUnsafeOpenAiCompatHostname(rawHostname: string): boolean {
  const hostname = rawHostname.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  return (
    !hostname ||
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    BLOCKED_PROVIDER_HOSTNAMES.has(hostname) ||
    hostname.endsWith(".internal") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".localdomain") ||
    hostname.endsWith(".home.arpa") ||
    hostname.endsWith(".lan") ||
    isUnsafeIpLiteral(hostname)
  );
}

function validateOpenAiCompatUrl(
  raw: string,
  options: OpenAiCompatUrlOptions = {},
): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new ApiError("VALIDATION_FAILED", "OpenAI-compatible URL must be a valid absolute URL.");
  }

  const hostname = parsed.hostname.toLowerCase().replace(/\.$/, "");
  const nodeEnv = options.nodeEnv ?? (typeof process !== "undefined" ? process.env.NODE_ENV : undefined);
  const allowHttpLocalhost = options.allowHttpLocalhost ?? nodeEnv !== "production";
  const isAllowedLocalHttp = parsed.protocol === "http:" && allowHttpLocalhost && hostname === "localhost";

  if (parsed.protocol !== "https:" && !isAllowedLocalHttp) {
    throw new ApiError("VALIDATION_FAILED", "OpenAI-compatible URLs must use HTTPS (only non-production http://localhost is allowed).");
  }
  if (parsed.username || parsed.password) {
    throw new ApiError("VALIDATION_FAILED", "OpenAI-compatible URLs cannot include embedded credentials.");
  }
  if (parsed.search || parsed.hash) {
    throw new ApiError("VALIDATION_FAILED", "OpenAI-compatible base URLs cannot include a query string or fragment.");
  }
  if (isUnsafeIpLiteral(hostname)) {
    throw new ApiError("VALIDATION_FAILED", "OpenAI-compatible URLs cannot target loopback, private, link-local, or reserved IP addresses.");
  }
  if (isUnsafeOpenAiCompatHostname(hostname) && !isAllowedLocalHttp) {
    throw new ApiError("VALIDATION_FAILED", "OpenAI-compatible URLs cannot target local or cloud metadata hostnames.");
  }
  return parsed.toString().replace(/\/+$/, "");
}

/** Validate an OpenAI-compatible URL while preserving its endpoint path. */
export function validateOpenAiCompatRequestUrl(
  raw?: string | null,
  options: OpenAiCompatUrlOptions = {},
): string {
  const clean = sanitizeEnvValue(raw);
  if (!clean) throw new TypeError("OpenAI-compatible URL is required.");
  return validateOpenAiCompatUrl(clean, options);
}

export function normalizeOpenAiCompatBaseUrl(
  raw?: string | null,
  options: OpenAiCompatUrlOptions = {},
): string {
  const clean = sanitizeEnvValue(raw);
  if (!clean) return DEFAULT_OPENAI_COMPAT_BASE_URL;
  return validateOpenAiCompatUrl(clean, options).replace(/\/chat\/completions$/i, "");
}

export function resolveAiGatewayKeys(
  keys?: AiGatewayKeys,
  envMap: Record<string, string | undefined> = typeof process !== "undefined" ? process.env : {},
): AiGatewayKeys {
  const geminiKeys = collectNumberedEnvKeys(envMap, "GEMINI_API_KEY", [
    keys?.geminiKey,
    ...(keys?.geminiKeys ?? []),
    envMap.GOOGLE_API_KEY,
  ]);
  const groqKeys = collectNumberedEnvKeys(envMap, "GROQ_API_KEY", [
    keys?.groqKey,
    ...(keys?.groqKeys ?? []),
  ]);
  const openrouterKeys = collectNumberedEnvKeys(envMap, "OPENROUTER_API_KEY", [
    keys?.openrouterKey,
    ...(keys?.openrouterKeys ?? []),
  ]);
  const requestCompatBaseUrl = firstNonEmpty(keys?.openaiCompatBaseUrl);
  const userCompatKeys = collectNumberedEnvKeys({}, "OPENAI_API_KEY", [
    keys?.openaiCompatKey,
    ...(keys?.openaiCompatKeys ?? []),
  ]);
  // A caller-controlled base URL is a separate trust domain: never add any
  // process/server OpenAI key to the request's key set.
  const openaiCompatKeys = requestCompatBaseUrl
    ? userCompatKeys
    : collectNumberedEnvKeys(envMap, "OPENAI_API_KEY", userCompatKeys);

  const geminiKey = geminiKeys[0];
  const groqKey = groqKeys[0];
  const openrouterKey = openrouterKeys[0];
  const openaiCompatKey = openaiCompatKeys[0];
  const rawCompatBaseUrl = firstNonEmpty(keys?.openaiCompatBaseUrl, envMap.OPENAI_BASE_URL);

  return {
    ...(geminiKey ? { geminiKey, geminiKeys } : {}),
    geminiModel: normalizeGeminiModelId(
      firstNonEmpty(keys?.geminiModel, envMap.GEMINI_MODEL),
      DEFAULT_GEMINI_MODEL,
    ),
    ...(openrouterKey ? { openrouterKey, openrouterKeys } : {}),
    openrouterModel:
      firstNonEmpty(keys?.openrouterModel, envMap.OPENROUTER_MODEL) ?? DEFAULT_OPENROUTER_MODEL,
    ...(groqKey ? { groqKey, groqKeys } : {}),
    groqModel: firstNonEmpty(keys?.groqModel, envMap.GROQ_MODEL) ?? DEFAULT_GROQ_MODEL,
    ...(openaiCompatKey ? { openaiCompatKey, openaiCompatKeys } : {}),
    ...(rawCompatBaseUrl
      ? { openaiCompatBaseUrl: normalizeOpenAiCompatBaseUrl(rawCompatBaseUrl) }
      : {}),
    openaiCompatModel:
      firstNonEmpty(keys?.openaiCompatModel, envMap.OPENAI_MODEL) ??
      DEFAULT_OPENAI_COMPAT_MODEL,
  };
}

export function classifyHttpFailoverStatus(
  status: number,
  bodyText = "",
): { retryable: boolean; reason: AiFailoverFailureReason } {
  if (status === 429) {
    return { retryable: true, reason: "rate_limit" };
  }
  if (status === 503 || status === 502 || status === 504 || status === 500 || status >= 500) {
    return { retryable: true, reason: "service_unavailable" };
  }
  if (status === 408) {
    return { retryable: true, reason: "timeout" };
  }
  if (status === 451 || REGION_BLOCK_RE.test(bodyText)) {
    return { retryable: true, reason: "region_blocked" };
  }
  if (status === 401 || status === 403) {
    return { retryable: true, reason: "auth_error" };
  }
  if (status === 404) {
    return { retryable: true, reason: "model_not_found" };
  }
  if (status === 400) {
    return { retryable: true, reason: "bad_request" };
  }
  return { retryable: true, reason: "provider_error" };
}

export function isFailoverTriggerError(err: unknown): {
  retryable: boolean;
  reason: AiFailoverFailureReason;
} {
  if (err instanceof DOMException && err.name === "AbortError") {
    return { retryable: true, reason: "timeout" };
  }
  if (err instanceof Error) {
    if (err.name === "AbortError" || /timed?\s*out|timeout/i.test(err.message)) {
      return { retryable: true, reason: "timeout" };
    }
    if (REGION_BLOCK_RE.test(err.message)) {
      return { retryable: true, reason: "region_blocked" };
    }
    if (/429|rate.?limit|quota/i.test(err.message)) {
      return { retryable: true, reason: "rate_limit" };
    }
    if (/503|service unavailable|overloaded/i.test(err.message)) {
      return { retryable: true, reason: "service_unavailable" };
    }
  }
  return { retryable: true, reason: "network_error" };
}

function redactKeysFromText(text: string, keys: AiGatewayKeys): string {
  let clean = text.replace(SECRET_TOKEN_RE, "[REDACTED]");
  const secrets = [
    keys.geminiKey,
    ...(keys.geminiKeys ?? []),
    keys.openrouterKey,
    ...(keys.openrouterKeys ?? []),
    keys.groqKey,
    ...(keys.groqKeys ?? []),
    keys.openaiCompatKey,
    ...(keys.openaiCompatKeys ?? []),
  ];
  for (const s of secrets) {
    if (s && s.length >= 4) {
      clean = clean.split(s).join("[REDACTED]");
    }
  }
  return clean.slice(0, 300);
}

function looksLikeValidJsonText(rawText: string): boolean {
  const trimmed = rawText.trim();
  if (!trimmed) return false;
  const unfenced = trimmed
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  try {
    JSON.parse(unfenced);
    return true;
  } catch {
    const firstBrace = unfenced.indexOf("{");
    const lastBrace = unfenced.lastIndexOf("}");
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      try {
        JSON.parse(unfenced.slice(firstBrace, lastBrace + 1));
        return true;
      } catch {
        // ignore
      }
    }
    const firstBracket = unfenced.indexOf("[");
    const lastBracket = unfenced.lastIndexOf("]");
    if (firstBracket >= 0 && lastBracket > firstBracket) {
      try {
        JSON.parse(unfenced.slice(firstBracket, lastBracket + 1));
        return true;
      } catch {
        // ignore
      }
    }
    return false;
  }
}

async function fetchWithAttemptTimeout(
  fetchFn: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
  outerSignal?: AbortSignal,
): Promise<Response> {
  const controller = new AbortController();
  let timedOut = false;
  const onOuterAbort = () => controller.abort(outerSignal?.reason);
  if (outerSignal) {
    if (outerSignal.aborted) controller.abort(outerSignal.reason);
    else outerSignal.addEventListener("abort", onOuterAbort, { once: true });
  }
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error(`Request timeout after ${timeoutMs}ms`));
  }, timeoutMs);

  try {
    return await fetchFn(url, { ...init, redirect: "error", signal: controller.signal });
  } catch (err) {
    if (timedOut) {
      const timeoutErr = new Error(`Request timeout after ${timeoutMs}ms`);
      timeoutErr.name = "AbortError";
      throw timeoutErr;
    }
    throw err;
  } finally {
    clearTimeout(timer);
    if (outerSignal) {
      outerSignal.removeEventListener("abort", onOuterAbort);
    }
  }
}

interface ProviderPlanEntry {
  provider: AiFailoverProviderId;
  model: string;
  call: (signalTimeoutMs: number) => Promise<{ status: number; ok: boolean; text?: string; detail?: string }>;
}

function buildProviderPlan(
  resolved: AiGatewayKeys,
  params: GenerateTextFailoverParams,
  fetchFn: typeof fetch,
): ProviderPlanEntry[] {
  const temperature = params.temperature ?? 0.25;
  const maxTokens = params.maxTokens;
  const userImages = (params.userImages ?? [])
    .slice(0, 8)
    .filter(
      (image) =>
        image.dataBase64.length > 0 &&
        image.dataBase64.length <= 2_500_000 &&
        /^[A-Za-z0-9+/]+={0,2}$/.test(image.dataBase64),
    );
  const order = resolveAiProviderOrder({
    providerPreference: params.providerPreference,
    providerOrder: params.providerOrder,
    envMap: params.envMap,
  });
  const plan: ProviderPlanEntry[] = [];

  const pushGeminiEntries = () => {
    const geminiKeys =
      resolved.geminiKeys && resolved.geminiKeys.length > 0
        ? resolved.geminiKeys
        : resolved.geminiKey
          ? [resolved.geminiKey]
          : [];
    const model = normalizeGeminiModelId(resolved.geminiModel, DEFAULT_GEMINI_MODEL);
    for (const apiKey of geminiKeys) {
      plan.push({
        provider: "gemini",
        model,
        async call(timeoutMs) {
          const buildBody = (plainFallback: boolean) =>
            sanitizeGeminiRequestBody({
              ...(!plainFallback && params.systemPrompt
                ? { systemInstruction: { parts: [{ text: params.systemPrompt }] } }
                : {}),
              contents: [
                {
                  role: "user",
                  parts: [
                    {
                      text:
                        plainFallback && params.systemPrompt
                          ? `${params.systemPrompt}\n\n${params.userPrompt}`
                          : params.userPrompt,
                    },
                    ...userImages.map((image) => ({
                      inlineData: {
                        mimeType: image.mimeType,
                        data: image.dataBase64,
                      },
                    })),
                  ],
                },
              ],
              generationConfig: {
                temperature,
                ...(maxTokens ? { maxOutputTokens: maxTokens } : {}),
                ...(!plainFallback && params.responseMimeType
                  ? { responseMimeType: params.responseMimeType }
                  : {}),
              },
            });

          let res = await fetchWithAttemptTimeout(
            fetchFn,
            `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(buildBody(false)),
            },
            timeoutMs,
            params.signal,
          );

          if (res.status === 400 && (params.responseMimeType || params.systemPrompt)) {
            const previewErr = await res.clone().text().catch(() => "");
            if (
              /response_mime_type|json mode|system.?instruction|developer instruction|not enabled/i.test(
                previewErr,
              )
            ) {
              res = await fetchWithAttemptTimeout(
                fetchFn,
                `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`,
                {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify(buildBody(true)),
                },
                timeoutMs,
                params.signal,
              );
            }
          }

          if (!res.ok) {
            const detail = redactKeysFromText(await res.text().catch(() => ""), resolved);
            return { status: res.status, ok: false, detail };
          }
          const json = (await res.json()) as {
            candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
          };
          const text = json.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
          return { status: res.status, ok: true, text };
        },
      });
    }
  };

  const pushOpenAiStyle = (opts: {
    provider: "openrouter" | "groq" | "openai-compat";
    url: string;
    apiKey: string;
    model: string;
    extraHeaders?: Record<string, string>;
  }) => {
    plan.push({
      provider: opts.provider,
      model: opts.model,
      async call(timeoutMs) {
        type OpenAiMessageContent =
          | string
          | Array<
              | { type: "text"; text: string }
              | { type: "image_url"; image_url: { url: string } }
            >;
        const messages: Array<{ role: "system" | "user"; content: OpenAiMessageContent }> = [];
        if (params.systemPrompt) {
          messages.push({ role: "system", content: params.systemPrompt });
        }
        const userContent: OpenAiMessageContent = userImages.length > 0
          ? [
              { type: "text", text: params.userPrompt },
              ...userImages.map((image) => ({
                type: "image_url" as const,
                image_url: { url: `data:${image.mimeType};base64,${image.dataBase64}` },
              })),
            ]
          : params.userPrompt;
        messages.push({ role: "user", content: userContent });

        const res = await fetchWithAttemptTimeout(
          fetchFn,
          opts.url,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${opts.apiKey}`,
              "Content-Type": "application/json",
              ...(opts.extraHeaders ?? {}),
            },
            body: JSON.stringify({
              model: opts.model,
              temperature,
              ...(maxTokens ? { max_tokens: maxTokens } : {}),
              ...(params.responseMimeType === "application/json"
                ? { response_format: { type: "json_object" } }
                : {}),
              messages,
            }),
          },
          timeoutMs,
          params.signal,
        );

        if (!res.ok) {
          const detail = redactKeysFromText(await res.text().catch(() => ""), resolved);
          return { status: res.status, ok: false, detail };
        }
        const json = (await res.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
        };
        const text = json.choices?.[0]?.message?.content ?? "";
        return { status: res.status, ok: true, text };
      },
    });
  };

  for (const provider of order) {
    if (provider === "gemini") {
      pushGeminiEntries();
    } else if (provider === "groq") {
      const groqKeys =
        resolved.groqKeys && resolved.groqKeys.length > 0
          ? resolved.groqKeys
          : resolved.groqKey
            ? [resolved.groqKey]
            : [];
      for (const apiKey of groqKeys) {
        pushOpenAiStyle({
          provider: "groq",
          url: "https://api.groq.com/openai/v1/chat/completions",
          apiKey,
          model: resolved.groqModel ?? DEFAULT_GROQ_MODEL,
        });
      }
    } else if (provider === "openrouter") {
      const openrouterKeys =
        resolved.openrouterKeys && resolved.openrouterKeys.length > 0
          ? resolved.openrouterKeys
          : resolved.openrouterKey
            ? [resolved.openrouterKey]
            : [];
      for (const apiKey of openrouterKeys) {
        pushOpenAiStyle({
          provider: "openrouter",
          url: "https://openrouter.ai/api/v1/chat/completions",
          apiKey,
          model: resolved.openrouterModel ?? DEFAULT_OPENROUTER_MODEL,
          extraHeaders: { "X-Title": "ALICE Recap Studio" },
        });
      }
    } else if (provider === "openai-compat") {
      const compatKeys =
        resolved.openaiCompatKeys && resolved.openaiCompatKeys.length > 0
          ? resolved.openaiCompatKeys
          : resolved.openaiCompatKey
            ? [resolved.openaiCompatKey]
            : [];
      if (compatKeys.length > 0) {
        const base = normalizeOpenAiCompatBaseUrl(resolved.openaiCompatBaseUrl);
        for (const apiKey of compatKeys) {
          pushOpenAiStyle({
            provider: "openai-compat",
            url: `${base}/chat/completions`,
            apiKey,
            model: resolved.openaiCompatModel ?? DEFAULT_OPENAI_COMPAT_MODEL,
          });
        }
      }
    }
  }

  return plan;
}

/**
 * Generates text across configured AI providers with automatic failover honoring
 * `AI_PROVIDER_ORDER` (default: Gemini -> Groq -> OpenRouter -> OpenAI-compatible)
 * or an explicit per-request `providerPreference` (Step 2 AI Engine).
 * Automatically fails over on HTTP 400, 401, 403, 404, 408, 429, 5xx, timeouts,
 * region blocks, empty text, or invalid JSON responses.
 */
export async function generateTextWithFailover(
  params: GenerateTextFailoverParams,
): Promise<GenerateTextFailoverResult> {
  const fetchFn = params.fetchImpl ?? fetch;
  const timeoutMs = Math.max(250, Math.min(120_000, params.timeoutMs ?? DEFAULT_TIMEOUT_MS));
  const resolved = resolveAiGatewayKeys(params.keys, params.envMap);
  const requestCompatBaseUrl = firstNonEmpty(params.keys?.openaiCompatBaseUrl);
  const requestCompatKeys = collectNumberedEnvKeys({}, "OPENAI_API_KEY", [
    params.keys?.openaiCompatKey,
    ...(params.keys?.openaiCompatKeys ?? []),
  ]);
  if (requestCompatBaseUrl && requestCompatKeys.length === 0) {
    throw new AiGatewayFailoverError(
      "GEMINI_KEY_NEEDED",
      "A user-supplied OpenAI-compatible API key is required when using a custom base URL.",
      [],
    );
  }
  const plan = buildProviderPlan(resolved, params, fetchFn);
  const shouldValidateJson =
    params.validateJson ?? params.responseMimeType === "application/json";

  if (plan.length === 0) {
    throw new AiGatewayFailoverError(
      "GEMINI_KEY_NEEDED",
      "No AI provider key configured. Add Gemini, Groq, OpenRouter, or an OpenAI-compatible key.",
      [],
    );
  }

  const attempts: AiGatewayAttempt[] = [];

  for (let idx = 0; idx < plan.length; idx += 1) {
    if (params.signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    const entry = plan[idx]!;
    const nextProvider = idx < plan.length - 1 ? plan[idx + 1]?.provider : undefined;
    const started = Date.now();
    try {
      const outcome = await entry.call(timeoutMs);
      const durationMs = Date.now() - started;

      if (outcome.ok && outcome.text && outcome.text.trim()) {
        if (shouldValidateJson && !looksLikeValidJsonText(outcome.text)) {
          const attempt: AiGatewayAttempt = {
            provider: entry.provider,
            model: entry.model,
            ok: false,
            status: outcome.status,
            reason: "invalid_json",
            detail: "Provider returned non-JSON response",
            durationMs,
          };
          attempts.push(attempt);
          params.onAttempt?.(attempt, { index: idx, total: plan.length, nextProvider });
          continue;
        }
        const attempt: AiGatewayAttempt = {
          provider: entry.provider,
          model: entry.model,
          ok: true,
          status: outcome.status,
          durationMs,
        };
        attempts.push(attempt);
        params.onAttempt?.(attempt, { index: idx, total: plan.length });
        return {
          text: outcome.text,
          providerUsed: entry.provider,
          modelUsed: entry.model,
          failoverUsed: idx > 0,
          attempts,
        };
      }

      if (outcome.ok && (!outcome.text || !outcome.text.trim())) {
        const attempt: AiGatewayAttempt = {
          provider: entry.provider,
          model: entry.model,
          ok: false,
          status: outcome.status,
          reason: "empty_response",
          detail: "Provider returned empty text",
          durationMs,
        };
        attempts.push(attempt);
        params.onAttempt?.(attempt, { index: idx, total: plan.length, nextProvider });
        continue;
      }

      const classified = classifyHttpFailoverStatus(outcome.status, outcome.detail);
      const attempt: AiGatewayAttempt = {
        provider: entry.provider,
        model: entry.model,
        ok: false,
        status: outcome.status,
        reason: classified.reason,
        detail: outcome.detail,
        durationMs,
      };
      attempts.push(attempt);
      params.onAttempt?.(attempt, { index: idx, total: plan.length, nextProvider });

      if (idx >= plan.length - 1) break;
      continue;
    } catch (err) {
      if (params.signal?.aborted) {
        throw err;
      }
      const durationMs = Date.now() - started;
      const classified = isFailoverTriggerError(err);
      const detail = redactKeysFromText(
        err instanceof Error ? err.message : String(err),
        resolved,
      );
      const attempt: AiGatewayAttempt = {
        provider: entry.provider,
        model: entry.model,
        ok: false,
        reason: classified.reason,
        detail,
        durationMs,
      };
      attempts.push(attempt);
      params.onAttempt?.(attempt, { index: idx, total: plan.length, nextProvider });
    }
  }

  const any429 = attempts.some((a) => a.status === 429 || a.reason === "rate_limit");
  const lastStatus = attempts.at(-1)?.status;
  const summary = attempts
    .map((a) => `${a.provider}(${a.status ?? a.reason ?? "err"})`)
    .join(" -> ");

  throw new AiGatewayFailoverError(
    any429 && attempts.every((a) => a.status === 429 || a.reason === "rate_limit")
      ? "RATE_LIMITED_PROVIDER"
      : "TRANSLATE_UNREACHABLE",
    `All configured AI providers failed: ${summary}`,
    attempts,
    lastStatus,
  );
}
