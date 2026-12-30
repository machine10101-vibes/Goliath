package com.goliath.commandcenter;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;

import org.json.JSONException;
import org.json.JSONObject;

/** Each manifest travels with its APK. The two hosts can publish at different times. */
final class UpdateRelease {
    private static final String PAGES = "https://machine10101-vibes.github.io/Goliath/";
    private static final String RELEASES = "https://github.com/machine10101-vibes/Goliath/releases/download/android/";
    final int code;
    final String name;
    final String apkUrl;

    private UpdateRelease(String base, int code, String name) {
        this.code = code;
        this.name = name;
        this.apkUrl = base + "goliath.apk?v=" + code;
    }

    static UpdateRelease check() {
        for (String base : new String[] { PAGES, RELEASES }) {
            try {
                JSONObject json = new JSONObject(readManifest(base));
                int code = json.getInt("versionCode");
                if (code > 0) return new UpdateRelease(base, code, json.optString("versionName", ""));
            } catch (IOException | JSONException | SecurityException ignored) {
                // Background checks must not replace the model status while offline.
            }
        }
        return null; // Retry on resume or on the scheduled check.
    }

    private static String readManifest(String base) throws IOException {
        HttpURLConnection conn = HttpFiles.open(base + "version.json");
        try {
            conn.setUseCaches(false);
            conn.setConnectTimeout(5000);
            conn.setReadTimeout(5000);
            if (conn.getResponseCode() != 200) throw new IOException("Update manifest unavailable");
            try (InputStream in = conn.getInputStream()) {
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                byte[] buffer = new byte[1024];
                int read;
                while ((read = in.read(buffer)) >= 0) {
                    if (out.size() + read > 16384) throw new IOException("Oversized update manifest");
                    out.write(buffer, 0, read);
                }
                return out.toString("UTF-8");
            }
        } finally {
            conn.disconnect();
        }
    }
}
