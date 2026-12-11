package com.goliath.commandcenter;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;

final class HttpFiles {
    private HttpFiles() {}

    static HttpURLConnection open(String url) throws IOException {
        HttpURLConnection conn = (HttpURLConnection) new URL(url).openConnection();
        conn.setInstanceFollowRedirects(true);
        conn.setConnectTimeout(20000);
        conn.setReadTimeout(60000);
        conn.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android 14; Goliath) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36");
        conn.setRequestProperty("Accept", "*/*");
        return conn;
    }

    static void download(String url, File dest) throws IOException {
        download(url, dest, null);
    }

    static void download(String url, File dest, Progress progress) throws IOException {
        HttpURLConnection conn = open(url);
        try {
            int code = conn.getResponseCode();
            if (code != 200) throw new IOException("Download returned HTTP " + code + " for " + url);
            long total = conn.getContentLengthLong();
            File partial = new File(dest.getParentFile(), dest.getName() + ".partial");
            partial.getParentFile().mkdirs();
            try (InputStream in = conn.getInputStream(); FileOutputStream out = new FileOutputStream(partial)) {
                byte[] buffer = new byte[1024 * 256];
                long done = 0;
                int read;
                while ((read = in.read(buffer)) >= 0) {
                    out.write(buffer, 0, read);
                    done += read;
                    if (progress != null) progress.onProgress(done, total);
                }
            }
            if (dest.exists() && !dest.delete()) throw new IOException("Could not replace " + dest.getName());
            if (!partial.renameTo(dest)) throw new IOException("Could not save " + dest.getName());
        } finally {
            conn.disconnect();
        }
    }

    interface Progress {
        void onProgress(long done, long total);
    }
}
