package com.goliath.commandcenter;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.os.Build;
import android.os.StatFs;

import androidx.core.content.ContextCompat;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.RandomAccessFile;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

final class Engine {
    static final String QWEN_URL = "https://huggingface.co/Hob-forge/Qwen3.5-4B-Instruct-GGUF/resolve/main/Qwen3.5-4B-Instruct-Q4_K_M.gguf";
    static final String SMALL_URL = "https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF/resolve/main/qwen2.5-0.5b-instruct-q4_k_m.gguf";

    interface Listener {
        void onChanged();
    }

    private final Context app;
    private final SharedPreferences prefs;
    private final ExecutorService work = Executors.newSingleThreadExecutor();
    private final CopyOnWriteArrayList<Listener> listeners = new CopyOnWriteArrayList<>();
    private final File logFile;

    private Process process;
    private volatile boolean cpuFallbackUsed;
    private volatile boolean failed;
    private volatile boolean busy;
    private volatile boolean updateReady;
    private volatile String status = "Checking this repository and the on-device model.";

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

    boolean updateReady() {
        return updateReady;
    }

    File webDir() {
        return RepoSync.webDir(app);
    }

    void bootstrap() {
        work.execute(() -> {
            try {
                RepoSync.ensureSeed(app);
                publish("Interface ready. Checking the repository for changes.");
                if (RepoSync.sync(app)) publish("Updated the interface from the repository.");
            } catch (IOException error) {
                publish("Using the installed interface. " + error.getMessage());
            }
            checkUpdate();
            File model = selectedModel();
            if (model == null) {
                publish("Download Qwen 3.5 4B, or choose a GGUF file. This app runs the model itself.");
                return;
            }
            startProcess(model, false);
        });
    }

    void downloadQwen() {
        download(QWEN_URL, "qwen3.5-4b-q4.gguf", 3_200_000_000L);
    }

    void downloadSmall() {
        download(SMALL_URL, "qwen2.5-0.5b-q4.gguf", 500_000_000L);
    }

    void importModel(Uri uri) {
        if (busy) return;
        busy = true;
        failed = false;
        ensureService();
        work.execute(() -> {
            try {
                publish("Copying the GGUF into Goliath.");
                File dest = new File(modelsDir(), "imported.gguf");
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
                            if ((done & 0x3ffffffL) < buffer.length) {
                                publish("Copying the GGUF… " + (done / (1024 * 1024)) + " MB");
                            }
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

    void installUpdate(android.app.Activity activity) {
        work.execute(() -> {
            try {
                publish("Downloading the updated app.");
                File dir = new File(app.getCacheDir(), "updates");
                if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("Could not store the update.");
                File apk = new File(dir, "goliath.apk");
                HttpFiles.download(
                        "https://github.com/machine10101-vibes/Goliath/releases/download/android/goliath.apk",
                        apk,
                        (done, total) -> {
                            if (total > 0) publish("Downloading the app update… " + (done * 100 / total) + "%");
                        });
                activity.runOnUiThread(() -> AppInstaller.install(activity, apk));
                publish("Confirm the Android install prompt to finish the update.");
            } catch (IOException error) {
                publish("Could not download the app update. " + error.getMessage());
            }
        });
    }

    private void download(String url, String name, long minimumBytes) {
        if (busy) return;
        File dir = modelsDir();
        long free = new StatFs(dir.getAbsolutePath()).getAvailableBytes();
        if (free < minimumBytes) {
            publish("This phone needs about " + (minimumBytes / (1024 * 1024)) + " MB free for that model.");
            return;
        }
        busy = true;
        failed = false;
        ensureService();
        work.execute(() -> {
            File dest = new File(dir, name);
            try {
                publish("Downloading " + name + ".");
                HttpFiles.download(url, dest, (done, total) -> {
                    if (total > 0) publish("Downloading " + name + "… " + (done * 100 / total) + "%");
                    else publish("Downloading " + name + "… " + (done / (1024 * 1024)) + " MB");
                });
                prefs.edit().putString("model_path", dest.getAbsolutePath()).apply();
                busy = false;
                startProcess(dest, false);
            } catch (IOException error) {
                busy = false;
                failed = true;
                dest.delete();
                publish("Download failed. " + error.getMessage());
            }
        });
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
        publish(cpu ? "Starting the model on the CPU." : "Loading " + model.getName() + " on this phone.");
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
            long deadline = System.currentTimeMillis() + 300_000L;
            while (System.currentTimeMillis() < deadline) {
                if (!started.isAlive()) break;
                if (modelsUp()) {
                    publish("On-device model is ready. Tap Find models on this device.");
                    return;
                }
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

    private void checkUpdate() {
        HttpURLConnection conn = null;
        try {
            conn = HttpFiles.open("https://github.com/machine10101-vibes/Goliath/releases/download/android/version.json");
            if (conn.getResponseCode() != 200) return;
            String body;
            try (InputStream in = conn.getInputStream()) {
                java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
                byte[] buffer = new byte[1024];
                int read;
                while ((read = in.read(buffer)) >= 0) out.write(buffer, 0, read);
                body = out.toString("UTF-8");
            }
            int remote = new org.json.JSONObject(body).getInt("versionCode");
            PackageInfo info = app.getPackageManager().getPackageInfo(app.getPackageName(), 0);
            long local = Build.VERSION.SDK_INT >= 28 ? info.getLongVersionCode() : info.versionCode;
            if (remote > local) {
                updateReady = true;
                publish(status + " An app update is ready.");
            }
        } catch (Exception ignored) {
            /* The first release may not exist yet. The interface still updates from main. */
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

    private File modelsDir() {
        File external = app.getExternalFilesDir(null);
        File base = external != null ? external : app.getFilesDir();
        File dir = new File(base, "models");
        if (!dir.isDirectory() && !dir.mkdirs()) {
            throw new IllegalStateException("Could not create " + dir);
        }
        return dir;
    }

    private void publish(String text) {
        status = text;
        for (Listener listener : listeners) listener.onChanged();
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
