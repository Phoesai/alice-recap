import type { LookupAddress, LookupOptions } from "node:dns";
import type { IncomingMessage, RequestOptions } from "node:http";
import { ApiError } from "./errors.js";
import { isUnsafeOpenAiCompatHostname, isUnsafeOpenAiCompatIpAddress } from "./ai-gateway.js";

const MAX_PROVIDER_RESPONSE_BYTES = 20 * 1024 * 1024;
const PROVIDER_SOCKET_TIMEOUT_MS = 120_000;
const CLOUDFLARE_BUILT_IN_PROVIDER_HOSTNAMES = new Set([
  "api.assemblyai.com",
  "api.deepseek.com",
  "api.elevenlabs.io",
  "api.fish.audio",
  "api.groq.com",
  "api.openai.com",
  "generativelanguage.googleapis.com",
  "oauth2.googleapis.com",
  "openidconnect.googleapis.com",
  "openrouter.ai",
  "translate.google.com",
]);
type NodeDnsPromises = typeof import("node:dns/promises");
type NodeHttpModule = typeof import("node:http");
type NodeHttpsModule = typeof import("node:https");

async function loadNodeModule<T>(specifier: string): Promise<T> {
  try {
    if (typeof process !== "undefined" && typeof process.getBuiltinModule === "function") {
      const builtin = process.getBuiltinModule(specifier);
      if (builtin) return builtin as T;
    }
    // Construct the fallback lazily: Edge/Worker runtimes forbid dynamic code
    // evaluation, but never reach this path because they use fixed-origin fetch.
    const importNodeModule = new Function("specifier", "return import(specifier)") as (
      moduleSpecifier: string,
    ) => Promise<unknown>;
    return (await importNodeModule(specifier)) as T;
  } catch {
    throw new ApiError(
      "VALIDATION_FAILED",
      "Safe DNS-pinned provider requests are unavailable in this runtime.",
    );
  }
}

type PinnedLookup = NonNullable<RequestOptions["lookup"]>;
type LookupCallback = Parameters<PinnedLookup>[2];

function normalizedHostname(hostname: string): string {
  return hostname.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
}

function isDevelopmentLocalhost(): boolean {
  const nodeEnv = typeof process !== "undefined" ? process.env.NODE_ENV : undefined;
  return nodeEnv?.trim().toLowerCase() !== "production";
}

function isCloudflareWorkerRuntime(): boolean {
  return (
    typeof (globalThis as typeof globalThis & { WebSocketPair?: unknown }).WebSocketPair !== "undefined" ||
    (typeof navigator !== "undefined" && navigator.userAgent === "Cloudflare-Workers") ||
    (typeof process !== "undefined" &&
      (process.env.CLOUDFLARE === "1" || process.env.CF_PAGES === "1"))
  );
}

function isLoopbackAddress(address: string): boolean {
  const normalized = normalizedHostname(address);
  return normalized === "::1" || /^127(?:\.\d{1,3}){3}$/.test(normalized);
}

function isAllowedDevelopmentLocalhost(hostname: string, protocol: string): boolean {
  return protocol === "http:" && normalizedHostname(hostname) === "localhost" && isDevelopmentLocalhost();
}

/** Resolve a provider hostname once and fail closed if any DNS answer is unsafe. */
export async function resolvePublicProviderAddresses(
  rawHostname: string,
  options: {
    lookupImpl?: (hostname: string) => Promise<LookupAddress[]>;
    allowDevelopmentLocalhost?: boolean;
  } = {},
): Promise<LookupAddress[]> {
  const hostname = normalizedHostname(rawHostname);
  const allowLocalhost = options.allowDevelopmentLocalhost === true && hostname === "localhost";
  if (!hostname || (isUnsafeOpenAiCompatHostname(hostname) && !allowLocalhost)) {
    throw new ApiError("VALIDATION_FAILED", "Provider URL cannot target a local or cloud metadata host.");
  }

  let addresses: LookupAddress[];
  try {
    if (options.lookupImpl) {
      addresses = await options.lookupImpl(hostname);
    } else {
      const dns = await loadNodeModule<NodeDnsPromises>("node:dns/promises");
      addresses = await dns.lookup(hostname, { all: true, verbatim: true });
    }
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError("VALIDATION_FAILED", "Provider URL hostname could not be safely resolved.");
  }

  if (addresses.length === 0) {
    throw new ApiError("VALIDATION_FAILED", "Provider URL hostname did not resolve to a public address.");
  }

  const safe = addresses.every(({ address }) =>
    allowLocalhost ? isLoopbackAddress(address) : !isUnsafeOpenAiCompatIpAddress(address),
  );
  if (!safe) {
    throw new ApiError("VALIDATION_FAILED", "Provider URL hostname resolves to a local, private, link-local, or reserved address.");
  }
  return addresses.map(({ address, family }) => ({ address, family }));
}

/**
 * Build the socket lookup used by the HTTP request from the already-vetted DNS
 * answers. This pins the actual connection to the checked IPs and prevents a
 * second DNS lookup from turning a public preflight answer into a private target.
 */
