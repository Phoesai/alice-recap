package com.alicerecap.app.services;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;

import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;

import com.alicerecap.app.R;
import com.antonkarpenko.ffmpegkit.FFmpegKit;

/**
 * Shared Android Foreground Service for ALICE Recap background jobs:
 * render, recap, subtitle, voiceover, and download.
 *
 * Implements Sub Studio's proven Android 14-16 safe patterns:
 * - prepareWakeLock (PARTIAL_WAKE_LOCK, 15 min) before FFmpeg/API starts
 * - mainWakeLock (PARTIAL_WAKE_LOCK, 6 hr) during active processing
 * - WifiLock for long AI API requests (recap/subtitle/voiceover/download)
 * - Persistent % notification with Cancel action -> FFmpegKit.cancel()
 */
public class AliceJobForegroundService extends Service {
    public static final String CHANNEL_ID = "alice_recap_jobs";
    public static final int NOTIFICATION_ID = 4101;

    public static final String ACTION_START = "com.alicerecap.app.action.START_JOB";
    public static final String ACTION_UPDATE = "com.alicerecap.app.action.UPDATE_JOB";
    public static final String ACTION_STOP = "com.alicerecap.app.action.STOP_JOB";
    public static final String ACTION_CANCEL = "com.alicerecap.app.action.CANCEL_JOB";

    public static final String EXTRA_JOB_ID = "jobId";
    public static final String EXTRA_TITLE = "title";
    public static final String EXTRA_DETAIL = "detail";
    public static final String EXTRA_PROGRESS = "progress";
    public static final String EXTRA_USE_WIFI_LOCK = "useWifiLock";
    public static final String EXTRA_PREPARING = "preparing";
    public static final String EXTRA_SESSION_ID = "sessionId";

    private static final long PREPARE_WAKELOCK_TIMEOUT_MS = 15L * 60L * 1000L; // 15 min
    private static final long RENDER_WAKELOCK_TIMEOUT_MS = 6L * 60L * 60L * 1000L; // 6 hr

    private PowerManager.WakeLock prepareWakeLock;
    private PowerManager.WakeLock mainWakeLock;
    private WifiManager.WifiLock wifiLock;
    private long activeSessionId = -1L;

    @Override
    public void onCreate() {
        super.onCreate();
        createNotificationChannel();
        PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
        if (pm != null) {
            prepareWakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "AliceRecap:PrepareWakeLock");
            prepareWakeLock.setReferenceCounted(false);
            mainWakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "AliceRecap:MainWakeLock");
            mainWakeLock.setReferenceCounted(false);
        }
        WifiManager wm = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
        if (wm != null) {
            int lockMode = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                    ? WifiManager.WIFI_MODE_FULL_LOW_LATENCY
                    : WifiManager.WIFI_MODE_FULL_HIGH_PERF;
            wifiLock = wm.createWifiLock(lockMode, "AliceRecap:WifiLock");
            wifiLock.setReferenceCounted(false);
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null || intent.getAction() == null) {
            return START_NOT_STICKY;
        }

        String action = intent.getAction();
        if (ACTION_CANCEL.equals(action)) {
            if (activeSessionId > 0) {
                FFmpegKit.cancel(activeSessionId);
            } else {
                FFmpegKit.cancel();
            }
            releaseLocks();
            stopForeground(STOP_FOREGROUND_REMOVE);
            stopSelf();
            return START_NOT_STICKY;
        }

        if (ACTION_STOP.equals(action)) {
            releaseLocks();
            stopForeground(STOP_FOREGROUND_REMOVE);
            stopSelf();
            return START_NOT_STICKY;
        }

        String title = intent.getStringExtra(EXTRA_TITLE);
        if (title == null || title.isEmpty()) title = "ALICE Recap";
        String detail = intent.getStringExtra(EXTRA_DETAIL);
        if (detail == null) detail = "Processing...";
        int progress = intent.getIntExtra(EXTRA_PROGRESS, 0);
        boolean useWifi = intent.getBooleanExtra(EXTRA_USE_WIFI_LOCK, false);
        boolean preparing = intent.getBooleanExtra(EXTRA_PREPARING, false);
        long sessionId = intent.getLongExtra(EXTRA_SESSION_ID, -1L);
        if (sessionId > 0) activeSessionId = sessionId;

        if (ACTION_START.equals(action)) {
            acquireLocks(preparing, useWifi);
            Notification notification = buildNotification(title, detail, progress, preparing);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                int fgsType = ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC;
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.VANILLA_ICE_CREAM) {
                    fgsType |= ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROCESSING;
                }
                startForeground(NOTIFICATION_ID, notification, fgsType);
            } else {
                startForeground(NOTIFICATION_ID, notification);
            }
        } else if (ACTION_UPDATE.equals(action)) {
            if (!preparing && prepareWakeLock != null && prepareWakeLock.isHeld()) {
                prepareWakeLock.release();
                acquireMainWakeLock();
            }
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                nm.notify(NOTIFICATION_ID, buildNotification(title, detail, progress, preparing));
            }
        }

        return START_NOT_STICKY;
    }

    private void acquireLocks(boolean preparing, boolean useWifi) {
        if (preparing) {
            if (prepareWakeLock != null && !prepareWakeLock.isHeld()) {
                prepareWakeLock.acquire(PREPARE_WAKELOCK_TIMEOUT_MS);
            }
        } else {
            acquireMainWakeLock();
        }
        if (useWifi && wifiLock != null && !wifiLock.isHeld()) {
            wifiLock.acquire();
        }
    }

    private void acquireMainWakeLock() {
        if (mainWakeLock != null && !mainWakeLock.isHeld()) {
            mainWakeLock.acquire(RENDER_WAKELOCK_TIMEOUT_MS);
        }
    }

    private void releaseLocks() {
        if (prepareWakeLock != null && prepareWakeLock.isHeld()) {
            prepareWakeLock.release();
        }
        if (mainWakeLock != null && mainWakeLock.isHeld()) {
            mainWakeLock.release();
        }
        if (wifiLock != null && wifiLock.isHeld()) {
            wifiLock.release();
        }
        activeSessionId = -1L;
    }

    private Notification buildNotification(String title, String detail, int progress, boolean indeterminate) {
        Intent cancelIntent = new Intent(this, AliceJobForegroundService.class);
        cancelIntent.setAction(ACTION_CANCEL);
        PendingIntent cancelPendingIntent = PendingIntent.getService(
                this,
                1001,
                cancelIntent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        int clamped = Math.max(0, Math.min(100, progress));
        return new NotificationCompat.Builder(this, CHANNEL_ID)
                .setContentTitle(title)
                .setContentText(indeterminate ? detail : (detail + " (" + clamped + "%)"))
                .setSmallIcon(R.mipmap.ic_launcher)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setProgress(100, clamped, indeterminate)
                .addAction(android.R.drawable.ic_menu_close_clear_cancel, "Cancel", cancelPendingIntent)
                .build();
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                    CHANNEL_ID,
                    "ALICE Recap Background Jobs",
                    NotificationManager.IMPORTANCE_LOW
            );
            channel.setDescription("Shows render, recap, subtitle, voiceover, and download progress");
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.createNotificationChannel(channel);
        }
    }

    @Override
    public void onDestroy() {
        releaseLocks();
        super.onDestroy();
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
