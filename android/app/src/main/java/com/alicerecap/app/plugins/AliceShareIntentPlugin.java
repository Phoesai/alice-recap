package com.alicerecap.app.plugins;

import android.content.Intent;
import android.os.Bundle;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Handles incoming ACTION_SEND (text/plain) share intents (YouTube/TikTok/Rednote)
 * so shared links open directly inside ALICE Recap's downloader flow.
 */
@CapacitorPlugin(name = "AliceShareIntent")
public class AliceShareIntentPlugin extends Plugin {
    private static final Pattern URL_PATTERN = Pattern.compile("(https?://\\S+)", Pattern.CASE_INSENSITIVE);
    private String pendingSharedUrl = null;
    private String pendingSharedText = null;

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        captureShareIntent(intent, true);
    }

    public void captureInitialIntent(Intent intent) {
        captureShareIntent(intent, false);
    }

    private void captureShareIntent(Intent intent, boolean notify) {
        if (intent == null) return;
        String action = intent.getAction();
        String type = intent.getType();
        if (!Intent.ACTION_SEND.equals(action) || type == null || !type.startsWith("text/")) {
            return;
        }
        String text = intent.getStringExtra(Intent.EXTRA_TEXT);
        if (text == null || text.trim().isEmpty()) return;

        pendingSharedText = text.trim();
        Matcher m = URL_PATTERN.matcher(pendingSharedText);
        pendingSharedUrl = m.find() ? m.group(1) : pendingSharedText;

        if (notify) {
            JSObject data = new JSObject();
            data.put("url", pendingSharedUrl);
            data.put("rawText", pendingSharedText);
            notifyListeners("shareReceived", data);
        }
    }

    @PluginMethod
    public void getInitialShare(PluginCall call) {
        JSObject res = new JSObject();
        res.put("url", pendingSharedUrl);
        res.put("rawText", pendingSharedText);
        pendingSharedUrl = null;
        pendingSharedText = null;
        call.resolve(res);
    }
}
