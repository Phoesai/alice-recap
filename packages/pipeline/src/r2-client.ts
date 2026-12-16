import { createHash, createHmac } from "node:crypto";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

export interface R2Config {
  bucket: string;
  endpoint: string;
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
  keyPrefix?: string;
  publicUrl?: string;
}

export interface R2ObjectStat {
  size: number;
  etag?: string;
  lastModified?: Date;
  contentType?: string;
}

export interface R2ListedObject {
  key: string;
  size: number;
  lastModified: Date;
  etag?: string;
}

const MULTIPART_THRESHOLD_BYTES = 32 * 1024 * 1024;
const MAX_BUFFERED_OBJECT_BYTES = 32 * 1024 * 1024;
const MULTIPART_PART_BYTES = 16 * 1024 * 1024;
const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);

export function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

export function encodeRfc3986Path(keyPath: string): string {
  return keyPath
    .split("/")
    .filter((seg) => seg.length > 0)
    .map(encodeRfc3986)
    .join("/");
}

async function readBodyBounded(response: Response, maxBytes: number): Promise<Buffer> {
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error(`R2 response exceeds the ${maxBytes}-byte in-memory buffer limit; use streaming storage APIs.`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)), size);
}

function sha256Hex(data: Buffer | string): string {
  return createHash("sha256").update(data).digest("hex");
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return createHmac("sha256", key).update(data, "utf8").digest();
}

function formatAmzDate(date: Date): { amzDate: string; dateStamp: string } {
  const iso = date.toISOString(); // YYYY-MM-DDTHH:mm:ss.sssZ
  const dateStamp = iso.slice(0, 10).replace(/-/g, "");
  const timeStamp = iso.slice(11, 19).replace(/:/g, "");
  return { amzDate: `${dateStamp}T${timeStamp}Z`, dateStamp };
}

function deriveSigningKey(
  secretAccessKey: string,
  dateStamp: string,
  region: string,
  service = "s3",
): Buffer {
  const kDate = hmacSha256(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, service);
  return hmacSha256(kService, "aws4_request");
}

function buildCanonicalQuery(params: Array<[string, string]>): string {
  return params
    .map(([k, v]): [string, string] => [encodeRfc3986(k), encodeRfc3986(v)])
    .sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) : a[0] < b[0] ? -1 : 1))
    .map(([k, v]) => `${k}=${v}`)
    .join("&");
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function extractXmlTag(block: string, tag: string): string | null {
  const m = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(block);
  return m ? decodeXmlEntities(m[1]!.trim()) : null;
}

export function inferContentType(relPath: string): string {
  const lower = relPath.toLowerCase();
  if (lower.endsWith(".mp4")) return "video/mp4";
  if (lower.endsWith(".webm")) return "video/webm";
  if (lower.endsWith(".mov")) return "video/quicktime";
  if (lower.endsWith(".mkv")) return "video/x-matroska";
  if (lower.endsWith(".wav")) return "audio/wav";
  if (lower.endsWith(".mp3")) return "audio/mpeg";
  if (lower.endsWith(".m4a")) return "audio/mp4";
  if (lower.endsWith(".ogg")) return "audio/ogg";
  if (lower.endsWith(".srt")) return "application/x-subrip; charset=utf-8";
  if (lower.endsWith(".ass")) return "text/plain; charset=utf-8";
  if (lower.endsWith(".txt")) return "text/plain; charset=utf-8";
  if (lower.endsWith(".json")) return "application/json; charset=utf-8";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".webp")) return "image/webp";
  return "application/octet-stream";
}

function createNotFoundError(key: string): Error & { code: string; statusCode: number } {
  const err = new Error(`ENOENT: R2 object not found: ${key}`) as Error & {
    code: string;
    statusCode: number;
  };
  err.code = "ENOENT";
  err.statusCode = 404;
  return err;
}

export interface SignedRequestInput {
  method: string;
  endpoint: string;
  bucket: string;
  objectKey?: string;
  queryParams?: Array<[string, string]>;
  headers?: Record<string, string>;
  payloadHash: string;
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
  now?: Date;
}

