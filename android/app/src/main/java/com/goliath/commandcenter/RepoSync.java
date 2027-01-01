package com.goliath.commandcenter;

import android.content.Context;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.nio.charset.StandardCharsets;

final class RepoSync {
    static final String REPO = "machine10101-vibes/Goliath";
    static final String[] NAMES = {
            "index.html",
            "404.html",
            "style.css",
            "dashboard.js",
            "local-models.js",
            "devices.js",
            "github-repositories.js",
            "command-display.js",
            "logo.png",
            "scope.js",
            "records.js",
            "adapter.js",
            "chat.js",
            "checklist.html",
            "checklist-progress.json"
    };

    private RepoSync() {}

    static File webDir(Context context) {
        File dir = new File(context.getFilesDir(), "www");
        if (!dir.isDirectory() && !dir.mkdirs()) {
            throw new IllegalStateException("Could not create " + dir);
        }
        return dir;
    }

    static void ensureSeed(Context context) throws IOException {
        File live = webDir(context);
        File index = new File(live, "index.html");
        // Keep the installed version marker outside www because online sync swaps that directory.
        File marker = new File(context.getFilesDir(), "dashboard-version");
        String version;
        try {
            version = String.valueOf(context.getPackageManager().getPackageInfo(context.getPackageName(), 0).versionCode);
        } catch (android.content.pm.PackageManager.NameNotFoundException error) {
            throw new IOException("Could not read the installed version.", error);
        }
        if (index.isFile() && index.length() > 0 && version.equals(read(marker))) return;
        File stamp = new File(live, ".sha");
        if (stamp.exists()) write(stamp, "");
        for (String name : NAMES) {
            File out = new File(live, name);
            try (InputStream in = context.getAssets().open("www/" + name);
                 FileOutputStream output = new FileOutputStream(out)) {
                copy(in, output);
            }
        }
        write(marker, version);
    }

    /** Downloads the site from main when the commit changed. */
    static boolean sync(Context context, java.util.function.BooleanSupplier allowed) throws IOException {
        String sha = remoteSha();
        File live = webDir(context);
        File stamp = new File(live, ".sha");
        if (sha.equals(read(stamp))) return false;
        File staging = new File(context.getFilesDir(), "www-next");
        deleteTree(staging);
        if (!staging.mkdirs()) throw new IOException("Could not stage the interface update.");
        for (String name : NAMES) {
            if (!allowed.getAsBoolean()) return false;
            HttpFiles.download(
                    "https://raw.githubusercontent.com/" + REPO + "/" + sha + "/" + name,
                    new File(staging, name));
        }
        if (!allowed.getAsBoolean()) return false;
        write(new File(staging, ".sha"), sha);
        File old = new File(context.getFilesDir(), "www-old");
        deleteTree(old);
        if (live.exists() && !live.renameTo(old)) throw new IOException("Could not swap the interface.");
        if (!staging.renameTo(live)) throw new IOException("Could not install the updated interface.");
        deleteTree(old);
        return true;
    }

    private static String remoteSha() throws IOException {
        HttpURLConnection conn = HttpFiles.open("https://api.github.com/repos/" + REPO + "/commits/main");
        conn.setRequestProperty("Accept", "application/vnd.github+json");
        try {
            int code = conn.getResponseCode();
            if (code != 200) throw new IOException("GitHub returned HTTP " + code + " for the latest commit.");
            try (InputStream in = conn.getInputStream()) {
                try {
                    return new JSONObject(readText(in)).getString("sha");
                } catch (org.json.JSONException error) {
                    throw new IOException("GitHub did not return a commit sha.", error);
                }
            }
        } finally {
            conn.disconnect();
        }
    }

    private static String read(File file) throws IOException {
        if (!file.isFile()) return "";
        try (InputStream in = new FileInputStream(file)) {
            return readText(in).trim();
        }
    }

    private static String readText(InputStream in) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        copy(in, out);
        return out.toString(StandardCharsets.UTF_8.name());
    }

    private static void write(File file, String text) throws IOException {
        try (FileOutputStream out = new FileOutputStream(file)) {
            out.write(text.getBytes(StandardCharsets.UTF_8));
        }
    }

    private static void copy(InputStream in, java.io.OutputStream out) throws IOException {
        byte[] buffer = new byte[8192];
        int read;
        while ((read = in.read(buffer)) >= 0) out.write(buffer, 0, read);
    }

    private static void deleteTree(File file) {
        if (file == null || !file.exists()) return;
        File[] children = file.listFiles();
        if (children != null) {
            for (File child : children) deleteTree(child);
        }
        file.delete();
    }
}
