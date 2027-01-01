package com.goliath.commandcenter;

import android.Manifest;
import android.annotation.SuppressLint;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.view.View;
import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.widget.Button;
import android.widget.TextView;

import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.webkit.WebViewAssetLoader;

import org.json.JSONObject;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Locale;

public final class MainActivity extends AppCompatActivity implements Engine.Listener {
    private Engine engine;
    private WebView webView;
    private View engineBar;
    private TextView statusView;
    private Button retry;
    private boolean pageLoaded;
    private boolean started;
    private boolean dashboardReady;
    private int pageGeneration;
    private String seenStatus = "";

    private final ActivityResultLauncher<String[]> picker = registerForActivityResult(
            new ActivityResultContracts.OpenDocument(),
            this::onModelPicked);
    private final ActivityResultLauncher<String> microphonePermission = registerForActivityResult(
            new ActivityResultContracts.RequestPermission(),
            this::onMicrophoneResult);
    private PermissionRequest pendingWebAudio;
    private SpeechRecognizer speech;
    private boolean requestingMicrophone;
    private boolean notifyPageOnMicResult;
    private boolean startAfterGrant;
    private boolean suppressVoiceError;
    private TextToSpeech tts;
    private boolean ttsReady;
    private final ArrayDeque<SpeechRequest> pendingSpeech = new ArrayDeque<>();

    private static final class SpeechRequest {
        final String text;
        final float pitch;
        final float rate;
        final boolean flush;
        final String id;

