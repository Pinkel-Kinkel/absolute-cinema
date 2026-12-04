package app.cinema.player;

import android.graphics.Color;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.webkit.WebView;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import app.cinema.player.plugin.CinemaNativePlugin;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    private String insetsJs = null;
    private final Handler handler = new Handler(Looper.getMainLooper());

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
        ViewCompat.setOnApplyWindowInsetsListener(web, (v, insets) -> {
            Insets b = insets.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
            float d = getResources().getDisplayMetrics().density;
            insetsJs = "(function(s){s.setProperty('--sat','" + (b.top / d) + "px');s.setProperty('--sab','" + (b.bottom / d)
                + "px');s.setProperty('--sal','" + (b.left / d) + "px');s.setProperty('--sar','" + (b.right / d) + "px');})(document.documentElement.style)";
            pushInsets();
            return insets;
        });
        // the page reloads (updates, navigation) and loses the values: keep re-applying for a while
        for (int i = 1; i <= 20; i++) handler.postDelayed(this::pushInsets, i * 750L);
    }

    @Override
    public void onResume() {
        super.onResume();
        for (int i = 0; i <= 6; i++) handler.postDelayed(this::pushInsets, i * 500L);
    }

    private void pushInsets() {
        if (insetsJs == null || getBridge() == null || getBridge().getWebView() == null) return;
        getBridge().getWebView().evaluateJavascript(insetsJs, null);
    }
}
