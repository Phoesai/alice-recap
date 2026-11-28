/**
 * ALICE Recap — upload protocol constants & magic-byte media checks (plan §8, §15.4).
 * Shared between client and server so chunk sizes and accepted media stay in sync.
 */
export const CHUNK_SIZE = 10 * 1024 * 1024; // 10 MiB server hard ceiling per chunk
export const CLIENT_CHUNK_SIZE = 2 * 1024 * 1024; // 2 MiB default chunk constant
export const FAST_UPLOAD_CHUNK_SIZE = 8 * 1024 * 1024; // 8 MiB fast browser chunk for Step 1 uploads
export const FAST_UPLOAD_CONCURRENCY = 3; // 3 concurrent chunk streams for Step 1 uploads

export type SourceKind = "VIDEO" | "AUDIO" | "LINK";

export type MediaFormat = "mp4" | "mov" | "webm" | "mkv" | "avi" | "flv" | "wav" | "ogg" | "mp3" | "aac";

function matchesAscii(bytes: Uint8Array, offset: number, text: string): boolean {
  if (bytes.length < offset + text.length) return false;
  for (let i = 0; i < text.length; i += 1) {
    if (bytes[offset + i] !== text.charCodeAt(i)) return false;
  }
  return true;
}

/**
 * Inspects leading magic bytes (never trusts the filename extension).
 * Returns the detected container format or null if unrecognised / unsafe.
 */
export function detectMediaFormat(bytes: Uint8Array, kind: "VIDEO" | "AUDIO"): MediaFormat | null {
  if (bytes.length < 4) return null;

  // ISO BMFF (MP4 / MOV / M4A): "ftyp" box at offset 4 (or after a small leading wide/free atom within first 64 bytes)
  const scanMax = Math.min(bytes.length - 8, 60);
  for (let off = 4; off <= scanMax; off += 4) {
    if (matchesAscii(bytes, off, "ftyp")) {
      const brand =
        bytes.length >= off + 8
          ? String.fromCharCode(bytes[off + 4]!, bytes[off + 5]!, bytes[off + 6]!, bytes[off + 7]!)
          : "";
      if (brand === "qt  ") return "mov";
      return "mp4";
    }
    if (off === 4 && !matchesAscii(bytes, 4, "wide") && !matchesAscii(bytes, 4, "free") && !matchesAscii(bytes, 4, "skip")) {
      break;
    }
  }

  // EBML (Matroska / WebM): 1A 45 DF A3
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
    return "webm";
  }

  if (kind === "VIDEO") {
    // AVI: "RIFF" .... "AVI "
    if (bytes.length >= 12 && matchesAscii(bytes, 0, "RIFF") && matchesAscii(bytes, 8, "AVI ")) {
      return "avi";
    }
    // FLV: "FLV\x01"
    if (matchesAscii(bytes, 0, "FLV") && bytes[3] === 0x01) {
      return "flv";
    }
  }

  if (kind === "AUDIO") {
    // WAV: "RIFF" .... "WAVE"
    if (bytes.length >= 12 && matchesAscii(bytes, 0, "RIFF") && matchesAscii(bytes, 8, "WAVE")) {
      return "wav";
    }
    // OGG: "OggS"
    if (matchesAscii(bytes, 0, "OggS")) {
      return "ogg";
    }
    // MP3 with ID3 tag: "ID3"
    if (matchesAscii(bytes, 0, "ID3")) {
      return "mp3";
    }
    // Raw MP3 / AAC ADTS sync word: 0xFF 0xE0..0xFF
    if (bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0) {
      return (bytes[1]! & 0x06) === 0x00 ? "aac" : "mp3";
    }
  }

  return null;
}

const ALLOWED_LINK_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "youtu.be",
  "tiktok.com",
  "www.tiktok.com",
  "m.tiktok.com",
  "vm.tiktok.com",
  "vt.tiktok.com",
  "facebook.com",
  "www.facebook.com",
  "m.facebook.com",
  "web.facebook.com",
  "fb.watch",
  "bilibili.com",
  "www.bilibili.com",
  "m.bilibili.com",
  "b23.tv",
  "bili2233.cn",
  "xiaohongshu.com",
  "www.xiaohongshu.com",
  "xhslink.com",
  "xhs.cn",
  "www.xhs.cn",
  "instagram.com",
  "www.instagram.com",
]);

const ALLOWED_RESOLVED_VIDEO_ROOTS = [
  "tiktok.com",
  "xiaohongshu.com",
  "bilibili.com",
  "youtube.com",
  "youtu.be",
  "facebook.com",
  "instagram.com",
] as const;