export function buildR2RequestUrl(opts: {
  endpoint: string;
  bucket: string;
  objectKey?: string;
  queryParams?: Array<[string, string]>;
}): { url: URL; canonicalUri: string; canonicalQuery: string } {
  const base = new URL(opts.endpoint.trim());
  const basePath = base.pathname.replace(/\/+$/, "");
  const bucketSeg = encodeRfc3986(opts.bucket);
  const keyPath = opts.objectKey ? encodeRfc3986Path(opts.objectKey) : "";
  const canonicalUri = keyPath
    ? `${basePath}/${bucketSeg}/${keyPath}`
    : `${basePath}/${bucketSeg}`;
  const canonicalQuery = opts.queryParams?.length ? buildCanonicalQuery(opts.queryParams) : "";
  const fullUrl = new URL(`${base.origin}${canonicalUri}${canonicalQuery ? `?${canonicalQuery}` : ""}`);
  return { url: fullUrl, canonicalUri, canonicalQuery };
}

export function signAwsV4Request(input: SignedRequestInput): {
  url: string;
  headers: Record<string, string>;
  signature: string;
} {
  const now = input.now ?? new Date();
  const { amzDate, dateStamp } = formatAmzDate(now);
  const { url, canonicalUri, canonicalQuery } = buildR2RequestUrl({
    endpoint: input.endpoint,
    bucket: input.bucket,
    objectKey: input.objectKey,
    queryParams: input.queryParams,
  });

  const lowerHeaders: Record<string, string> = {
    host: url.host,
    "x-amz-content-sha256": input.payloadHash,
    "x-amz-date": amzDate,
  };
  for (const [k, v] of Object.entries(input.headers ?? {})) {
    if (v !== undefined && v !== null && String(v).length > 0) {
      lowerHeaders[k.toLowerCase()] = String(v).trim();
    }
  }

  const sortedHeaderNames = Object.keys(lowerHeaders).sort();
  const canonicalHeaders = sortedHeaderNames
    .map((k) => `${k}:${lowerHeaders[k]!.replace(/\s+/g, " ")}\n`)
    .join("");
  const signedHeaders = sortedHeaderNames.join(";");

  const canonicalRequest = [
    input.method.toUpperCase(),
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    input.payloadHash,
  ].join("\n");

  const scope = `${dateStamp}/${input.region}/s3/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    scope,
    sha256Hex(canonicalRequest),
  ].join("\n");

  const signingKey = deriveSigningKey(input.secretAccessKey, dateStamp, input.region, "s3");
  const signature = createHmac("sha256", signingKey).update(stringToSign, "utf8").digest("hex");

  const authorization = `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  return {
    url: url.toString(),
    headers: {
      ...lowerHeaders,
      authorization,
    },
    signature,
  };
}

export function presignAwsV4Url(opts: {
  method?: "GET" | "PUT";
  endpoint: string;
  bucket: string;
  objectKey: string;
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
  expiresInSeconds?: number;
  responseContentDisposition?: string;
  responseContentType?: string;
  now?: Date;
}): string {
  const now = opts.now ?? new Date();
  const { amzDate, dateStamp } = formatAmzDate(now);
  const expires = Math.min(604_800, Math.max(1, Math.round(opts.expiresInSeconds ?? 1800)));
  const scope = `${dateStamp}/${opts.region}/s3/aws4_request`;

  const queryParams: Array<[string, string]> = [
    ["X-Amz-Algorithm", "AWS4-HMAC-SHA256"],
    ["X-Amz-Credential", `${opts.accessKeyId}/${scope}`],
    ["X-Amz-Date", amzDate],
    ["X-Amz-Expires", String(expires)],
    ["X-Amz-SignedHeaders", "host"],
  ];
  if (opts.responseContentDisposition) {
    queryParams.push(["response-content-disposition", opts.responseContentDisposition]);
  }
  if (opts.responseContentType) {
    queryParams.push(["response-content-type", opts.responseContentType]);
  }

  const { url, canonicalUri, canonicalQuery } = buildR2RequestUrl({
    endpoint: opts.endpoint,
    bucket: opts.bucket,
    objectKey: opts.objectKey,
    queryParams,
  });

  const canonicalRequest = [
    (opts.method ?? "GET").toUpperCase(),
    canonicalUri,
    canonicalQuery,
    `host:${url.host}\n`,
    "host",
    "UNSIGNED-PAYLOAD",
  ].join("\n");

  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    scope,
    sha256Hex(canonicalRequest),
  ].join("\n");

  const signingKey = deriveSigningKey(opts.secretAccessKey, dateStamp, opts.region, "s3");
  const signature = createHmac("sha256", signingKey).update(stringToSign, "utf8").digest("hex");

  return `${url.toString()}&X-Amz-Signature=${signature}`;
}