export function createPinnedProviderLookup(
  targetHostname: string,
  addresses: readonly LookupAddress[],
): PinnedLookup {
  const expectedHostname = normalizedHostname(targetHostname);
  return ((requestedHostname: string, options: LookupOptions, callback: LookupCallback) => {
    const requested = normalizedHostname(requestedHostname);
    if (requested !== expectedHostname) {
      const error = Object.assign(new Error("Unexpected hostname in pinned provider lookup."), {
        code: "EHOSTUNREACH",
      }) as NodeJS.ErrnoException;
      callback(error, "", 0);
      return;
    }

    const family = typeof options === "number" ? options : options.family ?? 0;
    const candidates = addresses.filter((entry) => family === 0 || entry.family === family);
    if (candidates.length === 0) {
      const error = Object.assign(new Error("No vetted provider address for the requested family."), {
        code: "ENOTFOUND",
      }) as NodeJS.ErrnoException;
      callback(error, "", 0);
      return;
    }

    if (typeof options === "object" && options.all) {
      callback(null, candidates);
      return;
    }
    callback(null, candidates[0]!.address, candidates[0]!.family);
  }) as PinnedLookup;
}

async function bodyToBuffer(
  body: BodyInit | null | undefined,
): Promise<{ buffer: Buffer; contentType?: string } | undefined> {
  if (body == null) return undefined;
  const response = new Response(body);
  const buffer = Buffer.from(await response.arrayBuffer());
  const contentType = response.headers.get("content-type") ?? undefined;
  return { buffer, ...(contentType ? { contentType } : {}) };
}

function responseHeadersFromNode(response: IncomingMessage): Headers {
  const headers = new Headers();
  for (const [name, rawValue] of Object.entries(response.headers)) {
    if (rawValue === undefined) continue;
    if (Array.isArray(rawValue)) {
      for (const value of rawValue) headers.append(name, value);
    } else {
      headers.set(name, rawValue);
    }
  }
  return headers;
}

