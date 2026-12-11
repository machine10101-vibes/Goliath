package com.goliath.commandcenter;

import android.Manifest;
import android.annotation.SuppressLint;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.widget.Button;
import android.widget.TextView;

import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.app.ActivityCompat;
import androidx.webkit.WebViewAssetLoader;

public final class MainActivity extends AppCompatActivity implements Engine.Listener {
    private Engine engine;
    private WebView webView;
    private TextView statusView;
    private Button retry;
    private boolean pageLoaded;
    private String seenStatus = "";

    private final ActivityResultLauncher<String[]> picker = registerForActivityResult(
            new ActivityResultContracts.OpenDocument(),
            this::onModelPicked);

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_main);
        engine = ((GoliathApp) getApplication()).engine();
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
        statusView.setText(text);
        retry.setVisibility(engine.failed() ? View.VISIBLE : View.GONE);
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
        settings.setUserAgentString(agent + " GoliathApp");
        webView.setDownloadListener((url, userAgent, contentDisposition, mimeType, contentLength) -> engine.downloadApk(url));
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
