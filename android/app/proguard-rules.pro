# ALICE Recap Release ProGuard / R8 Keep Rules

# Keep Capacitor core & native plugins
-keep class com.getcapacitor.** { *; }
-keep @com.getcapacitor.annotation.CapacitorPlugin class * { *; }
-keep class com.alicerecap.app.plugins.** { *; }
-keep class com.alicerecap.app.services.** { *; }

# Keep FFmpegKit native bridge (com.antonkarpenko.ffmpegkit)
-keep class com.antonkarpenko.ffmpegkit.** { *; }
-dontwarn com.antonkarpenko.ffmpegkit.**

# Keep optional on-device yt-dlp bridge (com.yausername.youtubedl_android)
-keep class com.yausername.youtubedl_android.** { *; }
-dontwarn com.yausername.youtubedl_android.**

# Preserve Android notification & launcher icon resources
-keep class com.alicerecap.app.R$mipmap { *; }
-keep class com.alicerecap.app.R$drawable { *; }