function stripIpBrackets(hostname: string): string {
  return hostname.startsWith("[") && hostname.endsWith("]")
    ? hostname.slice(1, -1).toLowerCase()
    : hostname.toLowerCase();
}

function isPrivateIpv4Octets(a: number, b: number): boolean {
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8 (RFC1918)
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true; // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local / cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC1918)
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC1918)
  if (a >= 224) return true; // multicast & reserved
  return false;
}

/**
 * Checks whether a hostname or IP literal resolves to localhost, loopback, link-local,
 * or private/reserved IPv4/IPv6 ranges (SSRF protection).
 */
export function isPrivateOrReservedHost(rawHost: string): boolean {
  const host = stripIpBrackets(rawHost.trim().replace(/\.$/, ""));
  if (!host) return true;
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    return true;
  }

  // Standard dotted-quad IPv4 (including octal/hex octet variants handled by URL parser)
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4Match) {
    const a = Number(ipv4Match[1]);
    const b = Number(ipv4Match[2]);
    const c = Number(ipv4Match[3]);
    const d = Number(ipv4Match[4]);
    if ([a, b, c, d].some((n) => n < 0 || n > 255)) return true;
    return isPrivateIpv4Octets(a, b);
  }

  // Integer / hex single-token IPv4 forms (e.g. 2130706433 or 0x7f000001)
  if (/^(?:0x[0-9a-f]+|\d+)$/i.test(host)) {
    const num = Number(host);
    if (Number.isFinite(num) && num >= 0 && num <= 0xffffffff) {
      const a = (num >>> 24) & 0xff;
      const b = (num >>> 16) & 0xff;
      return isPrivateIpv4Octets(a, b);
    }
    return true;
  }

  // IPv6 literals
  if (host.includes(":")) {
    const bare = host.split("%")[0] ?? host;
    if (bare === "::" || bare === "::1" || /^0*:0*:0*:0*:0*:0*:0*:[01]$/.test(bare)) {
      return true;
    }
    if (/^fe[89ab][0-9a-f]:/i.test(bare)) return true; // fe80::/10 link-local
    if (/^f[cd][0-9a-f]{2}:/i.test(bare)) return true; // fc00::/7 ULA
    const mappedV4 = /^::ffff:(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/i.exec(bare);
    if (mappedV4) {
      return isPrivateIpv4Octets(Number(mappedV4[1]), Number(mappedV4[2]));
    }
    const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(bare);
    if (mappedHex) {
      const hi = Number.parseInt(mappedHex[1]!, 16);
      return isPrivateIpv4Octets((hi >> 8) & 0xff, hi & 0xff);
    }
  }

  return false;
}

/**
 * Verifies URL uses http(s), has no embedded userinfo, and does not target localhost/private/link-local IPs.
 */
export function isSafeExternalHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    if (parsed.username || parsed.password) return false;
    return !isPrivateOrReservedHost(parsed.hostname);
  } catch {
    return false;
  }
}

export function isAllowedResolvedMediaHost(rawHost: string): boolean {
  const host = stripIpBrackets(rawHost.trim().replace(/\.$/, ""));
  if (!host || isPrivateOrReservedHost(host)) return false;
  return ALLOWED_RESOLVED_VIDEO_ROOTS.some(
    (root) => host === root || host.endsWith(`.${root}`),
  );
}

