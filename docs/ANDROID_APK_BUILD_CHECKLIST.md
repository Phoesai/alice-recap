# ALICE Recap — Android APK Build & Release Checklist

## 1. Prerequisites
- Node.js 20+, `pnpm`, Java 17 (JDK 17)
- Android Studio (with Android SDK API 36 / Build-Tools)
- Local `alice-recap` repository on latest `main`

## 2. Bundle Myanmar Fonts (Required Before APK Build)
Copy `.ttf` / `.otf` binaries into `android/app/src/main/assets/fonts/`:
- `Pyidaungsu.ttf`
- `NotoSansMyanmar-Regular.ttf`
- `Padauk-Regular.ttf`
- `Myanmar3.ttf`

## 3. Sync Web Assets to Capacitor Android Shell
```bash
pnpm --filter @alice/web build
npx cap sync android
```

## 4. Configure Release Signing (Never Commit Secrets)
Create `android/keystore.properties` locally (git-ignored):
```properties
storeFile=/absolute/path/to/alice-recap-release.jks
storePassword=YOUR_STORE_PASSWORD
keyAlias=YOUR_KEY_ALIAS
keyPassword=YOUR_KEY_PASSWORD
```

## 5. Build Debug & Signed Release APKs
```bash
cd android
./gradlew assembleDebug
./gradlew assembleRelease
```

Outputs:
- Debug: `android/app/build/outputs/apk/debug/app-debug.apk`
- Release: `android/app/build/outputs/apk/release/app-release.apk`

## 6. Real-Device Verification Matrix
- [ ] Airplane mode: pick 50–200 MB+ local video → verify duration/preview loads locally & cache clear works
- [ ] Render 15–30s sample clip → verify Myanmar font shaping, audio sync, and `h264_mediacodec` → `libx264` fallback toggle
- [ ] Render 5–10 min clip with screen off → verify Foreground Service `%` notification & Cancel button
- [ ] Share link from YouTube/TikTok/Rednote → verify `ACTION_SEND` opens into downloader
- [ ] 2-Device Lock: 2 phones pass / 3rd phone blocked on `PASS_30D` / `LIFETIME` license
- [ ] Release build: confirm notification icons are preserved by `alice_keep.xml` and `proguard-rules.pro`
