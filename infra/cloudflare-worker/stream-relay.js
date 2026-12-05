/**
 * ALICE Recap — Standalone Zero-Dependency Cloudflare Worker Stream Relay
 *
 * Runs 100% free on Cloudflare Workers Free Tier (100,000 requests/day, $0/month).
 * Accepts `POST /` with `{ "url": "<videoUrl>", "videoQuality": "720", "audioFormat": "mp3" }`
 * and optional `X-Relay-Secret` header (checked against `env.RELAY_SECRET`), returning:
 *   `{ "ok": true, "url": "<directStreamUrl>", "title": "<videoTitle>", "durationSeconds": 120 }`
 */

const YOUTUBE_ID_RE = /^[A-Za-z0-9_-]{11}$/;

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Accept, X-Relay-Secret",
  "Cache-Control": "no-store",
};

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...CORS_HEADERS,
    },
  });
}

function timingSafeEqualString(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const enc = new TextEncoder();
  const bufA = enc.encode(a);
  const bufB = enc.encode(b);
  if (bufA.byteLength !== bufB.byteLength) return false;
  let diff = 0;
  for (let i = 0; i < bufA.byteLength; i += 1) {
    diff |= bufA[i] ^ bufB[i];
  }
  return diff === 0;
}

function isSafePublicUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== "https:" && u.protocol !== "http:") return false;
    const h = u.hostname.toLowerCase();
    if (
      h === "localhost" ||
      h === "127.0.0.1" ||
      h === "0.0.0.0" ||
      h === "::1" ||
      h.endsWith(".local") ||
      h.endsWith(".internal") ||
      /^10\./.test(h) ||
      /^192\.168\./.test(h) ||
      /^169\.254\./.test(h) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(h)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function extractYouTubeId(rawUrl) {
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.toLowerCase().replace(/^www\./, "").replace(/^m\./, "");
    if (host === "youtu.be") {
      const id = u.pathname.split("/").filter(Boolean)[0] || "";
      return YOUTUBE_ID_RE.test(id) ? id : null;
    }
    if (host === "youtube.com" || host.endsWith(".youtube.com")) {
      const v = u.searchParams.get("v") || "";
      if (YOUTUBE_ID_RE.test(v)) return v;
      const parts = u.pathname.split("/").filter(Boolean);
      if (parts.length >= 2 && ["shorts", "embed", "live", "v"].includes(parts[0])) {
        return YOUTUBE_ID_RE.test(parts[1]) ? parts[1] : null;
      }
    }
  } catch {
    return null;
  }
  return null;
}

function pickBestYouTubeStream(player, maxHeight) {
  if (!player || player.playabilityStatus?.status !== "OK") return null;
  const muxed = (player.streamingData?.formats || []).filter(
    (f) => typeof f?.url === "string" && isSafePublicUrl(f.url),
  );
  if (muxed.length === 0) return null;

  muxed.sort((a, b) => {
    const aMp4 = String(a.mimeType || "").includes("mp4") ? 1000 : 200;
    const bMp4 = String(b.mimeType || "").includes("mp4") ? 1000 : 200;
    const aH = Number(a.height) || (a.itag === 22 ? 720 : 360);
    const bH = Number(b.height) || (b.itag === 22 ? 720 : 360);
    const aScore = aMp4 + (aH <= maxHeight ? aH : Math.max(100, 1080 - (aH - maxHeight)));
    const bScore = bMp4 + (bH <= maxHeight ? bH : Math.max(100, 1080 - (bH - maxHeight)));
    return bScore - aScore;
  });

  const best = muxed[0];
  const dur = Number(player.videoDetails?.lengthSeconds);
  return {
    url: best.url,
    title: player.videoDetails?.title || null,
    durationSeconds: Number.isFinite(dur) && dur > 0 ? dur : null,
  };
}

async function resolveYouTube(videoId, maxHeight, env) {
  const clients = [
    {
      ua: "com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip",
      id: "28",
      context: {
        client: {
          clientName: "ANDROID_VR",
          clientVersion: "1.60.19",
          deviceMake: "Oculus",
          deviceModel: "Quest 3",
          androidSdkVersion: 32,
          osName: "Android",
          osVersion: "12L",
          hl: "en",
          gl: "US",
        },
      },
    },
    {
      ua: "com.google.ios.youtube/19.45.4 (iPhone16,2; U; CPU iOS 18_1_0 like Mac OS X;)",
      id: "5",
      context: {
        client: {
          clientName: "IOS",
          clientVersion: "19.45.4",
          deviceMake: "Apple",
          deviceModel: "iPhone16,2",
          osName: "iPhone",
          osVersion: "18.1.0.22B83",
          hl: "en",
          gl: "US",
        },
      },
    },
  ];

  for (const client of clients) {
    const headers = {
      Accept: "application/json",
      "Content-Type": "application/json",
      "User-Agent": client.ua,
      "X-YouTube-Client-Name": client.id,
      "X-YouTube-Client-Version": client.context.client.clientVersion,
      Origin: "https://www.youtube.com",
    };
    if (env?.YOUTUBE_COOKIES) {
      headers.Cookie = String(env.YOUTUBE_COOKIES).trim();
    }

    const res = await fetch("https://www.youtube.com/youtubei/v1/player?prettyPrint=false", {
      method: "POST",
      headers,
      body: JSON.stringify({
        videoId,
        contentCheckOk: true,
        racyCheckOk: true,
        context: client.context,
      }),
    });
    if (!res.ok) continue;
    const data = await res.json().catch(() => null);
    const picked = pickBestYouTubeStream(data, maxHeight);
    if (picked) return picked;
  }
  return null;
}