export function isShortMediaUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    if (
      host === "vt.tiktok.com" ||
      host === "vm.tiktok.com" ||
      host === "xhslink.com" ||
      host === "b23.tv" ||
      host === "fb.watch" ||
      host === "youtu.be"
    ) {
      return true;
    }
    if (
      (host === "www.tiktok.com" || host === "tiktok.com" || host === "m.tiktok.com") &&
      /^\/t\//i.test(parsed.pathname)
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Normalizes canonical media URLs while stripping tracking params and preserving
 * essential tokens (`xsec_token`, `xsec_source` on Xiaohongshu; `p` on Bilibili).
 */
export function canonicalizeMediaUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();

    // TikTok: canonicalize /@user/video/<id> or /@user/photo/<id>, stripping tracking query params
    if (host === "tiktok.com" || host.endsWith(".tiktok.com")) {
      if (host === "vt.tiktok.com" || host === "vm.tiktok.com" || /^\/t\//i.test(parsed.pathname)) {
        return parsed.toString();
      }
      const match = /^\/(@[^/]+\/(?:video|photo)\/\d+)/.exec(parsed.pathname);
      if (match) {
        return `https://www.tiktok.com/${match[1]}`;
      }
      return `https://www.tiktok.com${parsed.pathname}`;
    }

    // RedNote / Xiaohongshu: normalize /discovery/item/<id> -> /explore/<id> while keeping xsec_token & xsec_source
    if (host === "xiaohongshu.com" || host.endsWith(".xiaohongshu.com")) {
      const normalizedPath = parsed.pathname.replace(
        /^\/discovery\/item\/([A-Za-z0-9_-]+)/i,
        "/explore/$1",
      );
      const out = new URL(`https://www.xiaohongshu.com${normalizedPath}`);
      const xsecToken = parsed.searchParams.get("xsec_token");
      const xsecSource = parsed.searchParams.get("xsec_source");
      if (xsecToken) out.searchParams.set("xsec_token", xsecToken);
      if (xsecSource) out.searchParams.set("xsec_source", xsecSource);
      return out.toString();
    }

    // Bilibili: normalize to https://www.bilibili.com/video/BV... while preserving ?p=<page>
    if (host === "bilibili.com" || host.endsWith(".bilibili.com")) {
      const bvMatch = /^\/(?:s\/)?(video\/(?:BV[0-9A-Za-z]+|av\d+))/i.exec(parsed.pathname);
      if (bvMatch) {
        const out = new URL(`https://www.bilibili.com/${bvMatch[1]}`);
        const page = parsed.searchParams.get("p");
        if (page && /^\d+$/.test(page)) {
          out.searchParams.set("p", page);
        }
        return out.toString();
      }
    }

    return parsed.toString();
  } catch {
    return rawUrl;
  }
}

/**
 * SSRF guard for LINK mode (plan §15.4): only allowlisted video domains over https/http.
 */
export function isAllowedSourceUrl(raw: string): boolean {
  try {
    if (!isSafeExternalHttpUrl(raw)) return false;
    const parsed = new URL(raw);
    const host = parsed.hostname.toLowerCase();
    return ALLOWED_LINK_HOSTS.has(host) || isAllowedResolvedMediaHost(host);
  } catch {
    return false;
  }
}

export const SPECIFIC_COOKIE_PLATFORMS = ["youtube", "tiktok", "bilibili", "rednote"] as const;
export const MEDIA_COOKIE_PLATFORMS = [...SPECIFIC_COOKIE_PLATFORMS, "general"] as const;

export type SpecificCookiePlatform = (typeof SPECIFIC_COOKIE_PLATFORMS)[number];
export type MediaCookiePlatform = (typeof MEDIA_COOKIE_PLATFORMS)[number];

export function detectCookiePlatformForUrl(rawUrl: string): MediaCookiePlatform {
  const lower = rawUrl.trim().toLowerCase();
  if (/(?:youtube\.com|youtu\.be)/i.test(lower)) return "youtube";
  if (/tiktok\.com/i.test(lower)) return "tiktok";
  if (/(?:bilibili\.com|b23\.tv|bili2233\.cn|bilivideo\.com)/i.test(lower)) return "bilibili";
  if (/(?:xiaohongshu\.com|xhslink\.com|xhs\.cn|xhscdn\.com)/i.test(lower)) return "rednote";
  return "general";
}

function detectPlatformForNetscapeDomain(domain: string): MediaCookiePlatform {
  const d = domain.trim().toLowerCase();
  if (d.includes("youtube.com") || d.includes("youtu.be") || d.includes(".google.com")) {
    return "youtube";
  }
  if (d.includes("tiktok.com") || d.includes("tiktokv.com")) return "tiktok";
  if (d.includes("bilibili.com") || d.includes("bilivideo.com")) return "bilibili";
  if (d.includes("xiaohongshu.com") || d.includes("xhscdn.com")) return "rednote";
  return "general";
}

