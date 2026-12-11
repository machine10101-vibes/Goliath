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

import java.util.ArrayList;

public final class MainActivity extends AppCompatActivity implements Engine.Listener {
    private Engine engine;
    private WebView webView;
    private View engineBar;
    private TextView statusView;
    private Button retry;
    private boolean pageLoaded;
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
        engine.watchUpdates(this);
    }

    @Override
    protected void onStop() {
        engine.removeListener(this);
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

    private final class Bridge {
        @android.webkit.JavascriptInterface
        public void downloadQwen() {
            engine.downloadQwen();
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

    @Override
    protected void onDestroy() {
        if (speech != null) {
            speech.destroy();
            speech = null;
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
        try {
            android.content.pm.PackageInfo info = getPackageManager().getPackageInfo(getPackageName(), 0);
            versionCode = Build.VERSION.SDK_INT >= 28 ? info.getLongVersionCode() : info.versionCode;
        } catch (android.content.pm.PackageManager.NameNotFoundException ignored) {
            versionCode = 0;
        }
        settings.setUserAgentString(agent + " GoliathApp/" + versionCode);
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
