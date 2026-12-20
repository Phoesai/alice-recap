# ALICE Recap — Sub Studio Reference & Phone-Only APK Master To-Do Plan

- **Created:** 2026-12-20
- **Purpose:** Single source-of-truth blueprint combining:
  1. Verified technical & UI/UX strengths analyzed from **Sub Studio (`com.substudio.app` v0.3.6)** (`com.substudio.app_reader.zip` + UI screenshots)
  2. All remaining sequential **ALICE Recap Phone-Only Android APK** tasks (**Capacitor + Native `FFmpegKit` + Foreground Service**)
- **Repository:** `Phoesai/alice-recap`
- **Phase 0 Status:** ✅ **Completed & Clean**
  - Task 0A merged via PR #143 (`d2982a6`)
  - Task 0B passed CI via PR #144 (`chore/task0b-prisma-baseline-migration`) — `20261120000000_init` baseline migration + `prisma migrate deploy` in CI

---

## 1. Sub Studio (`com.substudio.app` v0.3.6) Verified Architecture

### 1.1 Tech Stack & Libraries
| Layer | Sub Studio Implementation | ALICE Recap Adaptation |
|---|---|---|
| **UI Shell** | Flutter (`io.flutter.embedding.android.FlutterActivity`) | Existing `apps/web` Next.js UI inside **Capacitor** Android shell (`my`/`en`, 4 themes, 4-tab `LookEditor`) |
| **Video Engine** | **`com.antonkarpenko.ffmpegkit`** (actively maintained fork of archived `arthenica/ffmpeg-kit`) | Use **`com.antonkarpenko.ffmpegkit`** in our Capacitor native plugin |
| **Link Downloader** | **`com.yausername.youtubedl_android`** (`yt-dlp` bundled directly on device + in-app updater) | Keep Cloudflare Worker `stream-relay.js` as thin cloud option + optionally bundle `youtubedl_android` (Task 6) |
| **Android Config** | `minSdkVersion="24"`, `targetSdkVersion="36"`, `android:extractNativeLibs="true"`, `allowBackup="false"`, `usesCleartextTraffic="false"` | Match these exact manifest settings (especially `extractNativeLibs="true"` for FFmpeg/`yt-dlp` native binaries) |
| **File Sharing** | `androidx.core.content.FileProvider` (`@xml/share_paths` → `<cache-path name="shared_exports" path="share/"/>`) | Match exact `FileProvider` setup for safe MP4 export/share |
| **Backup Rules** | `@xml/backup_rules` excludes root/file/db/sharedpref from cloud backup | Keep local cache & API keys out of cloud backup |
| **Ads / Telemetry** | Firebase Analytics/Crashlytics + `AD_ID` permissions | **Skip ad SDKs** — `alice-recap` uses `PASS_30D` / `LIFETIME` license + `2-Device Lock` |

### 1.2 Native Bridge Channels (Reference Map → Capacitor Plugin Methods)
| Sub Studio Channel | Class | Role |
|---|---|---|
| `studio/documents` | `MainActivity.java` | Local file picker (`content://`), copy to app cache, MediaStore save (`Movies/...`), `FileProvider` share |
| `studio/player` | `PreviewPlayer.java` | Native local video preview playback |
| `studio/audio_preview` | `MainActivity.java` | Voice sample preview / local audio playback |
| `studio/navigation` | `MainActivity.java` | Incoming `ACTION_SEND` (`text/plain`) link share intent (`initialShare`, `initialJob`) |
| `studio/ytdlp` | `YtDlpBridge.java` | Metadata fetch, video download with progress, in-app `yt-dlp` update |
| `studio/settings` | `StudioSettingsKt.java` | App version, cache cleanup, font library import, support/legal links |
| `studio/subtitle_job` | `SubtitleService.java` / `StudioEngine.java` | Background subtitle job + Foreground Service |
| `studio/voiceover_job` | `VoiceoverForegroundService.java` | Background voiceover job + Foreground Service |
| `studio/recap_job` | `RecapService.java` | Background recap job + Foreground Service |
| `studio/download_job` | `DownloadForegroundService.java` | Background download job + Foreground Service |

