package com.goliath.commandcenter;

import android.app.Activity;
import android.app.DownloadManager;

import androidx.appcompat.app.AlertDialog;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.StatFs;
import android.os.SystemClock;

import androidx.core.content.ContextCompat;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.RandomAccessFile;
import java.lang.ref.WeakReference;
import java.net.HttpURLConnection;
import java.net.URL;

import org.json.JSONObject;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

final class Engine {
    static final String QWEN_URL = "https://huggingface.co/Hob-forge/Qwen3.5-4B-Instruct-GGUF/resolve/main/Qwen3.5-4B-Instruct-Q4_K_M.gguf";
    private static final String APK_URL = "https://machine10101-vibes.github.io/Goliath/goliath.apk";
    private static final String VERSION_URL = "https://github.com/machine10101-vibes/Goliath/releases/download/android/version.json";
    private static final long UPDATE_INTERVAL_MS = 30L * 60L * 1000L;

    interface Listener {
        void onChanged();
    }

    private final Context app;
    private final SharedPreferences prefs;
    private final ExecutorService work = Executors.newSingleThreadExecutor();
    private final ExecutorService updates = Executors.newSingleThreadExecutor();
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final CopyOnWriteArrayList<Listener> listeners = new CopyOnWriteArrayList<>();
    private final File logFile;
    private volatile WeakReference<Activity> foreground = new WeakReference<>(null);
    private final Runnable updateLater = () -> {
        Activity activity = foreground.get();
        if (activity != null && !activity.isFinishing()) watchUpdates(activity);
    };

    private Process process;
    private volatile boolean cpuFallbackUsed;
    private volatile boolean failed;
    private volatile boolean busy;
    private volatile boolean updateCheckRunning;
    private volatile boolean installOffered;
    private volatile boolean awaitingInstallPermission;
    private volatile boolean updateDeclined;
    private AlertDialog updateDialog;
    private volatile int promptedVersion;
    private volatile File pendingApk;
    private volatile long modelDownloadId = -1;
    private volatile long apkDownloadId = -1;
    private volatile boolean ticking;
    private volatile long lastReport;
    private volatile String phase = "idle";
    private volatile int percent = -1;
    private volatile long progressDone;
    private volatile long progressTotal;
    private volatile String progressTitle = "";
    private volatile String status = "Checking this repository and the on-device model.";
    private final Runnable tick = this::onTick;

    Engine(Context context) {
        app = context.getApplicationContext();
        prefs = app.getSharedPreferences("goliath", Context.MODE_PRIVATE);
        logFile = new File(app.getFilesDir(), "engine.log");
    }

    void addListener(Listener listener) {
        listeners.add(listener);
        listener.onChanged();
    }

    void removeListener(Listener listener) {
        listeners.remove(listener);
    }

    String statusText() {
        return status;
    }

    boolean failed() {
        return failed;
    }

    File webDir() {
        return RepoSync.webDir(app);
    }

    void bootstrap() {
        work.execute(() -> {
            File model = selectedModel();
            if (model == null) {
                publish("Download Qwen 3.5 4B, or choose a GGUF file. This app runs the model itself.");
                return;
            }
            startProcess(model, false);
        });
    }