async function resolveTikTok(rawUrl) {
  const api = new URL("https://www.tikwm.com/api/");
  api.searchParams.set("url", rawUrl);
  api.searchParams.set("hd", "1");
  const res = await fetch(api.toString(), {
    headers: {
      Accept: "application/json",
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
    },
  });
  if (!res.ok) return null;
  const json = await res.json().catch(() => null);
  const candidate = json?.data?.hdplay || json?.data?.play;
  if (!candidate || typeof candidate !== "string") return null;
  const resolvedUrl = new URL(candidate, "https://www.tikwm.com").toString();
  if (!isSafePublicUrl(resolvedUrl)) return null;
  const dur = Number(json?.data?.duration);
  return {
    url: resolvedUrl,
    title: typeof json?.data?.title === "string" ? json.data.title : null,
    durationSeconds: Number.isFinite(dur) && dur > 0 ? dur : null,
  };
}

async function resolveViaUpstreamCobalt(rawUrl, videoQuality, audioFormat, env) {
  const upstream = String(env?.UPSTREAM_COBALT_URL || "").trim();
  if (!upstream || !isSafePublicUrl(upstream)) return null;
  const headers = {
    Accept: "application/json",
    "Content-Type": "application/json",
  };
  if (env?.UPSTREAM_COBALT_API_KEY) {
    headers.Authorization = `Api-Key ${String(env.UPSTREAM_COBALT_API_KEY).trim()}`;
  }
  const res = await fetch(upstream, {
    method: "POST",
    headers,
    body: JSON.stringify({
      url: rawUrl,
      videoQuality: String(videoQuality || "720"),
      audioFormat: String(audioFormat || "mp3"),
    }),
  });
  if (!res.ok) return null;
  const json = await res.json().catch(() => null);
  const streamUrl = json?.url || json?.picker?.[0]?.url;
  if (!streamUrl || !isSafePublicUrl(streamUrl)) return null;
  return {
    url: streamUrl,
    title: typeof json?.filename === "string" ? json.filename.replace(/\.[a-z0-9]+$/i, "") : null,
    durationSeconds: null,
  };
}

export default {
  async fetch(request, env = {}) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const reqUrl = new URL(request.url);
    if (request.method === "GET" && (reqUrl.pathname === "/" || reqUrl.pathname === "/health")) {
      return jsonResponse({
        ok: true,
        service: "alice-recap-stream-relay",
        authRequired: Boolean(env.RELAY_SECRET),
      });
    }

    if (request.method !== "POST") {
      return jsonResponse({ ok: false, error: "Method not allowed. Use POST / with JSON { url }." }, 405);
    }

    const expectedSecret = String(env.RELAY_SECRET || "").trim();
    if (expectedSecret) {
      const provided = request.headers.get("X-Relay-Secret") || "";
      if (!timingSafeEqualString(provided, expectedSecret)) {
        return jsonResponse({ ok: false, error: "Unauthorized relay secret." }, 401);
      }
    }

    const body = await request.json().catch(() => null);
    const targetUrl = typeof body?.url === "string" ? body.url.trim() : "";
    if (!targetUrl || !isSafePublicUrl(targetUrl)) {
      return jsonResponse({ ok: false, error: "Provide a valid public https:// video URL." }, 400);
    }

    const maxHeight = Math.max(240, Math.min(1080, Number.parseInt(String(body?.videoQuality || "720"), 10) || 720));

    try {
      const viaUpstream = await resolveViaUpstreamCobalt(
        targetUrl,
        body?.videoQuality,
        body?.audioFormat,
        env,
      );
      if (viaUpstream) {
        return jsonResponse({ ok: true, ...viaUpstream });
      }

      const ytId = extractYouTubeId(targetUrl);
      if (ytId) {
        const yt = await resolveYouTube(ytId, maxHeight, env);
        if (yt) {
          return jsonResponse({ ok: true, ...yt });
        }
      }

      if (/tiktok\.com/i.test(targetUrl)) {
        const tt = await resolveTikTok(targetUrl);
        if (tt) {
          return jsonResponse({ ok: true, ...tt });
        }
      }

      return jsonResponse(
        {
          ok: false,
          error: "Could not resolve a direct unencrypted stream from this edge node.",
        },
        422,
      );
    } catch (err) {
      return jsonResponse(
        {
          ok: false,
          error: err instanceof Error ? err.message : "Relay resolution failed.",
        },
        502,
      );
    }
  },
};
