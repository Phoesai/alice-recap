package com.alicerecap.app.plugins;

import com.antonkarpenko.ffmpegkit.FFmpegKit;
import com.antonkarpenko.ffmpegkit.FFmpegSession;
import com.antonkarpenko.ffmpegkit.FFprobeKit;
import com.antonkarpenko.ffmpegkit.MediaInformation;
import com.antonkarpenko.ffmpegkit.MediaInformationSession;
import com.antonkarpenko.ffmpegkit.ReturnCode;
import com.antonkarpenko.ffmpegkit.SessionState;
import com.antonkarpenko.ffmpegkit.Statistics;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Native FFmpegKit plugin for ALICE Recap phone-only Android APK.
 * Uses com.antonkarpenko.ffmpegkit (maintained fork of ffmpeg-kit).
 *
 * Key patterns reused from Sub Studio RenderService:
 * - Try h264_mediacodec first (user-toggleable), with automatic fallback to
 *   safe software mode (-c:v libx264 -preset veryfast -crf 22 -threads 2).
 * - Strip incompatible hardware flags (-b:v, -g, -bf) on software fallback.
 * - Detect hardsub blur filter (gblur=sigma=... + crop=w=...) for diagnostic logs.
 */
@CapacitorPlugin(name = "AliceFFmpeg")
public class AliceFFmpegPlugin extends Plugin {
    private static final String FONTS_ASSET_DIR = "fonts";
    private static final Pattern HARDSUB_BLUR_PATTERN =
            Pattern.compile("gblur=sigma=[0-9.]+.*crop=w=", Pattern.CASE_INSENSITIVE);

    private final Map<String, Long> activeSessionIds = new ConcurrentHashMap<>();

    @PluginMethod
    public void probe(PluginCall call) {
        String target = call.getString("target");
        if (target == null || target.isEmpty()) {
            call.reject("MISSING_TARGET");
            return;
        }

        new Thread(() -> {
            try {
                MediaInformationSession session = FFprobeKit.getMediaInformation(target);
                MediaInformation info = session.getMediaInformation();
                if (info == null) {
                    call.reject("PROBE_FAILED: " + session.getFailStackTrace());
                    return;
                }

                double durationSeconds = 0;
                try {
                    if (info.getDuration() != null) {
                        durationSeconds = Double.parseDouble(info.getDuration());
                    }
                } catch (NumberFormatException ignored) {}

                JSObject res = new JSObject();
                res.put("durationSeconds", durationSeconds);
                res.put("format", info.getFormat());
                res.put("bitrate", info.getBitrate());
                res.put("size", info.getSize());
                call.resolve(res);
            } catch (Exception e) {
                call.reject("PROBE_ERROR: " + e.getMessage(), e);
            }
        }).start();
    }

    @PluginMethod
    public void render(PluginCall call) {
        String jobId = call.getString("jobId", "job-" + System.currentTimeMillis());
        String inputPath = call.getString("inputPath");
        String outputPath = call.getString("outputPath");
        String filterComplex = call.getString("filterComplex", "");
        String audioPath = call.getString("audioPath");
        boolean preferHardware = call.getBoolean("preferHardwareEncoder", true);
        double durationSeconds = call.getDouble("durationSeconds", 0.0);

        if (inputPath == null || inputPath.isEmpty() || outputPath == null || outputPath.isEmpty()) {
            call.reject("MISSING_IO_PATHS");
            return;
        }

        boolean hasHardsubBlur = HARDSUB_BLUR_PATTERN.matcher(filterComplex).find();
        if (hasHardsubBlur) {
            emitProgress(jobId, 5, "Detected hardsub blur filter pipeline");
        }

        String hwCommand = buildCommand(inputPath, audioPath, outputPath, filterComplex, true);
        String swCommand = buildCommand(inputPath, audioPath, outputPath, filterComplex, false);

        new Thread(() -> {
            if (preferHardware) {
                emitProgress(jobId, 10, "Encoding with hardware encoder (h264_mediacodec)...");
                FFmpegSession hwSession = runSync(jobId, hwCommand, durationSeconds);
                if (ReturnCode.isSuccess(hwSession.getReturnCode())) {
                    resolveRender(call, jobId, outputPath, "h264_mediacodec", durationSeconds);
                    return;
                }
                if (ReturnCode.isCancel(hwSession.getReturnCode())) {
                    call.reject("RENDER_CANCELLED");
                    return;
                }
                emitProgress(jobId, 12, "Hardware encoder failed; retrying in safe software mode (libx264)...");
            } else {
                emitProgress(jobId, 10, "Encoding in safe software mode (libx264)...");
            }

            FFmpegSession swSession = runSync(jobId, swCommand, durationSeconds);
            if (ReturnCode.isSuccess(swSession.getReturnCode())) {
                resolveRender(call, jobId, outputPath, "libx264", durationSeconds);
            } else if (ReturnCode.isCancel(swSession.getReturnCode())) {
                call.reject("RENDER_CANCELLED");
            } else {
                call.reject("RENDER_FAILED: rc=" + swSession.getReturnCode());
            }
        }).start();
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        String jobId = call.getString("jobId");
        if (jobId != null) {
            Long sessionId = activeSessionIds.remove(jobId);
            if (sessionId != null) {
                FFmpegKit.cancel(sessionId);
            } else {
                FFmpegKit.cancel();
            }
        } else {
            FFmpegKit.cancel();
            activeSessionIds.clear();
        }
        JSObject res = new JSObject();
        res.put("cancelled", true);
        call.resolve(res);
    }

