package com.zeta.z3;

import android.annotation.SuppressLint;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.view.View;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.LinearLayout;
import androidx.activity.ComponentActivity;
import androidx.activity.OnBackPressedCallback;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;

// Remote content gets a separate WebView without the Capacitor bridge.
public class AnameActivity extends ComponentActivity {
    private WebView player;
    private WebChromeClient.CustomViewCallback fullscreen;
    private View video;

    @Override
    @SuppressLint("SetJavaScriptEnabled")
    public void onCreate(Bundle state) {
        super.onCreate(state);
        String id = getIntent().getStringExtra("id");
        if (id == null || !id.matches("[a-zA-Z0-9_-]{1,80}")) { finish(); return; }
        String url = "https://aname.c00l.site/watch/" + id + "?ep=1&play=1";
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        ViewCompat.setOnApplyWindowInsetsListener(root, (view, insets) -> {
            var bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            return insets;
        });
        LinearLayout bar = new LinearLayout(this);
        Button back = new Button(this);
        back.setText(R.string.aname_close);
        back.setOnClickListener(v -> finish());
        Button browser = new Button(this);
        browser.setText(R.string.aname_browser);
        browser.setOnClickListener(v -> {
            try { startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url))); }
            catch (android.content.ActivityNotFoundException ignored) { browser.setEnabled(false); }
        });
        bar.addView(back);
        bar.addView(browser);
        root.addView(bar);
        player = new WebView(this);
        player.setBackgroundColor(0xff0c0c0e);
        var settings = player.getSettings();
        settings.setAllowContentAccess(false);
        settings.setAllowFileAccess(false);
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        player.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                return !"https".equals(uri.getScheme()) || !"aname.c00l.site".equals(uri.getAuthority());
            }
        });
        WebChromeClient chrome = new WebChromeClient() {
            @Override public void onShowCustomView(View view, CustomViewCallback callback) {
                if (fullscreen != null) { callback.onCustomViewHidden(); return; }
                fullscreen = callback;
                video = view;
                bar.setVisibility(View.GONE);
                player.setVisibility(View.GONE);
                root.addView(view, -1, -1);
            }
            @Override public void onHideCustomView() {
                if (fullscreen == null) return;
                root.removeView(video);
                video = null;
                var done = fullscreen;
                fullscreen = null;
                player.setVisibility(View.VISIBLE);
                bar.setVisibility(View.VISIBLE);
                done.onCustomViewHidden();
            }
        };
        player.setWebChromeClient(chrome);
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override public void handleOnBackPressed() {
                if (fullscreen != null) chrome.onHideCustomView();
                else finish();
            }
        });
        root.addView(player, new LinearLayout.LayoutParams(-1, 0, 1));
        setContentView(root);
        player.loadUrl(url);
    }

    @Override protected void onPause() {
        if (player != null) { player.evaluateJavascript("document.querySelectorAll('video,audio').forEach(v=>v.pause())", null); player.onPause(); }
        super.onPause();
    }
    @Override protected void onResume() {
        super.onResume();
        if (player != null) player.onResume();
    }
    @Override protected void onDestroy() {
        if (player != null) {
            ((android.view.ViewGroup) player.getParent()).removeView(player);
            player.destroy();
        }
        super.onDestroy();
    }
}