### 1.3 Proven Native Code Patterns to Reuse
1. **Hardware Encoder + Safe Software Fallback (`RenderService.java`)**
   - Try **`h264_mediacodec`** first (user-toggleable: *Try hardware encoder first*).
   - Watchdog detects hardware encoder stall/failure and automatically cancels + retries in **Safe Software Mode**:
     `-c:v libx264 -preset veryfast -crf 22 -threads 2`
   - Strips incompatible hardware flags (`-b:v`, `-g`, `-bf`) when falling back to software mode.
   - Detects hardsub blur filter pattern (`gblur=sigma=...` + `crop=w=...`) for diagnostic logging & safe fallback.
2. **Foreground Service + `WakeLock` + `WifiLock` (Android 14–16 safe)**
   - Manifest permissions:
     - `FOREGROUND_SERVICE`
     - `FOREGROUND_SERVICE_MEDIA_PROCESSING`
     - `FOREGROUND_SERVICE_DATA_SYNC`
     - `POST_NOTIFICATIONS`
     - `WAKE_LOCK`
     - `INTERNET`, `ACCESS_NETWORK_STATE`
   - Service types: `foregroundServiceType="mediaProcessing|dataSync"` for render/subtitle/voiceover/recap; `dataSync` for download.
   - Use **`prepareWakeLock`** (`PARTIAL_WAKE_LOCK`, `setReferenceCounted(false)`, 15 min) during preparation before FFmpeg starts, then main render **`WakeLock`** (6 hr timeout) while encoding.
   - In **`RecapService`**, hold a **`WifiLock`** alongside `WakeLock` so long AI API requests survive screen-off.
   - Notification shows `%` progress + `Cancel` action (`stop_prepare` / `cancel` → `FFmpegKit.cancel(sessionId)`).
3. **On-Device `yt-dlp` Options (`YtDlpBridge.java`)**
   - Core flags: `--no-playlist`, `--no-check-certificates`, `-S vcodec:h264,acodec:aac`, `--merge-output-format mp4`, `--remux-video mp4`, `--continue`, `--retries 4`, `--fragment-retries 4`, `--retry-sleep 1`, `--socket-timeout 30`, `--newline`.
   - **Rednote / XHS**: add appropriate `--referer` header, custom User-Agent, and `--add-header Accept-Language:en-US,en;q=0.9,zh-CN;q=0.8`.
   - Register `ACTION_SEND` (`text/plain`) `intent-filter` on `MainActivity` so sharing from YouTube/TikTok/Rednote opens directly into the app.
4. **R8 / Resource Keep Rule (`res/raw/alice_keep.xml`)**
   - Keep `@mipmap/ic_launcher` and notification icons explicitly so release shrinking never removes notification icons.

---

## 2. Sub Studio UI/UX Strengths to Adopt in ALICE Recap

### Home & Navigation
- **3-Tab Bottom Navigation:** `Home` · `Projects` · `Settings` (clean, mobile-first).
- **Home Layout:** Hero flagship card (`Recap`), 2×2 tool cards (`Subtitle`, `Voiceover`, `Manual / Quick Editor`, `Merge & Split` / `Downloader`), `Recent Projects`, and top-right **`API Key Needed`** status pill.
- **Import Bottom Sheet (`Open video with...`):** Picking a video once routes straight into `Subtitle`, `Voiceover`, `Recap`, `Manual`, or `Save to Projects only`.

### Editor & Workflow UX
- **Bottom Editor Tabs:** `Ratio` · `Transform` (Mirror, speed, zoom, pitch, color, **`Save series preset`**) · `Blur & Logo` (Add Blur, PNG logo, Text watermark) · `Subtitles` (live position/style preview, **Second subtitle** bilingual option) · `Thumbnail` (Poster Studio: pick from subtitles, EP badge, 4 styles) · `Export`.
- **Voiceover 4-Step Stepper:** `1 Script` → `2 Voice` → `3 Audio` → `4 Render`
  - Step 1: `Auto Generate Burmese Script`, `Import from Subtitle Project / SRT`, `Add glossary term`, `View log`.
  - Step 2: **`Edge TTS (Strict)` vs `Edge → Gemini (Auto-Fallback)`**, voice model picker + `Preview voice sample`.
  - Step 3: `Generate Synced Voiceover` + `View log`.
  - Step 4: `Auto audio ducking`, `Mute original video audio`, `Hardsub blur`, `Burn Myanmar subtitles`, `1080p (off for 720p)`, **`Try hardware encoder first`**, Save folder selector, `Queue MP4 Render`.