    /** Refreshes the interface from main and installs a newer APK as soon as one is published. */
    void watchUpdates(Activity activity) {
        foreground = new WeakReference<>(activity);
        handler.removeCallbacks(updateLater);
        handler.postDelayed(updateLater, UPDATE_INTERVAL_MS);
        if (awaitingInstallPermission && pendingApk != null && pendingApk.isFile()) {
            if (Build.VERSION.SDK_INT < 26 || activity.getPackageManager().canRequestPackageInstalls()) {
                offerInstall(activity);
            }
            return;
        }
        if (modelDownloadId < 0) modelDownloadId = prefs.getLong("model_download_id", -1);
        if (apkDownloadId < 0) apkDownloadId = prefs.getLong("apk_download_id", -1);
        if (modelDownloadId >= 0 || apkDownloadId >= 0) scheduleTick();
        if (updateCheckRunning) return;
        updateCheckRunning = true;
        updates.execute(() -> {
            android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_BACKGROUND);
            try {
                try {
                    if (RepoSync.sync(app)) publish("Updated the interface from the repository.");
                } catch (IOException ignored) {
                    /* Keep the interface already on the phone. */
                }
                ReleaseInfo remote = remoteRelease();
                if (remote.code <= localVersion()) return;
                if (apkDownloadId >= 0) return;
                File ready = pendingApk;
                Activity current = foreground.get();
                if (current == null || current.isFinishing()) return;
                if (ready != null && ready.isFile() && ready.length() > 1_000_000L) {
                    promptedVersion = remote.code;
                    current.runOnUiThread(() -> offerInstall(current));
                    return;
                }
                askToUpdate(current, remote);
            } catch (Exception error) {
                String detail = error.getMessage();
                publish("Could not download the app update." + (detail == null || detail.isEmpty() ? "" : " " + detail));
            } finally {
                updateCheckRunning = false;
            }
        });
    }

    void downloadQwen() {
        downloadModel(QWEN_URL, "qwen3.5-4b-q4.gguf", "Qwen 3.5 4B", 2_783_447_104L);
    }

    void downloadModel(String url, String file, String title, long bytes) {
        if (modelDownloadId < 0) modelDownloadId = prefs.getLong("model_download_id", -1);
        if (modelDownloadId >= 0) {
            DownloadManager manager = (DownloadManager) app.getSystemService(Context.DOWNLOAD_SERVICE);
            if (manager != null && stillRunning(manager, modelDownloadId)) {
                report("download", "Already downloading " + downloadTitle() + ". Wait for it to finish, then download the next model.", percent, progressDone, progressTotal, downloadTitle());
                scheduleTick();
                return;
            }
            /* The last download was cancelled or vanished without a final status: forget it so new downloads can start. */
            if (manager != null) {
                try {
                    manager.remove(modelDownloadId);
                } catch (RuntimeException ignored) {
                    /* Already gone. */
                }
            }
            clearDownload(true);
            busy = false;
        }
        if (busy) {
            report("error", "Goliath is still copying a model. Try again when it finishes.", -1, 0, 0, cleanTitle(title));
            return;
        }
        if (!allowedModelUrl(url)) {
            publish("That download address is not a Hugging Face model file.");
            return;
        }
        String name = safeGgufName(file);
        String label = cleanTitle(title);
        if (name == null) {
            publish("That model file name is not a GGUF.");
            return;
        }
        File existing = new File(modelsDir(), name);
        if (bytes > 0 && existing.isFile() && existing.length() + 4096 >= bytes) {
            useModel(name);
            return;
        }
        long need = (bytes > 0 ? bytes : 1_200_000_000L) + 200_000_000L;
        long free = new StatFs(modelsDir().getAbsolutePath()).getAvailableBytes();
        if (free < need) {
            report("error", "Not enough space for " + label + ". It needs about " + gb(need) + " free and this phone has " + gb(free) + ". Remove a model or free up storage, then try again.", -1, 0, 0, label);
            return;
        }
        busy = true;
        failed = false;
        ensureService();
        prefs.edit().putString("model_download_title", label).putString("model_download_file", name).apply();
        enqueue(url, "models/" + name, label, "application/octet-stream", true);
    }

    void downloadApk(String url) {
        if (url == null || url.isEmpty()) return;
        enqueue(url, "updates/goliath.apk", "Goliath update", "application/vnd.android.package-archive", false);
    }

    void importModel(Uri uri) {
        if (busy) return;
        busy = true;
        failed = false;
        ensureService();
        work.execute(() -> {
            try {
                android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_BACKGROUND);
                String imported = importName(uri);
                report("loading", "Copying the GGUF onto this phone.", -1, 0, 0, imported);
                File dest = new File(modelsDir(), imported);
                try (InputStream in = app.getContentResolver().openInputStream(uri)) {
                    if (in == null) throw new IOException("The file could not be opened.");
                    byte[] magic = new byte[4];
                    int got = in.read(magic);
                    if (got < 4 || magic[0] != 'G' || magic[1] != 'G' || magic[2] != 'U' || magic[3] != 'F') {
                        throw new IOException("That file is not a GGUF model.");
                    }
                    try (FileOutputStream out = new FileOutputStream(dest)) {
                        out.write(magic);
                        byte[] buffer = new byte[1024 * 256];
                        int read;
                        long done = 4;
                        while ((read = in.read(buffer)) >= 0) {
                            out.write(buffer, 0, read);
                            done += read;
                            report("loading", "Copying the GGUF… " + (done / (1024 * 1024)) + " MB", -1, done, 0, dest.getName());
                        }
                    }
                }
                prefs.edit().putString("model_path", dest.getAbsolutePath()).apply();
                busy = false;
                startProcess(dest, false);
            } catch (IOException | SecurityException error) {
                busy = false;
                failed = true;
                publish(error.getMessage() == null ? "Could not copy that model." : error.getMessage());
            }
        });
    }

    void retry() {
        File model = selectedModel();
        if (model == null) {
            publish("Download a model or choose a GGUF file first.");
            return;
        }
        cpuFallbackUsed = false;
        work.execute(() -> startProcess(model, false));
    }

    void stop() {
        work.execute(() -> {
            stopProcess();
            failed = false;
            publish("On-device model stopped.");
        });
    }

    private void offerInstall(Activity activity) {
        if (activity.isFinishing()) return;
        File apk = pendingApk;
        if (apk == null || !apk.isFile()) return;
        boolean started = AppInstaller.install(activity, apk);
        awaitingInstallPermission = !started;
        if (started) {
            installOffered = true;
            publish("Confirm the install prompt to update Goliath.");
        } else {
            publish("Allow installs for Goliath. The update continues when you come back.");
        }
    }

    private File updateFile() throws IOException {
        File dir = new File(app.getCacheDir(), "updates");
        if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("Could not store the update.");
        return new File(dir, "goliath.apk");
    }

    private void askToUpdate(Activity activity, ReleaseInfo release) {
        activity.runOnUiThread(() -> {
            if (activity.isFinishing() || updateDeclined) return;
            if (updateDialog != null && updateDialog.isShowing()) return;
            report("update", "A Goliath update is available.", 0, 0, 0, "App update");
            String name = release.name == null || release.name.isEmpty() ? "A newer Goliath" : "Goliath " + release.name;
            updateDialog = new AlertDialog.Builder(activity)
                    .setTitle("Update Goliath")
                    .setMessage(name + " is ready. Download and install it?")
                    .setPositiveButton("Download", (dialog, which) -> {
                        promptedVersion = release.code;
                        enqueue(APK_URL + "?v=" + release.code, "updates/goliath.apk", "Goliath update", "application/vnd.android.package-archive", false);
                    })
                    .setNegativeButton("Not now", (dialog, which) -> updateDeclined = true)
                    .setOnCancelListener(dialog -> updateDeclined = true)
                    .show();
        });
    }

    private static final class ReleaseInfo {
        final int code;
        final String name;

        ReleaseInfo(int code, String name) {
            this.code = code;
            this.name = name;
        }
    }

    private ReleaseInfo remoteRelease() throws IOException {
        HttpURLConnection conn = HttpFiles.open(VERSION_URL);
        conn.setUseCaches(false);
        try {
            if (conn.getResponseCode() != 200) return new ReleaseInfo(-1, "");
            String body;
            try (InputStream in = conn.getInputStream()) {
                java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
                byte[] buffer = new byte[1024];
                int read;
                while ((read = in.read(buffer)) >= 0) out.write(buffer, 0, read);
                body = out.toString("UTF-8");
            }
            org.json.JSONObject json = new org.json.JSONObject(body);
            return new ReleaseInfo(json.getInt("versionCode"), json.optString("versionName", ""));
        } catch (org.json.JSONException error) {
            return new ReleaseInfo(-1, "");
        } finally {
            conn.disconnect();
        }
    }

    private long localVersion() {
        try {
            PackageInfo info = app.getPackageManager().getPackageInfo(app.getPackageName(), 0);
            return Build.VERSION.SDK_INT >= 28 ? info.getLongVersionCode() : info.versionCode;
        } catch (Exception error) {
            return Long.MAX_VALUE;
        }
    }

    private void startProcess(File model, boolean cpu) {
        stopProcess();
        failed = false;
        ensureService();
        File binary = new File(app.getApplicationInfo().nativeLibraryDir, "libllama-server.so");
        if (!binary.canExecute()) {
            failed = true;
            publish("The on-device engine is not in this install.");
            return;
        }
        String loadTitle = model.getName();
        report(cpu ? "loading" : "loading",
                cpu ? "Starting the model on the CPU." : "Loading " + loadTitle + " from this phone.",
                -1, 0, 0, loadTitle);
        try {
            if (logFile.exists() && !logFile.delete()) logFile.deleteOnExit();
            List<String> cmd = new ArrayList<>();
            cmd.add(binary.getAbsolutePath());
            cmd.add("--model");
            cmd.add(model.getAbsolutePath());
            cmd.add("--host");
            cmd.add("127.0.0.1");
            cmd.add("--port");
            cmd.add("8080");
            cmd.add("--ctx-size");
            cmd.add("8192");
            cmd.add("--n-gpu-layers");
            cmd.add(cpu ? "0" : "auto");
            cmd.add("--jinja");
            cmd.add("--reasoning");
            cmd.add("off");
            /* Qwen 3.5 still thinks when --reasoning off is ignored. Budget 0 closes that block immediately. */
            cmd.add("--reasoning-budget");
            cmd.add("0");
            cmd.add("--no-webui");
            cmd.add("--cors-origins");
            cmd.add("https://appassets.androidplatform.net");
            ProcessBuilder builder = new ProcessBuilder(cmd);
            String libs = app.getApplicationInfo().nativeLibraryDir;
            builder.environment().put("LD_LIBRARY_PATH", libs + ":/vendor/lib64:/vendor/lib64/egl:/system/vendor/lib64");
            builder.environment().put("ADSP_LIBRARY_PATH", libs + ";/vendor/lib/rfsa/adsp");
            builder.directory(model.getParentFile());
            builder.redirectErrorStream(true);
            builder.redirectOutput(ProcessBuilder.Redirect.appendTo(logFile));
            Process started = builder.start();
            synchronized (this) {
                process = started;
            }
            long startedAt = System.currentTimeMillis();
            long deadline = startedAt + 300_000L;
            while (System.currentTimeMillis() < deadline) {
                if (!started.isAlive()) break;
                if (modelsUp()) {
                    report("ready", "On-device model is ready.", 100, 1, 1, loadTitle);
                    return;
                }
                long seconds = (System.currentTimeMillis() - startedAt) / 1000L;
                report("loading", "Loading " + loadTitle + " from this phone… " + seconds + "s", -1, seconds, 0, loadTitle);
                try {
                    Thread.sleep(1000);
                } catch (InterruptedException interrupted) {
                    Thread.currentThread().interrupt();
                    return;
                }
            }
            String tail = tail(logFile);
            if (!cpu && !cpuFallbackUsed && (tail.contains("OpenCL") || tail.contains("ggml_backend"))) {
                cpuFallbackUsed = true;
                publish("GPU start failed. Trying the CPU.");
                startProcess(model, true);
                return;
            }
            failed = true;
            stopProcess();
            publish(tail.isEmpty() ? "The on-device engine stopped before it listed the model." : tail);
        } catch (IOException error) {
            failed = true;
            publish(error.getMessage() == null ? "Could not start the on-device engine." : error.getMessage());
        }
    }

    private void stopProcess() {
        Process current;
        synchronized (this) {
            current = process;
            process = null;
        }
        if (current != null) {
            current.destroy();
            try {
                current.waitFor(2, java.util.concurrent.TimeUnit.SECONDS);
            } catch (InterruptedException interrupted) {
                Thread.currentThread().interrupt();
            }
        }
    }

    private boolean modelsUp() {
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL("http://127.0.0.1:8080/v1/models").openConnection();
            conn.setConnectTimeout(800);
            conn.setReadTimeout(2000);
            return conn.getResponseCode() == 200;
        } catch (IOException error) {
            return false;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private void ensureService() {
        try {
            ContextCompat.startForegroundService(app, new Intent(app, EngineService.class));
        } catch (RuntimeException error) {
            publish("Could not keep the engine running. " + error.getMessage());
        }
    }

    private File selectedModel() {
        String path = prefs.getString("model_path", "");
        if (path != null && !path.isEmpty()) {
            File chosen = new File(path);
            if (chosen.isFile() && chosen.length() > 0) return chosen;
        }
        File[] files = modelsDir().listFiles((dir, name) -> name.endsWith(".gguf"));
        if (files == null || files.length == 0) return null;
        File best = files[0];
        for (File file : files) {
            if (file.length() > best.length()) best = file;
        }
        return best;
    }

    void useModel(String file) {
        File dest = modelFile(file);
        if (dest == null || !dest.isFile() || dest.length() == 0) {
            publish("That model is not on this phone.");
            return;
        }
        if (modelDownloadId >= 0) {
            publish("Wait for the download to finish.");
            return;
        }
        prefs.edit().putString("model_path", dest.getAbsolutePath()).apply();
        cpuFallbackUsed = false;
        failed = false;
        work.execute(() -> startProcess(dest, false));
    }

    void removeModel(String file) {
        File dest = modelFile(file);
        if (dest == null || !dest.isFile()) {
            publish("That model is not on this phone.");
            return;
        }
        if (modelDownloadId >= 0 && downloadFile().equals(dest.getName())) {
            publish("That model is still downloading.");
            return;
        }
        File active = selectedModel();
        boolean current = active != null && active.getAbsolutePath().equals(dest.getAbsolutePath());
        work.execute(() -> {
            if (current) stopProcess();
            if (!dest.delete()) {
                failed = true;
                publish("Could not remove " + dest.getName() + ".");
                return;
            }
            if (current) prefs.edit().remove("model_path").apply();
            failed = false;
            publish("Removed " + dest.getName() + ".");
        });
    }

    String listModels() {
        org.json.JSONArray array = new org.json.JSONArray();
        try {
            File active = selectedModel();
            File[] files = modelsDir().listFiles((dir, name) -> name.endsWith(".gguf"));
            if (files != null) {
                java.util.Arrays.sort(files, (left, right) -> left.getName().compareToIgnoreCase(right.getName()));
                for (File file : files) {
                    if (!file.isFile() || file.length() == 0) continue;
                    org.json.JSONObject item = new org.json.JSONObject();
                    item.put("file", file.getName());
                    item.put("bytes", file.length());
                    item.put("active", active != null && active.getAbsolutePath().equals(file.getAbsolutePath()));
                    array.put(item);
                }
            }
        } catch (org.json.JSONException | IllegalStateException error) {
            return "[]";
        }
        return array.toString();
    }

    static boolean allowedModelUrl(String url) {
        if (url == null || url.length() > 400) return false;
        return url.startsWith("https://huggingface.co/")
                && url.contains("/resolve/main/")
                && url.endsWith(".gguf")
                && !url.contains("..")
                && !url.contains("?")
                && !url.contains("#")
                && !url.contains("\\");
    }

    static String safeGgufName(String file) {
        if (file == null) return null;
        String name = file.replace('\\', '/');
        int slash = name.lastIndexOf('/');
        if (slash >= 0) name = name.substring(slash + 1);
        if (name.contains("..") || !name.matches("[A-Za-z0-9][A-Za-z0-9._-]{0,120}\\.gguf")) return null;
        return name;
    }

    private File modelFile(String file) {
        String name = safeGgufName(file);
        if (name == null) return null;
        File dest = new File(modelsDir(), name);
        try {
            String dir = modelsDir().getCanonicalPath();
            String path = dest.getCanonicalPath();
            if (!path.startsWith(dir + File.separator)) return null;
        } catch (IOException error) {
            return null;
        }
        return dest;
    }

    private String downloadTitle() {
        String title = prefs.getString("model_download_title", "Model");
        return title == null || title.isEmpty() ? "Model" : title;
    }

    private String downloadFile() {
        String safe = safeGgufName(prefs.getString("model_download_file", ""));
        return safe == null ? "model.gguf" : safe;
    }

    private static String gb(long bytes) {
        return String.format(java.util.Locale.US, "%.1f GB", bytes / 1e9);
    }

    private static String cleanTitle(String title) {
        if (title == null) return "Model";
        String label = title.trim();
        if (label.isEmpty() || label.length() > 80) return "Model";
        return label;
    }

    private String importName(Uri uri) {
        String display = null;
        try (Cursor cursor = app.getContentResolver().query(uri, new String[]{android.provider.OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) display = cursor.getString(0);
        } catch (RuntimeException ignored) {
            display = null;
        }
        String safe = safeGgufName(display);
        if (safe == null) safe = safeGgufName(uri.getLastPathSegment());
        return safe == null ? "local-model.gguf" : safe;
    }

    private File modelsDir() {
        File external = app.getExternalFilesDir(null);
        File base = external != null ? external : app.getFilesDir();
        File dir = new File(base, "models");
        if (!dir.isDirectory() && !dir.mkdirs()) {
            throw new IllegalStateException("Could not create " + dir);
        }
        return dir;
    }

    String snapshot() {
        try {
            JSONObject object = new JSONObject();
            object.put("phase", phase);
            object.put("detail", status);
            object.put("percent", percent);
            object.put("done", progressDone);
            object.put("total", progressTotal);
            object.put("title", progressTitle);
            return object.toString();
        } catch (org.json.JSONException error) {
            return "{\"phase\":\"idle\",\"detail\":\"\",\"percent\":-1,\"done\":0,\"total\":0,\"title\":\"\"}";
        }
    }

    private void publish(String text) {
        String next = failed ? "error"
                : text.startsWith("Loading ") || text.startsWith("Copying ") ? "loading"
                : text.startsWith("Downloading ") ? (text.contains("update") ? "update" : "download")
                : text.contains("ready") ? "ready"
                : text.startsWith("Download failed") || text.startsWith("Could not") ? "error"
                : "idle";
        report(next, text, "ready".equals(next) ? 100 : -1, 0, 0, progressTitle);
    }

    private void report(String nextPhase, String text, int nextPercent, long done, long total, String title) {
        long now = SystemClock.uptimeMillis();
        boolean important = !nextPhase.equals(phase) || "ready".equals(nextPhase) || "error".equals(nextPhase);
        if (!important && text.equals(status) && now - lastReport < 400) return;
        if (!important && now - lastReport < 400) return;
        lastReport = now;
        phase = nextPhase;
        percent = nextPercent;
        progressDone = done;
        progressTotal = total;
        if (title != null && !title.isEmpty()) progressTitle = title;
        status = text;
        for (Listener listener : listeners) listener.onChanged();
    }

    private void enqueue(String url, String subPath, String title, String mime, boolean model) {
        DownloadManager manager = (DownloadManager) app.getSystemService(Context.DOWNLOAD_SERVICE);
        if (manager == null) {
            busy = false;
            failed = true;
            report("error", "Downloads are unavailable on this phone.", -1, 0, 0, title);
            return;
        }
        long previous = model ? modelDownloadId : apkDownloadId;
        if (previous < 0) previous = prefs.getLong(model ? "model_download_id" : "apk_download_id", -1);
        if (previous >= 0 && stillRunning(manager, previous)) {
            if (model) modelDownloadId = previous;
            else apkDownloadId = previous;
            scheduleTick();
            return;
        }
        if (previous >= 0) manager.remove(previous);
        File dest = new File(app.getExternalFilesDir(null), subPath);
        File parent = dest.getParentFile();
        if (parent != null && !parent.isDirectory() && !parent.mkdirs()) {
            busy = false;
            report("error", "Could not store " + title + ".", -1, 0, 0, title);
            return;
        }
        if (dest.exists() && !dest.delete()) dest.deleteOnExit();
        DownloadManager.Request request = new DownloadManager.Request(Uri.parse(url));
        request.setTitle(title);
        request.setDescription("Goliath");
        request.setMimeType(mime);
        request.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE);
        request.setAllowedOverMetered(true);
        request.setAllowedOverRoaming(true);
        request.setDestinationInExternalFilesDir(app, null, subPath);
        long id;
        try {
            id = manager.enqueue(request);
        } catch (RuntimeException error) {
            busy = false;
            report("error", "Could not start downloading " + title + ". " + (error.getMessage() == null ? "" : error.getMessage()), -1, 0, 0, title);
            return;
        }
        if (model) {
            modelDownloadId = id;
            prefs.edit().putLong("model_download_id", id).apply();
        } else {
            apkDownloadId = id;
            prefs.edit().putLong("apk_download_id", id).apply();
        }
        report(model ? "download" : "update", "Downloading " + title + "…", 0, 0, 0, title);
        scheduleTick();
    }

    private boolean stillRunning(DownloadManager manager, long id) {
        try (Cursor cursor = manager.query(new DownloadManager.Query().setFilterById(id))) {
            if (cursor == null || !cursor.moveToFirst()) {
                /* Cancelled from the notification, or cleared by the system. */
                clearDownload(model);
                if (model) {
                    busy = false;
                    report("error", "The " + downloadTitle() + " download was cancelled. Tap Download to start it again.", -1, 0, 0, downloadTitle());
                }
                return false;
            }
            int state = cursor.getInt(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS));
            return state == DownloadManager.STATUS_PENDING
                    || state == DownloadManager.STATUS_RUNNING
                    || state == DownloadManager.STATUS_PAUSED;
        } catch (RuntimeException error) {
            return false;
        }
    }

    private void scheduleTick() {
        if (ticking) return;
        ticking = true;
        handler.post(tick);
    }

    private void onTick() {
        boolean more = false;
        more |= poll(modelDownloadId, true);
        more |= poll(apkDownloadId, false);
        if (more) handler.postDelayed(tick, 500);
        else ticking = false;
    }

    private boolean poll(long id, boolean model) {
        if (id < 0) return false;
        DownloadManager manager = (DownloadManager) app.getSystemService(Context.DOWNLOAD_SERVICE);
        if (manager == null) return false;
        try (Cursor cursor = manager.query(new DownloadManager.Query().setFilterById(id))) {
            if (cursor == null || !cursor.moveToFirst()) {
                /* Cancelled from the notification, or cleared by the system. */
                clearDownload(model);
                if (model) {
                    busy = false;
                    report("error", "The " + downloadTitle() + " download was cancelled. Tap Download to start it again.", -1, 0, 0, downloadTitle());
                }
                return false;
            }
            int state = cursor.getInt(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS));
            long done = cursor.getLong(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR));
            long total = cursor.getLong(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_TOTAL_SIZE_BYTES));
            int pct = total > 0 ? (int) Math.min(100, done * 100 / total) : -1;
            String title = model ? downloadTitle() : "App update";
            if (state == DownloadManager.STATUS_PENDING
                    || state == DownloadManager.STATUS_RUNNING
                    || state == DownloadManager.STATUS_PAUSED) {
                String text = pct >= 0
                        ? "Downloading " + title + "… " + pct + "%"
                        : "Downloading " + title + "… " + (done / (1024 * 1024)) + " MB";
                report(model ? "download" : "update", text, pct, done, total, title);
                return true;
            }
            clearDownload(model);
            if (state == DownloadManager.STATUS_SUCCESSFUL) {
                File file = localFile(cursor, new File(app.getExternalFilesDir(null), model
                        ? "models/" + downloadFile() : "updates/goliath.apk"));
                if (model) {
                    busy = false;
                    prefs.edit().putString("model_path", file.getAbsolutePath()).apply();
                    report("loading", "Download finished. Loading " + file.getName() + " from this phone.", -1, done, total, title);
                    work.execute(() -> startProcess(file, false));
                } else {
                    pendingApk = file;
                    Activity current = foreground.get();
                    if (current != null && !current.isFinishing()) offerInstall(current);
                }
                return false;
            }
            busy = false;
            failed = model;
            int reasonIndex = cursor.getColumnIndex(DownloadManager.COLUMN_REASON);
            int reason = reasonIndex >= 0 ? cursor.getInt(reasonIndex) : 0;
            String why = reason == DownloadManager.ERROR_INSUFFICIENT_SPACE
                    ? "Download failed: this phone ran out of storage. Free up space or remove a model, then try again."
                    : reason == DownloadManager.ERROR_FILE_ERROR || reason == DownloadManager.ERROR_DEVICE_NOT_FOUND
                    ? "Download failed: the phone could not save the file. Free up storage, then try again."
                    : "Download failed. Check the connection and try again.";
            report("error", why, -1, done, total, title);
            return false;
        } catch (RuntimeException error) {
            /* Never leave a dead download blocking new ones. */
            clearDownload(model);
            if (model) busy = false;
            return false;
        }
    }

    private void clearDownload(boolean model) {
        if (model) {
            modelDownloadId = -1;
            prefs.edit().remove("model_download_id").apply();
        } else {
            apkDownloadId = -1;
            prefs.edit().remove("apk_download_id").apply();
        }
    }

    private File localFile(Cursor cursor, File fallback) {
        int uriIndex = cursor.getColumnIndex(DownloadManager.COLUMN_LOCAL_URI);
        if (uriIndex >= 0) {
            String value = cursor.getString(uriIndex);
            if (value != null && value.startsWith("file:")) {
                String path = Uri.parse(value).getPath();
                if (path != null) return new File(path);
            }
        }
        int pathIndex = cursor.getColumnIndex(DownloadManager.COLUMN_LOCAL_FILENAME);
        if (pathIndex >= 0) {
            String path = cursor.getString(pathIndex);
            if (path != null && !path.isEmpty()) return new File(path);
        }
        return fallback;
    }

    private static String tail(File file) {
        if (!file.isFile() || file.length() == 0) return "";
        try (RandomAccessFile raf = new RandomAccessFile(file, "r")) {
            long start = Math.max(0, file.length() - 500);
            raf.seek(start);
            byte[] data = new byte[(int) (file.length() - start)];
            raf.readFully(data);
            String text = new String(data, java.nio.charset.StandardCharsets.UTF_8).trim();
            int line = text.lastIndexOf('\n');
            return line >= 0 ? text.substring(line + 1).trim() : text;
        } catch (IOException error) {
            return "";
        }
    }
}
