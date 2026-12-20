package com.alicerecap.app.plugins;

import android.app.Activity;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.database.Cursor;
import android.media.MediaMetadataRetriever;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.provider.OpenableColumns;

import androidx.activity.result.ActivityResult;
import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.UUID;

@CapacitorPlugin(name = "AliceDocuments")
public class AliceDocumentsPlugin extends Plugin {
    private static final String IMPORT_CACHE_DIR = "imports";
    private static final String SHARE_CACHE_DIR = "share";
    private static final String EXPORT_RELATIVE_PATH = Environment.DIRECTORY_MOVIES + "/ALICE Recap";

    @PluginMethod
    public void pickLocalVideo(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("video/*");
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        startActivityForResult(call, intent, "handlePickVideoResult");
    }

    @ActivityCallback
    private void handlePickVideoResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            call.reject("PICK_CANCELLED");
            return;
        }

        Uri uri = result.getData().getData();
        if (uri == null) {
            call.reject("NO_URI_SELECTED");
            return;
        }

        getActivity().runOnUiThread(() -> {
            new Thread(() -> {
                try {
                    JSObject payload = copyUriToCache(uri);
                    call.resolve(payload);
                } catch (Exception e) {
                    call.reject("IMPORT_FAILED: " + e.getMessage(), e);
                }
            }).start();
        });
    }

    @PluginMethod
    public void saveToMediaStore(PluginCall call) {
        String sourcePath = call.getString("sourcePath");
        String displayName = call.getString("displayName", "alice_recap_" + System.currentTimeMillis() + ".mp4");
        String mimeType = call.getString("mimeType", "video/mp4");

        if (sourcePath == null || sourcePath.isEmpty()) {
            call.reject("MISSING_SOURCE_PATH");
            return;
        }

        File src = new File(sourcePath);
        if (!src.exists() || !src.isFile()) {
            call.reject("SOURCE_NOT_FOUND");
            return;
        }

        new Thread(() -> {
            try {
                ContentResolver resolver = getContext().getContentResolver();
                ContentValues values = new ContentValues();
                values.put(MediaStore.MediaColumns.DISPLAY_NAME, displayName);
                values.put(MediaStore.MediaColumns.MIME_TYPE, mimeType);
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    values.put(MediaStore.MediaColumns.RELATIVE_PATH, EXPORT_RELATIVE_PATH);
                    values.put(MediaStore.MediaColumns.IS_PENDING, 1);
                }

                Uri collection = mimeType.startsWith("image/")
                        ? MediaStore.Images.Media.EXTERNAL_CONTENT_URI
                        : MediaStore.Video.Media.EXTERNAL_CONTENT_URI;
                Uri outUri = resolver.insert(collection, values);
                if (outUri == null) {
                    call.reject("MEDIASTORE_INSERT_FAILED");
                    return;
                }

                try (InputStream in = new FileInputStream(src);
                     OutputStream out = resolver.openOutputStream(outUri)) {
                    if (out == null) throw new IllegalStateException("Cannot open output stream");
                    copyStream(in, out);
                }

                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    values.clear();
                    values.put(MediaStore.MediaColumns.IS_PENDING, 0);
                    resolver.update(outUri, values, null, null);
                }

                JSObject res = new JSObject();
                res.put("uri", outUri.toString());
                res.put("displayName", displayName);
                res.put("relativePath", EXPORT_RELATIVE_PATH);
                call.resolve(res);
            } catch (Exception e) {
                call.reject("SAVE_FAILED: " + e.getMessage(), e);
            }
        }).start();
    }

    @PluginMethod
    public void shareExport(PluginCall call) {
        String sourcePath = call.getString("sourcePath");
        String mimeType = call.getString("mimeType", "video/mp4");
        String title = call.getString("title", "Share Video");

        if (sourcePath == null || sourcePath.isEmpty()) {
            call.reject("MISSING_SOURCE_PATH");
            return;
        }

        File src = new File(sourcePath);
        if (!src.exists() || !src.isFile()) {
            call.reject("SOURCE_NOT_FOUND");
            return;
        }

        new Thread(() -> {
            try {
                File shareDir = new File(getContext().getCacheDir(), SHARE_CACHE_DIR);
                if (!shareDir.exists()) shareDir.mkdirs();

                File sharedFile = new File(shareDir, src.getName());
                if (!sharedFile.getCanonicalPath().equals(src.getCanonicalPath())) {
                    try (InputStream in = new FileInputStream(src);
                         OutputStream out = new FileOutputStream(sharedFile)) {
                        copyStream(in, out);
                    }
                }

                Uri contentUri = FileProvider.getUriForFile(
                        getContext(),
                        getContext().getPackageName() + ".fileprovider",
                        sharedFile
                );

                Intent shareIntent = new Intent(Intent.ACTION_SEND);
                shareIntent.setType(mimeType);
                shareIntent.putExtra(Intent.EXTRA_STREAM, contentUri);
                shareIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);

                Intent chooser = Intent.createChooser(shareIntent, title);
                chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getActivity().startActivity(chooser);

                JSObject res = new JSObject();
                res.put("sharedUri", contentUri.toString());
                call.resolve(res);
            } catch (Exception e) {
                call.reject("SHARE_FAILED: " + e.getMessage(), e);
            }
        }).start();
    }

    @PluginMethod
    public void getCacheSize(PluginCall call) {
        new Thread(() -> {
            long bytes = dirSize(new File(getContext().getCacheDir(), IMPORT_CACHE_DIR))
                    + dirSize(new File(getContext().getCacheDir(), SHARE_CACHE_DIR));
            JSObject res = new JSObject();
            res.put("bytes", bytes);
            call.resolve(res);
        }).start();
    }

    @PluginMethod
    public void clearCache(PluginCall call) {
        new Thread(() -> {
            long freed = deleteDirContents(new File(getContext().getCacheDir(), IMPORT_CACHE_DIR))
                    + deleteDirContents(new File(getContext().getCacheDir(), SHARE_CACHE_DIR));
            JSObject res = new JSObject();
            res.put("freedBytes", freed);
            call.resolve(res);
        }).start();
    }

    private JSObject copyUriToCache(Uri uri) throws Exception {
        ContentResolver resolver = getContext().getContentResolver();
        String name = queryDisplayName(resolver, uri);
        String ext = getExtension(name);
        String safeName = UUID.randomUUID().toString() + ext;

        File importDir = new File(getContext().getCacheDir(), IMPORT_CACHE_DIR);
        if (!importDir.exists()) importDir.mkdirs();

        File dest = new File(importDir, safeName);
        try (InputStream in = resolver.openInputStream(uri);
             OutputStream out = new FileOutputStream(dest)) {
            if (in == null) throw new IllegalStateException("Cannot read selected video");
            copyStream(in, out);
        }

        double durationSeconds = 0;
        int width = 0;
        int height = 0;
        MediaMetadataRetriever mmr = new MediaMetadataRetriever();
        try {
            mmr.setDataSource(dest.getAbsolutePath());
            String durStr = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION);
            String wStr = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH);
            String hStr = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT);
            if (durStr != null) durationSeconds = Long.parseLong(durStr) / 1000.0;
            if (wStr != null) width = Integer.parseInt(wStr);
            if (hStr != null) height = Integer.parseInt(hStr);
        } catch (Exception ignored) {
            // Keep metadata optional if container headers are unusual
        } finally {
            mmr.release();
        }

        JSObject res = new JSObject();
        res.put("path", dest.getAbsolutePath());
        res.put("name", name);
        res.put("sizeBytes", dest.length());
        res.put("durationSeconds", durationSeconds);
        res.put("width", width);
        res.put("height", height);
        return res;
    }

    private static String queryDisplayName(ContentResolver resolver, Uri uri) {
        try (Cursor cursor = resolver.query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (idx >= 0) return cursor.getString(idx);
            }
        } catch (Exception ignored) {}
        return "video.mp4";
    }

    private static String getExtension(String name) {
        if (name == null) return ".mp4";
        int dot = name.lastIndexOf('.');
        if (dot >= 0 && dot < name.length() - 1) {
            String ext = name.substring(dot).toLowerCase();
            if (ext.matches("\\.[a-z0-9]{2,5}")) return ext;
        }
        return ".mp4";
    }

    private static void copyStream(InputStream in, OutputStream out) throws Exception {
        byte[] buf = new byte[64 * 1024];
        int len;
        while ((len = in.read(buf)) != -1) {
            out.write(buf, 0, len);
        }
        out.flush();
    }

    private static long dirSize(File dir) {
        if (dir == null || !dir.exists()) return 0;
        long total = 0;
        File[] files = dir.listFiles();
        if (files == null) return 0;
        for (File f : files) {
            total += f.isDirectory() ? dirSize(f) : f.length();
        }
        return total;
    }

    private static long deleteDirContents(File dir) {
        if (dir == null || !dir.exists()) return 0;
        long freed = 0;
        File[] files = dir.listFiles();
        if (files == null) return 0;
        for (File f : files) {
            if (f.isDirectory()) {
                freed += deleteDirContents(f);
                f.delete();
            } else {
                freed += f.length();
                f.delete();
            }
        }
        return freed;
    }
}
