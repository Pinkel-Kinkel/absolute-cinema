package app.cinema.player;

import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.KeyEvent;
import android.view.ViewGroup;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import app.cinema.player.home.HomeOverlay;
import app.cinema.player.plugin.CinemaNativePlugin;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    private String insetsJs = null;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private HomeOverlay homeOverlay = null;
    private boolean pendingHomeVisible = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(CinemaNativePlugin.class);
        super.onCreate(savedInstanceState);
        // Edge to edge like Netflix: the app draws under the status and navigation bars, and the page
        // pads itself with the real bar sizes (CSS --sat/--sab/--sal/--sar), since WebView reports 0.
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        getWindow().setStatusBarColor(Color.TRANSPARENT);
        getWindow().setNavigationBarColor(Color.TRANSPARENT);
        new WindowInsetsControllerCompat(getWindow(), getWindow().getDecorView()).setAppearanceLightStatusBars(false);
        WebView web = getBridge().getWebView();
        web.setBackgroundColor(Color.BLACK);
        // no yellow system focus frame on TV remotes: the app draws its own focus ring
        if (android.os.Build.VERSION.SDK_INT >= 26) web.setDefaultFocusHighlightEnabled(false);
        // the page may ask for a wider layout (TV: <meta viewport width=1600>) instead of CSS zoom,
        // which old TV web views draw slowly and which leaves video small in a corner
        web.getSettings().setUseWideViewPort(true);
        web.getSettings().setLoadWithOverviewMode(true);
        // The phone's back button/gesture goes back inside the app (closes an open panel first, then the
        // previous screen) and only leaves the app from the first screen, like any normal Android app.
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (homeOverlay != null && homeOverlay.isOverlayVisible()) {
                    homeOverlay.handleBackPressed();
                    return;
                }
                WebView w = getBridge() != null ? getBridge().getWebView() : null;
                if (w == null) { moveTaskToBack(true); return; }
                // in-app screens are #hash routes: go back through them; from Home, leave the app
                w.evaluateJavascript("(function(){try{if(window.__acBack&&window.__acBack())return true;"
                    + "var h=location.hash||'#/';if(h==='#/'||h==='#'||h==='')return false;"
                    + "var before=location.href;history.back();"
                    + "setTimeout(function(){if(location.href===before)location.hash='#/';},250);return true;}catch(e){return false;}})()", (handled) -> {
                    if (!"true".equals(handled)) moveTaskToBack(true);
                });
            }
        });
        ViewCompat.setOnApplyWindowInsetsListener(web, (v, insets) -> {
            Insets b = insets.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
            float d = getResources().getDisplayMetrics().density;
            String top = (b.top / d) + "px";
            String bottom = (b.bottom / d) + "px";
            String left = (b.left / d) + "px";
            String right = (b.right / d) + "px";
            // Skip redundant setProperty calls so unchanged insets never trigger full-document style recalcs on TV.
            insetsJs = "(function(e){if(!e)return;var s=e.style;var m=[['--sat','" + top + "'],['--sab','" + bottom + "'],['--sal','" + left + "'],['--sar','" + right + "']];"
                + "for(var i=0;i<4;i++){if(s.getPropertyValue(m[i][0])!==m[i][1])s.setProperty(m[i][0],m[i][1]);}})(document.documentElement)";
            pushInsets();
            return insets;
        });
        openPairLink(getIntent());
        // the page reloads (updates, navigation) and loses the values: keep re-applying for a while
        for (int i = 1; i <= 20; i++) handler.postDelayed(this::pushInsets, i * 750L);
    }

    @Override
    public void onResume() {
        super.onResume();
        for (int i = 0; i <= 6; i++) handler.postDelayed(this::pushInsets, i * 500L);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        openPairLink(intent);
    }

    /** absolutecinema://pair?code=K7M4XP (the TV's QR) -> the pairing page, retried while the page loads. */
    private void openPairLink(Intent intent) {
        Uri data = intent == null ? null : intent.getData();
        if (data == null || !"absolutecinema".equals(data.getScheme()) || !"pair".equals(data.getHost())) return;
        String code = data.getQueryParameter("code");
        if (code == null || !code.matches("[A-Za-z0-9]{4,12}")) return;
        String js = "location.hash='#/pair?code=" + code.toUpperCase() + "'";
        for (int i = 0; i <= 8; i++) {
            handler.postDelayed(() -> { if (getBridge() != null && getBridge().getWebView() != null) getBridge().getWebView().evaluateJavascript(js, null); }, 400L + i * 900L);
        }
    }

    private void pushInsets() {
        if (insetsJs == null || getBridge() == null || getBridge().getWebView() == null) return;
        getBridge().getWebView().evaluateJavascript(insetsJs, null);
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        if (homeOverlay != null && homeOverlay.isOverlayVisible()) {
            if (homeOverlay.dispatchKeyEvent(event)) return true;
        }
        return super.dispatchKeyEvent(event);
    }

    @Override
    public void onDestroy() {
        if (homeOverlay != null) {
            homeOverlay.destroy();
            homeOverlay = null;
        }
        super.onDestroy();
    }

    // A crash while the native Home is on screen is remembered, so the next start falls back to the web Home
    // instead of crashing again and again.
    private static final String HOME_PREFS = "native_home", HOME_CRASHED = "crashed";

    private void watchHomeCrashes() {
        final Thread.UncaughtExceptionHandler next = Thread.getDefaultUncaughtExceptionHandler();
        Thread.setDefaultUncaughtExceptionHandler((t, e) -> {
            try {
                if (homeOverlay != null && homeOverlay.isOverlayVisible()) {
                    getSharedPreferences(HOME_PREFS, MODE_PRIVATE).edit().putBoolean(HOME_CRASHED, true).commit();
                }
            } catch (Throwable ignored) {}
            if (next != null) next.uncaughtException(t, e);
        });
    }

    /** True once after such a crash. */
    public boolean takeHomeCrash() {
        android.content.SharedPreferences p = getSharedPreferences(HOME_PREFS, MODE_PRIVATE);
        if (!p.getBoolean(HOME_CRASHED, false)) return false;
        p.edit().remove(HOME_CRASHED).commit();
        return true;
    }

    public void onHomeState(String json) {
        handler.post(() -> {
            HomeOverlay overlay = ensureHomeOverlay();
            if (overlay != null) overlay.postStateJson(json);
        });
    }

    public void onHomeVisible(boolean visible) {
        handler.post(() -> {
            pendingHomeVisible = visible;
            if (homeOverlay != null) homeOverlay.setRequestedVisible(visible);
        });
    }

    public void onHomeHero(String json) {
        handler.post(() -> {
            if (homeOverlay != null) homeOverlay.postHeroJson(json);
        });
    }

    private HomeOverlay ensureHomeOverlay() {
        if (homeOverlay != null) return homeOverlay;
        if (isFinishing() || isDestroyed()) return null;
        WebView w = getBridge() != null ? getBridge().getWebView() : null;
        if (w == null) return null;
        ViewGroup content = findViewById(android.R.id.content);
        if (content == null) return null;
        homeOverlay = new HomeOverlay(this, w);
        watchHomeCrashes();
        content.addView(homeOverlay, new ViewGroup.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        ));
        if (pendingHomeVisible) {
            homeOverlay.setRequestedVisible(true);
        }
        return homeOverlay;
    }
}