        SpeechRequest(String text, float pitch, float rate, boolean flush, String id) {
            this.text = text;
            this.pitch = pitch;
            this.rate = rate;
            this.flush = flush;
            this.id = id;
        }
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_main);
        View root = findViewById(R.id.root);
        ViewCompat.setOnApplyWindowInsetsListener(root, (view, windowInsets) -> {
            Insets bars = windowInsets.getInsets(WindowInsetsCompat.Type.systemBars());
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            return WindowInsetsCompat.CONSUMED;
        });
        engine = ((GoliathApp) getApplication()).engine();
        engineBar = findViewById(R.id.engine_bar);
        statusView = findViewById(R.id.engine_status);
        retry = findViewById(R.id.retry_engine);
        webView = findViewById(R.id.dashboard);
        retry.setOnClickListener(v -> engine.retry());
        if (Build.VERSION.SDK_INT >= 33) {
            ActivityCompat.requestPermissions(this, new String[]{Manifest.permission.POST_NOTIFICATIONS}, 1);
        }
        configureWebView();
        try {
            RepoSync.ensureSeed(this);
        } catch (Exception error) {
            statusView.setText(error.getMessage());
            engineBar.setVisibility(View.VISIBLE);
        }
        webView.addJavascriptInterface(new Bridge(), "GoliathNative");
        webView.loadUrl("https://appassets.androidplatform.net/www/index.html");
        engine.bootstrap();
    }

    @Override
    protected void onStart() {
        super.onStart();
        engine.addListener(this);
        started = true;
        if (dashboardReady) engine.watchUpdates(this);
    }

    @Override
    protected void onStop() {
        started = false;
        engine.removeListener(this);
        engine.leaveDashboard(this);
        super.onStop();
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) webView.goBack();
        else super.onBackPressed();
    }

    private long lastRender;

    @Override
    public void onChanged() {
        runOnUiThread(this::renderSoon);
    }

    private void renderSoon() {
        long now = android.os.SystemClock.uptimeMillis();
        if (now - lastRender < 250) {
            statusView.removeCallbacks(renderLater);
            statusView.postDelayed(renderLater, 250);
            return;
        }
        lastRender = now;
        render();
    }

    private final Runnable renderLater = () -> {
        lastRender = android.os.SystemClock.uptimeMillis();
        render();
    };

    private void render() {
        String text = engine.statusText();
        boolean trouble = engine.failed();
        statusView.setText(text);
        engineBar.setVisibility(trouble ? View.VISIBLE : View.GONE);
        retry.setVisibility(trouble ? View.VISIBLE : View.GONE);
        if (pageLoaded && text.startsWith("Updated the interface") && !text.equals(seenStatus)) {
            pageLoaded = false;
            webView.reload();
        }
        seenStatus = text;
        if (pageLoaded) {
            webView.evaluateJavascript("window.goliathApplyStatus&&window.goliathApplyStatus(" + engine.snapshot() + ")", null);
        }
    }

    private void lockUpdates(boolean signedOut) {
        pageGeneration++;
        dashboardReady = false;
        engine.lockUpdates(this, signedOut);
    }

    private final class Bridge {
        // No account identifiers, credentials or session tokens cross this bridge.
        @android.webkit.JavascriptInterface
        public void dashboardUnlocked(boolean unlocked) {
            runOnUiThread(() -> {
                if (isFinishing() || isDestroyed()) return;
                if (!unlocked) {
                    lockUpdates(true);
                    return;
                }
                if (!"https://appassets.androidplatform.net/www/index.html".equals(webView.getUrl())) return;
                int generation = pageGeneration;
                // Validate the top-level document, even if a frame invoked the bridge.
                webView.evaluateJavascript(
                        "!!(document.getElementById('app') && !document.getElementById('app').hidden"
                        + " && !document.body.classList.contains('locked'))", visible -> {
                    if (!"true".equals(visible) || generation != pageGeneration
                            || isFinishing() || isDestroyed() || dashboardReady) return;
                    dashboardReady = true;
                    engine.unlockUpdates(MainActivity.this);
                    if (started) engine.watchUpdates(MainActivity.this);
                });
            });
        }

        @android.webkit.JavascriptInterface
        public void downloadQwen() {
            engine.downloadQwen();
        }

        @android.webkit.JavascriptInterface
        public void downloadModel(String url, String file, String title, String bytes) {
            long size = 0;
            try {
                if (bytes != null && !bytes.isEmpty()) size = Long.parseLong(bytes);
            } catch (NumberFormatException ignored) {
                size = 0;
            }
            engine.downloadModel(url, file, title, size);
        }

        @android.webkit.JavascriptInterface
        public String listModels() {
            return engine.listModels();
        }

        @android.webkit.JavascriptInterface
        public void useModel(String file) {
            engine.useModel(file);
        }

        @android.webkit.JavascriptInterface
        public void removeModel(String file) {
            engine.removeModel(file);
        }

        @android.webkit.JavascriptInterface
        public void chooseModel() {
            runOnUiThread(() -> picker.launch(new String[]{"application/octet-stream", "*/*"}));
        }

        @android.webkit.JavascriptInterface
        public boolean hasMicrophone() {
            return ContextCompat.checkSelfPermission(MainActivity.this, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED;
        }

        @android.webkit.JavascriptInterface
        public void requestMicrophone() {
            runOnUiThread(() -> {
                if (hasMicrophone()) {
                    deliverVoicePermission(true);
                    return;
                }
                notifyPageOnMicResult = true;
                askForMicrophone();
            });
        }

        @android.webkit.JavascriptInterface
        public void startVoice() {
            runOnUiThread(MainActivity.this::startVoice);
        }

        @android.webkit.JavascriptInterface
        public void stopVoice() {
            runOnUiThread(MainActivity.this::stopVoice);
        }

        @android.webkit.JavascriptInterface
        public void speak(String text, String pitch, String rate, String flush, String utteranceId) {
            float spokenPitch = parseSpeechNumber(pitch, 1f);
            float spokenRate = parseSpeechNumber(rate, 1f);
            boolean replace = !"false".equals(flush);
            runOnUiThread(() -> speakAloud(text, spokenPitch, spokenRate, replace, utteranceId));
        }

        @android.webkit.JavascriptInterface
        public void stopSpeaking() {
            runOnUiThread(MainActivity.this::stopSpeaking);
        }
    }

    private void askForMicrophone() {
        if (requestingMicrophone) return;
        requestingMicrophone = true;
        microphonePermission.launch(Manifest.permission.RECORD_AUDIO);
    }

    private void onMicrophoneResult(Boolean granted) {
        requestingMicrophone = false;
        boolean allowed = Boolean.TRUE.equals(granted);
        if (pendingWebAudio != null) {
            PermissionRequest pending = pendingWebAudio;
            pendingWebAudio = null;
            if (allowed) pending.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
            else pending.deny();
        }
        android.content.SharedPreferences prefs = getSharedPreferences("goliath", MODE_PRIVATE);
        boolean askedBefore = prefs.getBoolean("mic_asked", false);
        prefs.edit().putBoolean("mic_asked", true).apply();
        if (!allowed && askedBefore && !shouldShowRequestPermissionRationale(Manifest.permission.RECORD_AUDIO)) {
            Intent settings = new Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
            settings.setData(Uri.fromParts("package", getPackageName(), null));
            startActivity(settings);
        }
        boolean startListening = startAfterGrant;
        startAfterGrant = false;
        if (notifyPageOnMicResult) {
            notifyPageOnMicResult = false;
            deliverVoicePermission(allowed);
        } else if (allowed && startListening) {
            startVoice();
        }
    }

    private void deliverVoicePermission(boolean allowed) {
        if (webView == null) return;
        webView.evaluateJavascript("window.goliathVoicePermission&&window.goliathVoicePermission(" + allowed + ")", null);
    }

    private void startVoice() {
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            startAfterGrant = true;
            askForMicrophone();
            return;
        }
        if (!SpeechRecognizer.isRecognitionAvailable(this)) {
            voiceError("Voice recognition is not available on this phone.");
            return;
        }
        try {
            if (speech == null) {
                speech = SpeechRecognizer.createSpeechRecognizer(this);
                speech.setRecognitionListener(voiceListener);
            }
            suppressVoiceError = false;
            Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, "en-US");
            intent.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, false);
            intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
            speech.startListening(intent);
        } catch (RuntimeException error) {
            voiceError("Speech recognition could not start. You can still type a command.");
        }
    }

    private void stopVoice() {
        suppressVoiceError = true;
        if (speech != null) speech.cancel();
    }

    private void voiceError(String message) {
        if (webView == null) return;
        webView.evaluateJavascript("window.goliathVoiceError&&window.goliathVoiceError(" + JSONObject.quote(message) + ")", null);
    }

    private void voiceResult(String text) {
        if (webView == null) return;
        webView.evaluateJavascript("window.goliathVoiceResult&&window.goliathVoiceResult(" + JSONObject.quote(text) + ")", null);
    }

    private final RecognitionListener voiceListener = new RecognitionListener() {
        @Override public void onReadyForSpeech(Bundle params) {}
        @Override public void onBeginningOfSpeech() {}
        @Override public void onRmsChanged(float rmsdB) {}
        @Override public void onBufferReceived(byte[] buffer) {}
        @Override public void onEndOfSpeech() {}
        @Override public void onPartialResults(Bundle partialResults) {}
        @Override public void onEvent(int eventType, Bundle params) {}

        @Override
        public void onResults(Bundle results) {
            if (suppressVoiceError) return;
            ArrayList<String> matches = results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
            String text = matches == null || matches.isEmpty() ? "" : matches.get(0);
            if (text == null || text.trim().isEmpty()) voiceError("No speech captured. Tap Voice to try again.");
            else voiceResult(text);
        }

        @Override
        public void onError(int error) {
            if (suppressVoiceError) return;
            String message;
            if (error == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS) {
                message = "Microphone access was denied. Allow the microphone for Goliath in system settings to use voice.";
            } else if (error == SpeechRecognizer.ERROR_AUDIO) {
                message = "No microphone is available. Check your device’s microphone settings.";
            } else if (error == SpeechRecognizer.ERROR_NO_MATCH) {
                message = "No speech detected. Tap Voice and try again.";
            } else if (error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT) {
                message = "Listening timed out. Tap Voice to try again.";
            } else if (error == SpeechRecognizer.ERROR_NETWORK || error == SpeechRecognizer.ERROR_NETWORK_TIMEOUT) {
                message = "Speech recognition could not reach its service. Try again or type your command.";
            } else if (error == SpeechRecognizer.ERROR_CLIENT) {
                return;
            } else {
                message = "Speech recognition ended. Tap Voice to try again.";
            }
            voiceError(message);
        }
    };

    private void speakAloud(String text, float pitch, float rate, boolean flush, String utteranceId) {
        String id = utteranceId == null ? "" : utteranceId;
        String spoken = text == null ? "" : text.trim();
        if (spoken.isEmpty()) {
            tellPage("window.goliathSpeechEnd&&window.goliathSpeechEnd(" + JSONObject.quote(id) + ")");
            return;
        }
        SpeechRequest request = new SpeechRequest(spoken, clamp(pitch, 0.5f, 2f), clamp(rate, 0.5f, 2f), flush, id);
        ensureTts();
        if (!ttsReady) {
            pendingSpeech.add(request);
            return;
        }
        sayRequest(request);
    }

    private void ensureTts() {
        if (tts != null) return;
        tts = new TextToSpeech(this, status -> runOnUiThread(() -> {
            ttsReady = status == TextToSpeech.SUCCESS;
            if (ttsReady && tts != null) {
                int lang = tts.setLanguage(Locale.US);
                if (lang == TextToSpeech.LANG_MISSING_DATA || lang == TextToSpeech.LANG_NOT_SUPPORTED) {
                    tts.setLanguage(Locale.getDefault());
                }
                tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                    @Override
                    public void onStart(String utteranceId) {
                        tellPage("window.goliathSpeechStart&&window.goliathSpeechStart(" + JSONObject.quote(utteranceId) + ")");
                    }

                    @Override
                    public void onDone(String utteranceId) {
                        tellPage("window.goliathSpeechEnd&&window.goliathSpeechEnd(" + JSONObject.quote(utteranceId) + ")");
                    }

                    @Override
                    public void onError(String utteranceId) {
                        tellPage("window.goliathSpeechEnd&&window.goliathSpeechEnd(" + JSONObject.quote(utteranceId) + ")");
                    }
                });
            }
            ArrayDeque<SpeechRequest> waiting = new ArrayDeque<>(pendingSpeech);
            pendingSpeech.clear();
            if (!ttsReady) {
                for (SpeechRequest request : waiting) {
                    tellPage("window.goliathSpeechEnd&&window.goliathSpeechEnd(" + JSONObject.quote(request.id) + ")");
                }
                return;
            }
            for (SpeechRequest request : waiting) sayRequest(request);
        }));
    }

    private void sayRequest(SpeechRequest request) {
        if (tts == null) return;
        tts.setPitch(request.pitch);
        tts.setSpeechRate(request.rate);
        chooseEngineVoice(request.pitch < 1f);
        int mode = request.flush ? TextToSpeech.QUEUE_FLUSH : TextToSpeech.QUEUE_ADD;
        int result = tts.speak(request.text, mode, new Bundle(), request.id);
        if (result == TextToSpeech.ERROR) {
            tts.setLanguage(Locale.getDefault());
            result = tts.speak(request.text, TextToSpeech.QUEUE_FLUSH, new Bundle(), request.id);
        }
        if (result == TextToSpeech.ERROR) {
            tellPage("window.goliathSpeechEnd&&window.goliathSpeechEnd(" + JSONObject.quote(request.id) + ")");
        }
    }

    /* Picks the most natural installed English voice: highest quality first, then the wanted gender, then US English. */
    private void chooseEngineVoice(boolean deeper) {
        if (tts == null || android.os.Build.VERSION.SDK_INT < 21) return;
        try {
            java.util.Set<android.speech.tts.Voice> voices = tts.getVoices();
            if (voices == null) return;
            android.speech.tts.Voice best = null;
            int bestScore = Integer.MIN_VALUE;
            for (android.speech.tts.Voice voice : voices) {
                if (voice.isNetworkConnectionRequired()) continue;
                if (voice.getLocale() == null || !"en".equals(voice.getLocale().getLanguage())) continue;
                java.util.Set<String> features = voice.getFeatures();
                if (features != null && features.contains(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED)) continue;
                String name = voice.getName() == null ? "" : voice.getName().toLowerCase(Locale.US);
                boolean female = name.contains("female") || name.contains("-sfg") || name.contains("-tpf") || name.contains("-tpc") || name.contains("sfb");
                boolean male = !female && (name.contains("male") || name.contains("-iob") || name.contains("-iom") || name.contains("-iol") || name.contains("-tpd"));
                int score = voice.getQuality() * 2;
                if (voice.getLatency() >= android.speech.tts.Voice.LATENCY_VERY_HIGH) score -= 100;
                if ((deeper && male) || (!deeper && female)) score += 150;
                else if (male || female) score -= 150;
                if ("US".equals(voice.getLocale().getCountry())) score += 20;
                if (name.contains("legacy") || name.contains("compact")) score -= 200;
                if (score > bestScore) {
                    bestScore = score;
                    best = voice;
                }
            }
            if (best != null && !best.equals(tts.getVoice())) tts.setVoice(best);
        } catch (RuntimeException ignored) {
            tts.setLanguage(Locale.US);
        }
    }

    private static float parseSpeechNumber(String raw, float fallback) {
        try {
            float value = Float.parseFloat(raw);
            if (Float.isNaN(value)) return fallback;
            return value;
        } catch (RuntimeException ignored) {
            return fallback;
        }
    }

    private static float clamp(float value, float min, float max) {
        if (value < min) return min;
        if (value > max) return max;
        return value;
    }

    private void stopSpeaking() {
        pendingSpeech.clear();
        if (tts != null) tts.stop();
    }

    private void tellPage(String script) {
        if (webView == null) return;
        webView.post(() -> {
            if (webView != null) webView.evaluateJavascript(script, null);
        });
    }

    @Override
    protected void onDestroy() {
        if (dashboardReady) lockUpdates(false);
        if (speech != null) {
            speech.destroy();
            speech = null;
        }
        if (tts != null) {
            tts.stop();
            tts.shutdown();
            tts = null;
        }
        super.onDestroy();
    }

    private void onModelPicked(Uri uri) {
        if (uri != null) engine.importModel(uri);
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void configureWebView() {
        WebViewAssetLoader loader = new WebViewAssetLoader.Builder()
                .addPathHandler("/www/", new WebViewAssetLoader.InternalStoragePathHandler(this, engine.webDir()))
                .build();
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        String agent = settings.getUserAgentString();
        long versionCode = 0;
        String versionName = "";
        try {
            android.content.pm.PackageInfo info = getPackageManager().getPackageInfo(getPackageName(), 0);
            versionName = info.versionName;
            versionCode = Build.VERSION.SDK_INT >= 28 ? info.getLongVersionCode() : info.versionCode;
        } catch (android.content.pm.PackageManager.NameNotFoundException ignored) {
            versionCode = 0;
        }
        settings.setUserAgentString(agent + " GoliathApp/" + versionCode + " GoliathVersion/" + versionName);
        webView.setDownloadListener((url, userAgent, contentDisposition, mimeType, contentLength) -> engine.downloadApk(url));
        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(PermissionRequest request) {
                runOnUiThread(() -> {
                    boolean audio = false;
                    for (String resource : request.getResources()) {
                        if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource)) audio = true;
                    }
                    if (!audio) {
                        request.deny();
                        return;
                    }
                    if (ContextCompat.checkSelfPermission(MainActivity.this, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                        request.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
                        return;
                    }
                    if (pendingWebAudio != null) pendingWebAudio.deny();
                    pendingWebAudio = request;
                    askForMicrophone();
                });
            }

            @Override
            public void onPermissionRequestCanceled(PermissionRequest request) {
                if (pendingWebAudio == request) pendingWebAudio = null;
            }
        });
        webView.setWebViewClient(new android.webkit.WebViewClient() {
            @Override
            public android.webkit.WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return loader.shouldInterceptRequest(request.getUrl());
            }

            @Override
            public void onPageStarted(WebView view, String url, android.graphics.Bitmap icon) {
                pageLoaded = false;
                lockUpdates(false);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                pageLoaded = true;
                render();
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                String path = uri.getPath() == null ? "" : uri.getPath();
                if (path.endsWith(".apk")) {
                    engine.downloadApk(uri.toString());
                    return true;
                }
                if ("appassets.androidplatform.net".equals(uri.getHost())) return false;
                startActivity(new Intent(Intent.ACTION_VIEW, uri));
                return true;
            }
        });
    }
}