function parseNetscapeCookieRows(rawCookies: string): string[] | null {
  const lines = rawCookies
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const hasNetscapeHeader = lines.some((l) => /^#\s*(?:Netscape\s+)?HTTP Cookie File/i.test(l));
  const dataRows = lines.filter((l) => !l.startsWith("#") && l.split("\t").length >= 7);
  if (!hasNetscapeHeader && dataRows.length === 0) return null;
  return dataRows;
}

function extractCookieKeyNames(rawCookies: string): Set<string> {
  const names = new Set<string>();
  const rows = parseNetscapeCookieRows(rawCookies);
  if (rows) {
    for (const row of rows) {
      const cols = row.split("\t");
      const name = cols[5]?.trim();
      if (name) names.add(name);
    }
    return names;
  }
  const singleLine = rawCookies
    .replace(/\r\n/g, "\n")
    .replace(/^cookie:\s*/i, "")
    .replace(/[\r\n]+/g, "; ");
  for (const part of singleLine.split(";")) {
    const item = part.trim();
    const eq = item.indexOf("=");
    if (eq <= 0) continue;
    const name = item.slice(0, eq).trim();
    if (name) names.add(name);
  }
  return names;
}

export function detectCookiePlatformFromText(
  rawCookies: string,
  hintUrl?: string,
): MediaCookiePlatform {
  const rows = parseNetscapeCookieRows(rawCookies);
  if (rows && rows.length > 0) {
    const counts = new Map<SpecificCookiePlatform, number>();
    for (const row of rows) {
      const domain = row.split("\t")[0] ?? "";
      const p = detectPlatformForNetscapeDomain(domain);
      if (p !== "general") {
        counts.set(p, (counts.get(p) ?? 0) + 1);
      }
    }
    if (counts.size > 0) {
      const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1]);
      return sorted[0]![0];
    }
  }

  const keys = extractCookieKeyNames(rawCookies);
  if (
    keys.has("SAPISID") ||
    keys.has("__Secure-3PAPISID") ||
    keys.has("__Secure-1PAPISID") ||
    keys.has("LOGIN_INFO") ||
    keys.has("VISITOR_INFO1_LIVE") ||
    keys.has("SID")
  ) {
    return "youtube";
  }
  if (
    keys.has("tt_webid") ||
    keys.has("tt_webid_v2") ||
    keys.has("ttwid") ||
    keys.has("tt_csrf_token") ||
    keys.has("sessionid_ss") ||
    keys.has("sid_tt") ||
    keys.has("uid_tt") ||
    keys.has("sessionid")
  ) {
    return "tiktok";
  }
  if (
    keys.has("SESSDATA") ||
    keys.has("bili_jct") ||
    keys.has("DedeUserID") ||
    keys.has("buvid3") ||
    keys.has("b_nut")
  ) {
    return "bilibili";
  }
  if (
    keys.has("web_session") ||
    keys.has("xsecappid") ||
    keys.has("a1") ||
    keys.has("webId") ||
    keys.has("webBuild")
  ) {
    return "rednote";
  }

  return hintUrl ? detectCookiePlatformForUrl(hintUrl) : "general";
}

export function normalizeCookiePayloadForPlatform(
  rawCookies: string,
  platformOrUrl: string,
): string {
  const trimmed = rawCookies.replace(/\r\n/g, "\n").trim();
  if (!trimmed) return "";

  const rows = parseNetscapeCookieRows(trimmed);
  if (rows !== null) {
    return rows.length > 0
      ? ["# Netscape HTTP Cookie File", "# Generated by Alice Recap", ...rows, ""].join("\n")
      : "";
  }

  let domain = ".bilibili.com";
  const platform: MediaCookiePlatform = (MEDIA_COOKIE_PLATFORMS as readonly string[]).includes(
    platformOrUrl,
  )
    ? (platformOrUrl as MediaCookiePlatform)
    : detectCookiePlatformForUrl(platformOrUrl);

  if (platform === "youtube") domain = ".youtube.com";
  else if (platform === "tiktok") domain = ".tiktok.com";
  else if (platform === "bilibili") domain = ".bilibili.com";
  else if (platform === "rednote") domain = ".xiaohongshu.com";
  else {
    try {
      const host = new URL(platformOrUrl).hostname.toLowerCase().replace(/^www\./, "");
      if (host) domain = `.${host}`;
    } catch {
      domain = ".youtube.com";
    }
  }

  const singleLine = trimmed
    .replace(/^cookie:\s*/i, "")
    .replace(/[\r\n]+/g, "; ");
  const outLines = ["# Netscape HTTP Cookie File", "# Generated by Alice Recap"];
  const expiry = String(Math.floor(Date.now() / 1000) + 30 * 24 * 3600);

  for (const part of singleLine.split(";")) {
    const item = part.trim();
    const eq = item.indexOf("=");
    if (eq <= 0) continue;
    const name = item.slice(0, eq).replace(/[\t\r\n]/g, "").trim();
    const value = item.slice(eq + 1).replace(/[\t\r\n]/g, "").trim();
    if (!name || !value) continue;
    outLines.push(`${domain}\tTRUE\t/\tTRUE\t${expiry}\t${name}\t${value}`);
  }

  return outLines.length > 2 ? `${outLines.join("\n")}\n` : "";
}