function streamNodeResponseBody(response: IncomingMessage): ReadableStream<Uint8Array> {
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  let closed = false;
  const cleanup = () => {
    response.off("data", onData);
    response.off("end", onEnd);
    response.off("error", onError);
  };
  const onData = (chunk: Buffer | string) => {
    if (closed || !controller) return;
    try {
      const bytes = Buffer.from(chunk);
      controller.enqueue(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
      if (controller.desiredSize !== null && controller.desiredSize <= 0) response.pause();
    } catch (error) {
      closed = true;
      cleanup();
      response.destroy(error instanceof Error ? error : undefined);
    }
  };
  const onEnd = () => {
    if (closed) return;
    closed = true;
    cleanup();
    controller?.close();
  };
  const onError = (error: Error) => {
    if (closed) return;
    closed = true;
    cleanup();
    controller?.error(error);
  };

  response.pause();
  return new ReadableStream<Uint8Array>({
    start(streamController) {
      controller = streamController;
      response.on("data", onData);
      response.once("end", onEnd);
      response.once("error", onError);
    },
    pull() {
      if (!closed) response.resume();
    },
    cancel(reason) {
      if (closed) return;
      closed = true;
      cleanup();
      response.destroy(reason instanceof Error ? reason : undefined);
    },
  });
}

/**
 * Server-side fetch for provider calls and other trusted server egress. Every
 * hostname is resolved, checked against public-address policy, and pinned to the
 * vetted IPs before connecting, including built-in provider origins. Redirects
 * are rejected unless the caller explicitly requests `manual`, in which case the
 * caller must validate and pin every subsequent destination. `streamResponse`
 * exposes the response as a backpressure-aware body stream; callers must enforce
 * their own byte limit while consuming it. On Cloudflare Workers, where Node
 * socket pinning is unavailable, only fixed provider origins use native fetch
 * with redirects disabled; custom endpoints fail closed. Do not import this
 * Node-only module into client components.
 */
export async function fetchWithPublicDnsPinning(
  input: RequestInfo | URL,
  init: RequestInit = {},
  options: {
    lookupImpl?: (hostname: string) => Promise<LookupAddress[]>;
    maxResponseBytes?: number;
    streamResponse?: boolean;
  } = {},
): Promise<Response> {
  const maxResponseBytes = options.maxResponseBytes ?? MAX_PROVIDER_RESPONSE_BYTES;
  if (!Number.isSafeInteger(maxResponseBytes) || maxResponseBytes < 1 || maxResponseBytes > MAX_PROVIDER_RESPONSE_BYTES) {
    throw new ApiError(
      "VALIDATION_FAILED",
      `Provider response limit must be between 1 and ${MAX_PROVIDER_RESPONSE_BYTES} bytes.`,
    );
  }

  const requestInput = input instanceof Request ? input : undefined;
  const rawUrl = input instanceof URL ? input.toString() : requestInput?.url ?? String(input);
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new ApiError("VALIDATION_FAILED", "Provider URL must be a valid absolute URL.");
  }

  const allowLocalhost = isAllowedDevelopmentLocalhost(url.hostname, url.protocol);
  if (url.protocol !== "https:" && !allowLocalhost) {
    throw new ApiError("VALIDATION_FAILED", "Provider requests must use HTTPS.");
  }
  if (url.username || url.password) {
    throw new ApiError("VALIDATION_FAILED", "Provider URLs cannot include embedded credentials.");
  }
  if (init.redirect && init.redirect !== "error" && init.redirect !== "manual") {
    throw new ApiError("VALIDATION_FAILED", "Automatic provider redirects are disabled.");
  }

  if (isCloudflareWorkerRuntime()) {
    if (!CLOUDFLARE_BUILT_IN_PROVIDER_HOSTNAMES.has(normalizedHostname(url.hostname))) {
      throw new ApiError(
        "VALIDATION_FAILED",
        "Custom provider endpoints require Node DNS pinning and are not supported in Cloudflare Workers.",
      );
    }
    return fetch(input, { ...init, redirect: "error" });
  }

  const addresses = await resolvePublicProviderAddresses(url.hostname, {
    lookupImpl: options.lookupImpl,
    allowDevelopmentLocalhost: allowLocalhost,
  });
  const lookup = createPinnedProviderLookup(url.hostname, addresses);
  const sourceHeaders = init.headers ?? requestInput?.headers;
  const headers = new Headers(sourceHeaders);
  headers.delete("host");
  const requestHeaders: Record<string, string> = Object.fromEntries(headers.entries());
  const [http, https] = await Promise.all([
    loadNodeModule<NodeHttpModule>("node:http"),
    loadNodeModule<NodeHttpsModule>("node:https"),
  ]);
  const bodyInit = init.body ?? (requestInput ? await requestInput.clone().arrayBuffer() : null);
  const encodedBody = await bodyToBuffer(bodyInit);
  if (encodedBody?.contentType && !headers.has("content-type")) {
    requestHeaders["content-type"] = encodedBody.contentType;
  }
  if (encodedBody && !headers.has("content-length")) {
    requestHeaders["content-length"] = String(encodedBody.buffer.byteLength);
  }

  const method = (init.method ?? requestInput?.method ?? (encodedBody ? "POST" : "GET")).toUpperCase();
  const signal = init.signal ?? requestInput?.signal;
  if (signal?.aborted) {
    throw signal.reason instanceof Error ? signal.reason : new DOMException("Aborted", "AbortError");
  }

  return await new Promise<Response>((resolve, reject) => {
    let settled = false;
    const finishError = (error: Error) => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    const requestOptions = {
      method,
      headers: requestHeaders,
      lookup,
      signal: signal ?? undefined,
      autoSelectFamily: true,
      autoSelectFamilyAttemptTimeout: 250,
    } as RequestOptions & { autoSelectFamily: boolean; autoSelectFamilyAttemptTimeout: number };
    const request = url.protocol === "https:"
      ? https.request(url, requestOptions)
      : http.request(url, requestOptions);

    request.setTimeout(PROVIDER_SOCKET_TIMEOUT_MS, () => {
      request.destroy(new Error(`Provider request timed out after ${PROVIDER_SOCKET_TIMEOUT_MS}ms.`));
    });
    request.once("error", finishError);
    request.once("response", (nodeResponse) => {
      const status = nodeResponse.statusCode ?? 502;
      if (status === 101) {
        nodeResponse.destroy();
        finishError(new TypeError("Protocol upgrades are not supported for provider requests."));
        return;
      }
      if (status >= 300 && status < 400 && init.redirect !== "manual") {
        nodeResponse.destroy();
        finishError(new TypeError("Provider redirects are disabled."));
        return;
      }

      const headers = responseHeadersFromNode(nodeResponse);
      const bodylessStatus = status === 204 || status === 205 || status === 304;
      if (options.streamResponse) {
        if (bodylessStatus) nodeResponse.resume();
        settled = true;
        resolve(new Response(
          bodylessStatus ? null : streamNodeResponseBody(nodeResponse),
          { status, statusText: nodeResponse.statusMessage, headers },
        ));
        return;
      }

      const chunks: Buffer[] = [];
      let size = 0;
      nodeResponse.on("data", (chunk: Buffer | string) => {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        size += buffer.byteLength;
        if (size > maxResponseBytes) {
          nodeResponse.destroy(new Error("Provider response exceeded the configured size limit."));
          request.destroy();
          finishError(new Error("Provider response exceeded the configured size limit."));
          return;
        }
        chunks.push(buffer);
      });
      nodeResponse.once("error", finishError);
      nodeResponse.once("end", () => {
        if (settled) return;
        settled = true;
        resolve(new Response(
          bodylessStatus ? null : Buffer.concat(chunks),
          {
            status,
            statusText: nodeResponse.statusMessage,
            headers,
          },
        ));
      });
    });

    if (encodedBody) request.write(encodedBody.buffer);
    request.end();
  });
}