export class R2Client {
  readonly config: R2Config;
  private readonly normalizedPrefix: string;

  constructor(config: R2Config) {
    this.config = {
      ...config,
      endpoint: config.endpoint.replace(/\/+$/, ""),
      region: config.region || "auto",
    };
    this.normalizedPrefix = (config.keyPrefix ?? "")
      .replace(/\\/g, "/")
      .replace(/^\/+|\/+$/g, "");
  }

  toBucketKey(relPath: string): string {
    const clean = relPath.replace(/\\/g, "/").replace(/^\/+/, "");
    return this.normalizedPrefix ? `${this.normalizedPrefix}/${clean}` : clean;
  }

  fromBucketKey(bucketKey: string): string {
    if (!this.normalizedPrefix) return bucketKey;
    const prefixSlash = `${this.normalizedPrefix}/`;
    return bucketKey.startsWith(prefixSlash) ? bucketKey.slice(prefixSlash.length) : bucketKey;
  }

  private async request(opts: {
    method: string;
    objectKey?: string;
    queryParams?: Array<[string, string]>;
    headers?: Record<string, string>;
    body?: Buffer | Uint8Array | string;
    payloadHash?: string;
    attempts?: number;
  }): Promise<Response> {
    const bodyBuf =
      opts.body === undefined
        ? undefined
        : Buffer.isBuffer(opts.body)
          ? opts.body
          : typeof opts.body === "string"
            ? Buffer.from(opts.body, "utf8")
            : Buffer.from(opts.body);

    const payloadHash =
      opts.payloadHash ?? (bodyBuf ? sha256Hex(bodyBuf) : sha256Hex(Buffer.alloc(0)));

    const maxAttempts = opts.attempts ?? 3;
    let lastError: unknown;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const signed = signAwsV4Request({
        method: opts.method,
        endpoint: this.config.endpoint,
        bucket: this.config.bucket,
        objectKey: opts.objectKey,
        queryParams: opts.queryParams,
        headers: opts.headers,
        payloadHash,
        accessKeyId: this.config.accessKeyId,
        secretAccessKey: this.config.secretAccessKey,
        region: this.config.region,
      });

      try {
        const res = await fetch(signed.url, {
          method: opts.method,
          headers: signed.headers,
          body: bodyBuf ? new Uint8Array(bodyBuf) : undefined,
        });

        if (RETRYABLE_STATUS.has(res.status) && attempt < maxAttempts) {
          await res.body?.cancel().catch(() => {});
          await new Promise((r) => setTimeout(r, 150 * 2 ** (attempt - 1)));
          continue;
        }
        return res;
      } catch (err) {
        lastError = err;
        if (attempt < maxAttempts) {
          await new Promise((r) => setTimeout(r, 150 * 2 ** (attempt - 1)));
          continue;
        }
      }
    }