    @PluginMethod
    public void listBundledFonts(PluginCall call) {
        new Thread(() -> {
            JSObject res = new JSObject();
            List<String> fonts = new ArrayList<>();
            try {
                String[] list = getContext().getAssets().list(FONTS_ASSET_DIR);
                if (list != null) {
                    for (String name : list) {
                        if (name.endsWith(".ttf") || name.endsWith(".otf")) {
                            fonts.add(name);
                        }
                    }
                }
            } catch (Exception ignored) {}
            res.put("fonts", fonts);
            call.resolve(res);
        }).start();
    }

    private FFmpegSession runSync(String jobId, String command, double totalDurationSeconds) {
        FFmpegSession session = FFmpegKit.executeAsync(
                command,
                completed -> activeSessionIds.remove(jobId),
                log -> {},
                statistics -> emitStatsProgress(jobId, statistics, totalDurationSeconds)
        );
        activeSessionIds.put(jobId, session.getSessionId());

        while (session.getState() != SessionState.COMPLETED && session.getState() != SessionState.FAILED) {
            try {
                Thread.sleep(150);
            } catch (InterruptedException ignored) {
                Thread.currentThread().interrupt();
                break;
            }
        }
        activeSessionIds.remove(jobId);
        return session;
    }

    private void emitStatsProgress(String jobId, Statistics stats, double totalDurationSeconds) {
        if (stats == null || totalDurationSeconds <= 0) return;
        double timeSec = stats.getTime() / 1000.0;
        int pct = (int) Math.min(99, Math.max(10, Math.round((timeSec / totalDurationSeconds) * 100)));
        emitProgress(jobId, pct, "Encoding " + pct + "%");
    }

    private void emitProgress(String jobId, int pct, String detail) {
        JSObject data = new JSObject();
        data.put("jobId", jobId);
        data.put("pct", pct);
        data.put("detail", detail);
        notifyListeners("renderProgress", data);
    }

    private void resolveRender(PluginCall call, String jobId, String outputPath, String encoder, double durationSeconds) {
        File out = new File(outputPath);
        JSObject res = new JSObject();
        res.put("jobId", jobId);
        res.put("outputPath", outputPath);
        res.put("bytes", out.exists() ? out.length() : 0);
        res.put("durationSeconds", durationSeconds);
        res.put("engine", "native-android");
        res.put("encoder", encoder);
        emitProgress(jobId, 100, "Done!");
        call.resolve(res);
    }

    private static String buildCommand(
            String inputPath,
            String audioPath,
            String outputPath,
            String filterComplex,
            boolean useHardware
    ) {
        StringBuilder sb = new StringBuilder();
        sb.append("-y -i ").append(quote(inputPath));
        if (audioPath != null && !audioPath.isEmpty()) {
            sb.append(" -i ").append(quote(audioPath));
        }
        if (filterComplex != null && !filterComplex.trim().isEmpty()) {
            sb.append(" -filter_complex ").append(quote(filterComplex.trim()));
        }
        if (useHardware) {
            sb.append(" -c:v h264_mediacodec -b:v 4500k -g 60");
        } else {
            // Safe software fallback: no -b:v, -g, or -bf flags
            sb.append(" -c:v libx264 -preset veryfast -crf 22 -threads 2");
        }
        sb.append(" -pix_fmt yuv420p -c:a aac -b:a 128k -movflags +faststart ");
        sb.append(quote(outputPath));
        return sb.toString();
    }

    private static String quote(String s) {
        return "\"" + s.replace("\"", "\\\"") + "\"";
    }
}
