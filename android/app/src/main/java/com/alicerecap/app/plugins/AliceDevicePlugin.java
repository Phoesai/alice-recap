package com.alicerecap.app.plugins;

import android.annotation.SuppressLint;
import android.os.Build;
import android.provider.Settings;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;

/**
 * Provides a stable, privacy-preserving Android device identifier hash
 * for ALICE Recap's PASS_30D / LIFETIME 2-Device Lock license enforcement.
 */
@CapacitorPlugin(name = "AliceDevice")
public class AliceDevicePlugin extends Plugin {

    @SuppressLint("HardwareIds")
    @PluginMethod
    public void getDeviceInfo(PluginCall call) {
        try {
            String androidId = Settings.Secure.getString(
                    getContext().getContentResolver(),
                    Settings.Secure.ANDROID_ID
            );
            String raw = (androidId != null ? androidId : "unknown") + "|" + getContext().getPackageName();
            String deviceIdHash = sha256Hex(raw);

            JSObject res = new JSObject();
            res.put("deviceId", deviceIdHash);
            res.put("platform", "android");
            res.put("model", Build.MANUFACTURER + " " + Build.MODEL);
            res.put("sdkInt", Build.VERSION.SDK_INT);
            call.resolve(res);
        } catch (Exception e) {
            call.reject("DEVICE_ID_ERROR: " + e.getMessage(), e);
        }
    }

    private static String sha256Hex(String input) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        byte[] digest = md.digest(input.getBytes(StandardCharsets.UTF_8));
        StringBuilder sb = new StringBuilder(digest.length * 2);
        for (byte b : digest) {
            sb.append(String.format("%02x", b));
        }
        return sb.toString();
    }
}
