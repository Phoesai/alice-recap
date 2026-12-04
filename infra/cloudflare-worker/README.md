# ALICE Recap — Cloudflare Worker Stream Relay ($0/month Free Tier)

Cloud data-center IPs (Render, Railway, AWS, Fly.io) frequently trigger YouTube and TikTok bot challenges or `yt-dlp` subprocess timeouts. `stream-relay.js` is a standalone, **zero-dependency** Cloudflare Worker that resolves direct media stream URLs at the Cloudflare edge (`100,000 requests/day` on the Free Tier).

---

## Request / Response Contract

### `POST /`

Headers:
- `Content-Type: application/json`
- `Accept: application/json`
- `X-Relay-Secret: <optional-shared-secret>`

Body:
```json
{
  "url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
  "videoQuality": "720",
  "audioFormat": "mp3"
}
```

Response (`200 OK`):
```json
{
  "ok": true,
  "url": "https://rr3---sn-....googlevideo.com/videoplayback?...",
  "title": "Example Video",
  "durationSeconds": 212
}
```

---

## Deploy in 2 Minutes (Cloudflare Dashboard — No CLI Required)

1. Sign in to [Cloudflare Dashboard](https://dash.cloudflare.com/) and open **Workers & Pages**.
2. Click **Create** -> **Create Worker**, name it `alice-stream-relay`, and click **Deploy**.
3. Click **Edit Code**, replace the default `worker.js` contents with [`stream-relay.js`](./stream-relay.js), and click **Deploy**.
4. *(Recommended)* Open the Worker's **Settings -> Variables and Secrets** and add:
   - `RELAY_SECRET` *(Secret)* — a random token (for example `openssl rand -hex 24`).
   - `YOUTUBE_COOKIES` *(Secret, optional)* — raw `Cookie` header string if age-restricted or region-gated videos need authenticated playback.
   - `UPSTREAM_COBALT_URL` *(Text, optional)* — self-hosted Cobalt API endpoint if you want the Worker to try Cobalt first before direct edge extraction.
5. Copy your Worker URL (`https://alice-stream-relay.<your-subdomain>.workers.dev`).

---

## Connect to ALICE Recap

You can configure ALICE Recap either in the web UI or via environment variables on Render:

### Option A — Web UI (`/settings`)
1. Open **Settings -> Stream Relay & Extraction**.
2. Paste your Worker URL into **Custom Stream Resolver / Cloudflare Worker URL**.
3. Paste `RELAY_SECRET` into **Relay Secret** and click **Save Relay Settings**.

### Option B — Render Environment Variables
Set on your `alice-recap-web` service:
```bash
STREAM_RESOLVER_URL=https://alice-stream-relay.<your-subdomain>.workers.dev
STREAM_RELAY_SECRET=<your-relay-secret>
```