- **Merge & Split Utility:**
  - `Combine Episodes`: **`Fast lossless merge`** (stream-copy concat when codecs/resolution match; auto-normalize otherwise) + `Add episode markers` (`— EP 02 —`).
  - `Part Splitter`: `60s Shorts`, `90s TikTok`, `120s Reels`, `180s FB` presets + **`Smart dialogue cuts`** (snap split points to subtitle pauses so sentences aren't cut mid-word).
- **Export Options:** `1080p / 720p` toggle, `Try hardware encoder first` toggle, `Blurred backdrop`, `Include thumbnail PNG`, `Include SRT`, `Movies/<AppName>` default export path.

### Settings Hub (Compact 3-Group Structure)
- **AI Configuration:**
  - `AI Providers`: `Groq transcription + Gemini translation` toggle, Gemini model selector, optional backup failover (OpenRouter / DeepSeek / OpenAI / Claude).
  - `API Key Management`: **Free Tier Gemini keys (up to 10 keys, auto-rotate on 429)** + separate **Paid / Billing key** (never touched when Paid Mode is off) + Groq key.
  - `Voice & TTS`: default TTS engine/voice.
- **Preferences:**
  - `Appearance & Language`: 4 ALICE Recap themes (`obsidian-gold`, `midnight-crimson`, `urban-chic`, `coral-cream`) + `my` / `en`.
  - `Storage & Fonts`: default export path, bundled Myanmar fonts (**Pyidaungsu, Noto Sans Myanmar, Padauk, Myanmar3**) + **`Import font`**, **`Clear temporary cache`**.
- **System, Account & Support:**
  - `License & Devices` *(ALICE Recap unique)*: `PASS_30D` / `LIFETIME` status + `2-Device Lock` management.
  - `Updates & Engine`: app version check + in-app `yt-dlp` extractor update button.
  - `Support & Legal`: contact developer (Telegram/Email), bug report, open-source licenses.

---

## 3. Master Sequential To-Do Plan (Single Source of Truth)

### Phase 0 — Foundation Cleanup (DONE ✅)
- [x] **Task 0A:** Strict `pnpm install --frozen-lockfile`, mojibake fix, expanded `scripts/secret-scan.mjs`, `.env.example` sync, updated `HANDOFF_REPORT.md` & `README.md` (PR #143 merged as `d2982a6`).
- [x] **Task 0B:** Added `migration_lock.toml` + `20261120000000_init/migration.sql` baseline + switched `.github/workflows/ci.yml` to `prisma migrate deploy` (PR #144, merged).

### Phase 1 — Core Phone-Only Android APK (Do In Order)
- [x] **Task 1 — Render Layer Abstraction (`apps/web/lib/render/ladder.ts`)** (PR #145, merged).
- [ ] **Task 2 — Capacitor Android Shell + Manifest & Theme Setup**
  - Initialize `android/` wrapper (`com.alicerecap.app`, `ALICE Recap`) loading `apps/web` UI (`my`/`en`, 4 themes, 4-tab `LookEditor` contract preserved).
  - Configure `AndroidManifest.xml` (`minSdk 24`, `targetSdk 36`, `extractNativeLibs="true"`, `allowBackup="false"`, `usesCleartextTraffic="false"`, `FileProvider`, `ACTION_SEND` `text/plain`, notification keep rule).
  - *Verify:* Install Debug APK on real phone; test login, 4 themes, 4 tabs, `localStorage` BYOK key persistence.
- [ ] **Task 3 — Local File Picker, Private Cache & Export/Share Bridge**
  - Implement Capacitor plugin replacing `studio/documents` (`content://` → private app cache, MediaStore save to `Movies/ALICE Recap`, `FileProvider` share, cache size & clear).
  - Bypass R2/server upload for phone-only local media.
  - *Verify:* Airplane mode on → pick 50–200 MB+ local video → confirm duration/preview loads locally & cache clear works.
- [ ] **Task 4 — Native `com.antonkarpenko.ffmpegkit` Plugin + Myanmar Fonts + Fallback Encoder**
  - Bundle **Pyidaungsu / Noto Sans Myanmar / Padauk / Myanmar3** + custom font import.
  - Implement `h264_mediacodec` first → watchdog stall/fail auto-fallback to `libx264 -preset veryfast -crf 22 -threads 2` (toggleable in Export).
  - Support `collage_3stack`, logo/text watermark, hardsub blur (`gblur` + `crop`), frame borders, `subOverBlur`, ASS burn-in, bilingual second subtitle, BGM sidechain ducking / mute original audio.
  - *Verify:* Render 15–30s sample clip on phone; confirm Myanmar shaping, audio sync, and fallback toggle in Gallery/VLC.
- [ ] **Task 5 — Android Foreground Service + `WakeLock` + `WifiLock` + Cancel**
  - Implement `foregroundServiceType="mediaProcessing|dataSync"` services (`RenderService`, `RecapService`, `SubtitleService`, `VoiceoverService`, `DownloadService`).
  - `prepareWakeLock` (15m) + render `WakeLock` (6h) + `WifiLock` for long AI API calls.
  - Persistent `%` notification + Cancel button calling `FFmpegKit.cancel(sessionId)`.
  - *Verify:* Render 5–10 min clip with screen off; confirm uninterrupted full MP4 output & working Cancel.
- [ ] **Task 6 — Link Downloader (`stream-relay.js` / `youtubedl_android`) & TTS Engines**
  - Support Cloudflare Worker `stream-relay.js` + optional on-device `com.yausername.youtubedl_android` with Rednote/XHS headers & in-app `yt-dlp` updater.
  - Wire `Edge TTS (Strict)` vs `Edge → Gemini (Auto-Fallback)` + voice sample preview.
  - Wire `ACTION_SEND` share intent so YouTube/TikTok/Rednote links open directly into the downloader.
  - *Verify:* Share link from TikTok/YouTube → download locally → generate TTS voiceover.
- [ ] **Task 7 — Studio UI Polish (4 Modes + 3 POVs + Compact Settings Hub)**
  - Consolidate mobile flow into **4 Modes**: `Subtitle`, `Voiceover` (4-step stepper), `Recap`, `Manual / Quick Editor`.
  - Keep `NarrativePov` (`third_person`, `first_person`, `multi_character`) inside `Voiceover` & `Recap`.
  - Compact 3-group **Settings Hub** (AI Configuration / Preferences / License, Devices & Support), `API Key Needed` pill, `Open video with...` bottom sheet, and `Save series preset`.
  - *Verify:* End-to-end UX test on phone across all 4 modes.
- [ ] **Task 8 — `Merge & Split` Utility (Post-Core Bonus)**
  - `Combine Episodes` with **`Fast lossless merge`** (stream-copy concat when codecs match) + optional episode markers.
  - `Part Splitter` (`60s/90s/120s/180s` presets) with **`Smart dialogue cuts`** snapping to subtitle pauses.
  - *Verify:* Merge 2 clips & split 1 clip into 90s parts without cutting mid-sentence.
- [ ] **Task 9 — `2-Device Lock` + Signed Release APK**
  - Wire Android device ID to `PASS_30D` / `LIFETIME` license API.
  - Build signed Release APK with R8 keep rules for notification icons & FFmpeg.
  - *Verify:* 2 phones pass / 3rd phone blocked + full export tests on release build.

### Phase 2 — Maintenance / Optional Cleanup
- [ ] **Task 10 (Optional):** Baseline existing prod DB with `prisma migrate resolve --applied` and switch `scripts/render-start.mjs` from `db push` to `prisma migrate deploy`; update `docs/RUNBOOK.md` for APK ops; replace `apps/worker` stub lint script; add `keep-alive.yml` failure alerting; prune retired `410` Stripe/credit env vars.
