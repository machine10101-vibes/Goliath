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
    private Button install;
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
        install = findViewById(R.id.install_update);
        webView = findViewById(R.id.dashboard);
        findViewById(R.id.download_qwen).setOnClickListener(v -> engine.downloadQwen());
        findViewById(R.id.download_small).setOnClickListener(v -> engine.downloadSmall());
        findViewById(R.id.choose_gguf).setOnClickListener(v -> picker.launch(new String[]{"application/octet-stream", "*/*"}));
        retry.setOnClickListener(v -> engine.retry());
        install.setOnClickListener(v -> engine.installUpdate(this));
        if (Build.VERSION.SDK_INT >= 33) {
            ActivityCompat.requestPermissions(this, new String[]{Manifest.permission.POST_NOTIFICATIONS}, 1);
        }
        configureWebView();
        try {
            RepoSync.ensureSeed(this);
        } catch (Exception error) {
            statusView.setText(error.getMessage());
        }
        webView.loadUrl("https://appassets.androidplatform.net/www/index.html");
        pageLoaded = true;
        engine.bootstrap();
    }

    @Override
    protected void onStart() {
        super.onStart();
        engine.addListener(this);
    }

    @Override
    protected void onStop() {
        engine.removeListener(this);
        super.onStop();
    }

    @Override
    public void onChanged() {
        runOnUiThread(this::render);
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) webView.goBack();
        else super.onBackPressed();
    }

    private void render() {
        statusView.setText(engine.statusText());
        retry.setVisibility(engine.failed() ? View.VISIBLE : View.GONE);
        install.setVisibility(engine.updateReady() ? View.VISIBLE : View.GONE);
        String text = engine.statusText();
        if (pageLoaded && text.startsWith("Updated the interface") && !text.equals(seenStatus)) {
            webView.reload();
        }
        seenStatus = text;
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
        webView.setWebViewClient(new android.webkit.WebViewClient() {
            @Override
            public android.webkit.WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return loader.shouldInterceptRequest(request.getUrl());
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if ("appassets.androidplatform.net".equals(uri.getHost())) return false;
                startActivity(new Intent(Intent.ACTION_VIEW, uri));
                return true;
            }
        });
    }
}