export function splitCookiesByPlatform(
  rawCookies: string,
  hintUrl?: string,
): Partial<Record<MediaCookiePlatform, string>> {
  const rows = parseNetscapeCookieRows(rawCookies);
  if (rows && rows.length > 0) {
    const buckets = new Map<MediaCookiePlatform, string[]>();
    for (const row of rows) {
      const domain = row.split("\t")[0] ?? "";
      const platform = detectPlatformForNetscapeDomain(domain);
      const list = buckets.get(platform) ?? [];
      list.push(row);
      buckets.set(platform, list);
    }

    const specificKeys = SPECIFIC_COOKIE_PLATFORMS.filter((p) => buckets.has(p));
    if (specificKeys.length > 1) {
      const out: Partial<Record<MediaCookiePlatform, string>> = {};
      for (const [p, list] of buckets) {
        out[p] = ["# Netscape HTTP Cookie File", "# Generated by Alice Recap", ...list, ""].join(
          "\n",
        );
      }
      return out;
    }

    const detected = detectCookiePlatformFromText(rawCookies, hintUrl);
    return {
      [detected]: ["# Netscape HTTP Cookie File", "# Generated by Alice Recap", ...rows, ""].join(
        "\n",
      ),
    };
  }

  const detected = detectCookiePlatformFromText(rawCookies, hintUrl);
  const normalized = normalizeCookiePayloadForPlatform(rawCookies, detected);
  return normalized ? { [detected]: normalized } : {};
}

export type LinkDownloadLogLevel = "info" | "warn" | "error" | "ok";

export type LinkDownloadLogEntry = {
  ts: string;
  level: LinkDownloadLogLevel;
  step: string;
  detail: string;
};

const SENSITIVE_COOKIE_NAME_RE =
  /\b(SESSDATA|SAPISID|SID|HSID|SSID|APISID|PSID|LOGIN_INFO|VISITOR_INFO1_LIVE|sessionid|sessionid_ss|sid_tt|uid_tt|ttwid|tt_webid|tt_webid_v2|tt_csrf_token|a1|web_session|bili_jct|DedeUserID|buvid3|b_nut|xsecappid|__Secure-[A-Za-z0-9_-]+|__Host-[A-Za-z0-9_-]+)=([^\s;&"',\r\n]+)/gi;

export function sanitizeDiagnosticText(raw: string, maxLength = 600): string {
  if (!raw) return "";
  let out = raw;
  // Redact proxy credentials: http(s)://user:pass@host or socks5h://user:pass@host
  out = out.replace(
    /\b((?:https?|socks\d*h?):\/\/)([^:@/\s]+):([^@/\s]+)@/gi,
    "$1[REDACTED]@ ",
  );
  // Fix accidental trailing space introduced before host if present
  out = out.replace(/\[REDACTED\]@ /g, "[REDACTED]@");
  // Redact explicit Cookie header values
  out = out.replace(/(Cookie\s*:\s*)[^\r\n]+/gi, "$1[REDACTED]");
  // Redact Bearer / Authorization credentials
  out = out.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, "$1[REDACTED]");
  // Redact individual sensitive session cookie pairs
  out = out.replace(SENSITIVE_COOKIE_NAME_RE, "$1=[REDACTED]");
  // Redact temporary Netscape cookie file paths
  out = out.replace(/(--cookies(?:=|\s+))(?:"[^"]+"|'[^']+'|\S+)/gi, "$1[cookies-file]");
  out = out.replace(/(?:\/tmp|[A-Za-z]:\\[^\s]*)[\\/][^\s]*cookies[^\s]*\.txt/gi, "[cookies-file]");
  // Redact Netscape tab-delimited cookie value lines (7 fields ending with name\tvalue)
  out = out.replace(
    /(^|\n)([^\t\n]+\t(?:TRUE|FALSE)\t[^\t\n]+\t(?:TRUE|FALSE)\t\d+\t[^\t\n]+\t)([^\n]+)/g,
    "$1$2[REDACTED]",
  );
  // Redact --proxy URL credentials if passed bare in CLI output
  out = out.replace(/(--proxy(?:=|\s+))((?:https?|socks\d*h?):\/\/[^\s]+)/gi, (_m, pfx, urlStr) => {
    try {
      const parsed = new URL(urlStr);
      if (parsed.username || parsed.password) {
        parsed.username = "REDACTED";
        parsed.password = "REDACTED";
      }
      return `${pfx}${parsed.toString()}`;
    } catch {
      return `${pfx}[proxy-redacted]`;
    }
  });
  out = out.replace(/\r?\n+/g, " ").replace(/\s{2,}/g, " ").trim();
  if (out.length > maxLength) {
    out = `${out.slice(0, maxLength - 3)}...`;
  }
  return out;
}