    throw lastError instanceof Error ? lastError : new Error("R2 request failed");
  }

  async headObject(relPath: string): Promise<R2ObjectStat | null> {
    const key = this.toBucketKey(relPath);
    const res = await this.request({ method: "HEAD", objectKey: key });
    await res.body?.cancel().catch(() => {});
    if (res.status === 404) return null;
    if (!res.ok) {
      throw new Error(`R2 HeadObject failed (${res.status}) for ${relPath}`);
    }
    const size = Number.parseInt(res.headers.get("content-length") ?? "0", 10) || 0;
    const etagRaw = res.headers.get("etag") ?? undefined;
    const etag = etagRaw ? etagRaw.replace(/^"|"$/g, "") : undefined;
    const lmRaw = res.headers.get("last-modified");
    const lastModified = lmRaw ? new Date(lmRaw) : undefined;
    const contentType = res.headers.get("content-type") ?? undefined;
    return { size, etag, lastModified, contentType };
  }

  async getObject(relPath: string): Promise<Buffer> {
    const key = this.toBucketKey(relPath);
    const res = await this.request({ method: "GET", objectKey: key });
    if (res.status === 404) {
      await res.body?.cancel().catch(() => {});
      throw createNotFoundError(relPath);
    }
    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      throw new Error(`R2 GetObject failed (${res.status}) for ${relPath}: ${detail.slice(0, 200)}`);
    }
    const contentLength = Number.parseInt(res.headers.get("content-length") ?? "0", 10) || 0;
    if (contentLength > MAX_BUFFERED_OBJECT_BYTES) {
      await res.body?.cancel().catch(() => {});
      throw new Error(`R2 object is too large to buffer (${contentLength} bytes); use downloadToFile or getObjectStream.`);
    }
    return readBodyBounded(res, MAX_BUFFERED_OBJECT_BYTES);
  }

  async getObjectRange(relPath: string, offset: number, length: number): Promise<Buffer> {
    if (length <= 0) return Buffer.alloc(0);
    const key = this.toBucketKey(relPath);
    const end = Math.max(offset, offset + length - 1);
    const res = await this.request({
      method: "GET",
      objectKey: key,
      headers: { Range: `bytes=${offset}-${end}` },
    });
    if (res.status === 404) {
      await res.body?.cancel().catch(() => {});
      throw createNotFoundError(relPath);
    }
    if (!res.ok && res.status !== 206) {
      const detail = await res.text().catch(() => "");
      throw new Error(
        `R2 GetObject(Range) failed (${res.status}) for ${relPath}: ${detail.slice(0, 200)}`,
      );
    }
    const buf = await readBodyBounded(res, MAX_BUFFERED_OBJECT_BYTES);
    return buf.length > length && res.status === 200
      ? buf.subarray(offset, offset + length)
      : buf;
  }

  async getObjectStream(
    relPath: string,
    range?: { start: number; end: number },
  ): Promise<{ stream: ReadableStream<Uint8Array>; size: number; contentType?: string }> {
    const key = this.toBucketKey(relPath);
    const headers: Record<string, string> = {};
    if (range) {
      headers.Range = `bytes=${range.start}-${range.end}`;
    }
    const res = await this.request({ method: "GET", objectKey: key, headers });
    if (res.status === 404) {
      await res.body?.cancel().catch(() => {});
      throw createNotFoundError(relPath);
    }
    if (!res.ok && res.status !== 206) {
      const detail = await res.text().catch(() => "");
      throw new Error(
        `R2 GetObjectStream failed (${res.status}) for ${relPath}: ${detail.slice(0, 200)}`,
      );
    }
    if (!res.body) {
      throw new Error(`R2 GetObjectStream returned empty body for ${relPath}`);
    }
    const size = Number.parseInt(res.headers.get("content-length") ?? "0", 10) || 0;
    const contentType = res.headers.get("content-type") ?? undefined;
    return {
      stream: res.body as ReadableStream<Uint8Array>,
      size,
      contentType,
    };
  }

  async downloadToFile(relPath: string, destAbsPath: string): Promise<number> {
    await fs.mkdir(path.dirname(destAbsPath), { recursive: true });
    const tmpPath = `${destAbsPath}.dl-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
    const key = this.toBucketKey(relPath);
    const res = await this.request({ method: "GET", objectKey: key });
    if (res.status === 404) {
      await res.body?.cancel().catch(() => {});
      throw createNotFoundError(relPath);
    }
    if (!res.ok || !res.body) {
      const detail = await res.text().catch(() => "");
      throw new Error(
        `R2 DownloadToFile failed (${res.status}) for ${relPath}: ${detail.slice(0, 200)}`,
      );
    }
    try {
      const nodeStream = Readable.fromWeb(
        res.body as unknown as import("node:stream/web").ReadableStream,
      );
      const writeStream = fsSync.createWriteStream(tmpPath);
      await pipeline(nodeStream, writeStream);
      await fs.rename(tmpPath, destAbsPath);
      const st = await fs.stat(destAbsPath);
      return st.size;
    } catch (err) {
      await fs.rm(tmpPath, { force: true }).catch(() => {});
      throw err;
    }
  }

  async putObject(
    relPath: string,
    content: Buffer | Uint8Array | string,
    opts?: { contentType?: string },
  ): Promise<number> {
    const buf = Buffer.isBuffer(content)
      ? content
      : typeof content === "string"
        ? Buffer.from(content, "utf8")
        : Buffer.from(content);

    if (buf.byteLength > MULTIPART_THRESHOLD_BYTES) {
      return this.putMultipartBuffer(relPath, buf, opts);
    }

    const key = this.toBucketKey(relPath);
    const contentType = opts?.contentType ?? inferContentType(relPath);
    const res = await this.request({
      method: "PUT",
      objectKey: key,
      headers: {
        "content-type": contentType,
      },
      body: buf,
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      throw new Error(`R2 PutObject failed (${res.status}) for ${relPath}: ${detail.slice(0, 300)}`);
    }
    await res.body?.cancel().catch(() => {});
    return buf.byteLength;
  }

  private async putMultipartBuffer(
    relPath: string,
    buf: Buffer,
    opts?: { contentType?: string },
  ): Promise<number> {
    const key = this.toBucketKey(relPath);
    const contentType = opts?.contentType ?? inferContentType(relPath);
    const uploadId = await this.createMultipartUpload(key, contentType);
    const parts: Array<{ partNumber: number; etag: string }> = [];
    try {
      let offset = 0;
      let partNumber = 1;
      while (offset < buf.byteLength) {
        const end = Math.min(buf.byteLength, offset + MULTIPART_PART_BYTES);
        const slice = buf.subarray(offset, end);
        const etag = await this.uploadPart(key, uploadId, partNumber, slice);
        parts.push({ partNumber, etag });
        offset = end;
        partNumber += 1;
      }
      await this.completeMultipartUpload(key, uploadId, parts);
      return buf.byteLength;
    } catch (err) {
      await this.abortMultipartUpload(key, uploadId).catch(() => {});
      throw err;
    }
  }

  async putFile(
    relPath: string,
    localAbsPath: string,
    opts?: { contentType?: string },
  ): Promise<number> {
    const st = await fs.stat(localAbsPath);
    const contentType = opts?.contentType ?? inferContentType(relPath);
    if (st.size === 0) {
      return this.putObject(relPath, Buffer.alloc(0), { contentType });
    }

    // Always stream file-backed uploads through multipart, including small files.
    // The source is read in bounded chunks; never materialize an entire media file
    // in a Buffer just to PUT it to R2.
    const key = this.toBucketKey(relPath);
    const uploadId = await this.createMultipartUpload(key, contentType);
    const parts: Array<{ partNumber: number; etag: string }> = [];
    const input = fsSync.createReadStream(localAbsPath, { highWaterMark: 1024 * 1024 });
    let partNumber = 1;
    let part = Buffer.allocUnsafe(Math.min(MULTIPART_PART_BYTES, st.size));
    let partBytes = 0;
    let totalBytes = 0;
    try {
      for await (const rawChunk of input) {
        const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
        let chunkOffset = 0;
        while (chunkOffset < chunk.length) {
          const copied = Math.min(part.length - partBytes, chunk.length - chunkOffset);
          chunk.copy(part, partBytes, chunkOffset, chunkOffset + copied);
          partBytes += copied;
          chunkOffset += copied;
          totalBytes += copied;

          if (partBytes === part.length) {
            const etag = await this.uploadPart(key, uploadId, partNumber, part);
            parts.push({ partNumber, etag });
            partNumber += 1;
            partBytes = 0;
            const remaining = st.size - totalBytes;
            if (remaining > 0) part = Buffer.allocUnsafe(Math.min(MULTIPART_PART_BYTES, remaining));
          }
        }
      }
      if (partBytes > 0) {
        const etag = await this.uploadPart(key, uploadId, partNumber, part.subarray(0, partBytes));
        parts.push({ partNumber, etag });
      }
      if (totalBytes !== st.size) {
        throw new Error(`R2 source file changed during upload (${totalBytes}/${st.size} bytes).`);
      }
      await this.completeMultipartUpload(key, uploadId, parts);
      return totalBytes;
    } catch (err) {
      input.destroy();
      await this.abortMultipartUpload(key, uploadId).catch(() => {});
      throw err;
    }
  }

  private async createMultipartUpload(key: string, contentType: string): Promise<string> {
    const res = await this.request({
      method: "POST",
      objectKey: key,
      queryParams: [["uploads", ""]],
      headers: { "content-type": contentType },
    });
    const xml = await res.text();
    if (!res.ok) {
      throw new Error(`R2 CreateMultipartUpload failed (${res.status}): ${xml.slice(0, 300)}`);
    }
    const uploadId = extractXmlTag(xml, "UploadId");
    if (!uploadId) {
      throw new Error("R2 CreateMultipartUpload missing UploadId in response");
    }
    return uploadId;
  }

  private async uploadPart(
    key: string,
    uploadId: string,
    partNumber: number,
    data: Buffer,
  ): Promise<string> {
    const res = await this.request({
      method: "PUT",
      objectKey: key,
      queryParams: [
        ["partNumber", String(partNumber)],
        ["uploadId", uploadId],
      ],
      body: data,
    });
    const text = await res.text().catch(() => "");
    if (!res.ok) {
      throw new Error(
        `R2 UploadPart #${partNumber} failed (${res.status}): ${text.slice(0, 200)}`,
      );
    }
    const etag = res.headers.get("etag") ?? `"${sha256Hex(data)}"`;
    return etag;
  }

  private async completeMultipartUpload(
    key: string,
    uploadId: string,
    parts: Array<{ partNumber: number; etag: string }>,
  ): Promise<void> {
    const partsXml = parts
      .map(
        (p) =>
          `<Part><PartNumber>${p.partNumber}</PartNumber><ETag>${p.etag}</ETag></Part>`,
      )
      .join("");
    const body = `<CompleteMultipartUpload>${partsXml}</CompleteMultipartUpload>`;
    const res = await this.request({
      method: "POST",
      objectKey: key,
      queryParams: [["uploadId", uploadId]],
      headers: { "content-type": "application/xml" },
      body,
    });
    const text = await res.text().catch(() => "");
    if (!res.ok) {
      throw new Error(`R2 CompleteMultipartUpload failed (${res.status}): ${text.slice(0, 300)}`);
    }
  }

  private async abortMultipartUpload(key: string, uploadId: string): Promise<void> {
    const res = await this.request({
      method: "DELETE",
      objectKey: key,
      queryParams: [["uploadId", uploadId]],
    });
    await res.body?.cancel().catch(() => {});
  }

  async copyObject(srcRelPath: string, destRelPath: string): Promise<void> {
    const srcKey = this.toBucketKey(srcRelPath);
    const destKey = this.toBucketKey(destRelPath);
    const copySource = `/${encodeRfc3986(this.config.bucket)}/${encodeRfc3986Path(srcKey)}`;
    const res = await this.request({
      method: "PUT",
      objectKey: destKey,
      headers: {
        "x-amz-copy-source": copySource,
        "content-type": inferContentType(destRelPath),
      },
    });
    if (res.status === 404) {
      await res.body?.cancel().catch(() => {});
      throw createNotFoundError(srcRelPath);
    }
    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      throw new Error(
        `R2 CopyObject failed (${res.status}) ${srcRelPath} -> ${destRelPath}: ${detail.slice(0, 200)}`,
      );
    }
    await res.body?.cancel().catch(() => {});
  }

  async deleteObject(relPath: string): Promise<void> {
    const key = this.toBucketKey(relPath);
    const res = await this.request({ method: "DELETE", objectKey: key });
    await res.body?.cancel().catch(() => {});
    if (res.status === 404) return;
    if (!res.ok && res.status !== 204) {
      throw new Error(`R2 DeleteObject failed (${res.status}) for ${relPath}`);
    }
  }

  async listObjectsV2(prefix = "", opts?: { maxKeys?: number }): Promise<R2ListedObject[]> {
    const cleanPrefix = prefix.replace(/\\/g, "/").replace(/^\/+/, "");
    const bucketPrefix = this.normalizedPrefix
      ? cleanPrefix
        ? `${this.normalizedPrefix}/${cleanPrefix}`
        : `${this.normalizedPrefix}/`
      : cleanPrefix;

    const maxTotal = opts?.maxKeys ?? 10_000;
    const out: R2ListedObject[] = [];
    let continuationToken: string | undefined;

    while (out.length < maxTotal) {
      const batchLimit = Math.min(1000, maxTotal - out.length);
      const qp: Array<[string, string]> = [
        ["list-type", "2"],
        ["max-keys", String(batchLimit)],
      ];
      if (bucketPrefix) qp.push(["prefix", bucketPrefix]);
      if (continuationToken) qp.push(["continuation-token", continuationToken]);

      const res = await this.request({ method: "GET", queryParams: qp });
      const xml = await res.text();
      if (!res.ok) {
        throw new Error(`R2 ListObjectsV2 failed (${res.status}): ${xml.slice(0, 300)}`);
      }

      const contentsRe = /<Contents>([\s\S]*?)<\/Contents>/g;
      let match: RegExpExecArray | null;
      while ((match = contentsRe.exec(xml)) !== null) {
        const block = match[1]!;
        const rawKey = extractXmlTag(block, "Key");
        if (!rawKey) continue;
        const sizeStr = extractXmlTag(block, "Size") ?? "0";
        const lmStr = extractXmlTag(block, "LastModified");
        const etagRaw = extractXmlTag(block, "ETag");
        out.push({
          key: this.fromBucketKey(rawKey),
          size: Number.parseInt(sizeStr, 10) || 0,
          lastModified: lmStr ? new Date(lmStr) : new Date(0),
          etag: etagRaw ? etagRaw.replace(/^"|"$/g, "") : undefined,
        });
      }

      const isTruncated = extractXmlTag(xml, "IsTruncated") === "true";
      const nextToken = extractXmlTag(xml, "NextContinuationToken");
      if (!isTruncated || !nextToken) break;
      continuationToken = nextToken;
    }

    return out;
  }

  async deletePrefix(prefix: string): Promise<number> {
    const items = await this.listObjectsV2(prefix);
    if (items.length === 0) return 0;
    let deleted = 0;
    const CONCURRENCY = 10;
    for (let i = 0; i < items.length; i += CONCURRENCY) {
      const slice = items.slice(i, i + CONCURRENCY);
      await Promise.all(
        slice.map(async (item) => {
          await this.deleteObject(item.key);
          deleted += 1;
        }),
      );
    }
    return deleted;
  }

  presignGetUrl(
    relPath: string,
    opts?: { expiresInSeconds?: number; filename?: string; contentType?: string },
  ): string {
    const key = this.toBucketKey(relPath);
    const disposition = opts?.filename
      ? `attachment; filename="${opts.filename.replace(/["\r\n]/g, "_")}"`
      : undefined;
    return presignAwsV4Url({
      method: "GET",
      endpoint: this.config.endpoint,
      bucket: this.config.bucket,
      objectKey: key,
      accessKeyId: this.config.accessKeyId,
      secretAccessKey: this.config.secretAccessKey,
      region: this.config.region,
      expiresInSeconds: opts?.expiresInSeconds,
      responseContentDisposition: disposition,
      responseContentType: opts?.contentType,
    });
  }

  presignPutUrl(
    relPath: string,
    opts?: { expiresInSeconds?: number },
  ): string {
    const key = this.toBucketKey(relPath);
    return presignAwsV4Url({
      method: "PUT",
      endpoint: this.config.endpoint,
      bucket: this.config.bucket,
      objectKey: key,
      accessKeyId: this.config.accessKeyId,
      secretAccessKey: this.config.secretAccessKey,
      region: this.config.region,
      expiresInSeconds: opts?.expiresInSeconds ?? 1800,
    });
  }
}
