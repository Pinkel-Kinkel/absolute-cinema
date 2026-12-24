package app.cinema.player.plugin;

import android.app.Activity;
import android.app.DownloadManager;
import android.app.UiModeManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.ResultReceiver;
import android.os.StatFs;
import android.provider.Settings;
import android.util.Log;
import android.view.Window;
import android.view.WindowManager;
import androidx.core.content.ContextCompat;
import androidx.activity.result.ActivityResult;
import app.cinema.player.MainActivity;
import app.cinema.player.NativePlayerActivity;
import androidx.core.content.FileProvider;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.ActivityCallback;
import java.io.BufferedInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Locale;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Unified local Capacitor plugin for Absolute Cinema on Android (phone & TV):
 * - Immersive playback (hide status/nav bars, short-edges cutout, landscape lock/restore)
 * - Offline downloads via Android DownloadManager into app-specific storage + local Range playback
 * - In-app APK updater (HTTPS download with SHA-256 verification + FileProvider installer launch)
 */
@CapacitorPlugin(name = "CinemaNative")
public class CinemaNativePlugin extends Plugin {

    private static final String TAG = "CinemaNative";
    private static final String OFFLINE_DIR_NAME = "offline";
    private static final String PREFS_DOWNLOADS = "cinema_offline_downloads";
    private static final String APK_DIR_NAME = "updates";
    private static final String APK_FILE_NAME = "update.apk";
    private static final int MAX_REDIRECTS = 5;

    private final ExecutorService ioExecutor = Executors.newFixedThreadPool(3);
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final AtomicBoolean apkCancelled = new AtomicBoolean(false);
    private final AtomicBoolean apkDownloading = new AtomicBoolean(false);
    private final AtomicReference<PlaySession> activePlaySession = new AtomicReference<>(null);

    private static final class PlaySession {
        final String id = UUID.randomUUID().toString();
        final PluginCall call;
        final AtomicBoolean settled = new AtomicBoolean(false);
        volatile File requestDir;
        volatile boolean launched;
        volatile long lastPositionMs;
        volatile long lastDurationMs;
        volatile String lastDiag = "";
        volatile Bundle finalBundle;

        PlaySession(PluginCall call, long startMs) {
            this.call = call;
            this.lastPositionMs = Math.max(0L, startMs);
        }
    }

    private volatile boolean immersiveActive = false;
    private LocalMediaServer mediaServer;
    private BroadcastReceiver downloadCompleteReceiver;

    @Override
    public void load() {
        File offlineRoot = getOfflineRoot();
        mediaServer = new LocalMediaServer(offlineRoot);
        try {
            mediaServer.start();
        } catch (IOException e) {
            Log.w(TAG, "LocalMediaServer failed to start on load", e);
        }

        downloadCompleteReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                if (!DownloadManager.ACTION_DOWNLOAD_COMPLETE.equals(intent.getAction())) return;
                long dmId = intent.getLongExtra(DownloadManager.EXTRA_DOWNLOAD_ID, -1L);
                if (dmId <= 0) return;
                ioExecutor.execute(() -> onDownloadManagerEvent(dmId));
            }
        };
        IntentFilter filter = new IntentFilter(DownloadManager.ACTION_DOWNLOAD_COMPLETE);
        ContextCompat.registerReceiver(getContext(), downloadCompleteReceiver, filter, ContextCompat.RECEIVER_EXPORTED);
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        if (immersiveActive) {
            Activity activity = getActivity();
            if (activity != null) {
                activity.runOnUiThread(() -> applySystemBarsHidden(activity, true));
            }
        }
        // Safeguard: if NativePlayerActivity was destroyed by the system or singleTask without
        // delivering an ActivityResult, settle the pending playVideo call once after resume.
        PlaySession session = activePlaySession.get();
        if (session != null && session.launched && !session.settled.get()) {
            mainHandler.postDelayed(() -> {
                if (session.settled.get()) return;
                if (NativePlayerActivity.isSessionActive(session.id)) return;
                Bundle finalData = session.finalBundle;
                if (finalData != null) {
                    settleFromBundle(session, finalData);
                } else {
                    settleReject(session, "native_player_cancelled", "native_player_cancelled",
                        buildErrorDetails(session, "native_player_cancelled"));
                }
            }, 300);
        }
    }

    @Override
    protected void handleOnDestroy() {
        super.handleOnDestroy();
        apkCancelled.set(true);
        mainHandler.removeCallbacksAndMessages(null);
        PlaySession session = activePlaySession.get();
        if (session != null) {
            settleReject(session, "native_player_destroyed", "native_player_destroyed",
                buildErrorDetails(session, "native_player_destroyed"));
        }
        if (downloadCompleteReceiver != null) {
            try {
                getContext().unregisterReceiver(downloadCompleteReceiver);
            } catch (IllegalArgumentException ignored) {}
            downloadCompleteReceiver = null;
        }
        if (mediaServer != null) {
            mediaServer.stop();
            mediaServer = null;
        }
        ioExecutor.shutdownNow();
    }

    // ==================== Native TV Home ====================

    @PluginMethod
    public void homeState(PluginCall call) {
        try {
            if (isTvDevice(getContext())) {
                String json = call.getString("json");
                Activity a = getActivity();
                if (a instanceof MainActivity && ((MainActivity) a).takeHomeCrash()) {
                    call.reject("home-crashed");
                    return;
                }
                if (a instanceof MainActivity && json != null) {
                    ((MainActivity) a).onHomeState(json);
                }
            }
        } catch (Throwable ignored) {}
        try { call.resolve(); } catch (Throwable ignored) {}
    }

    @PluginMethod
    public void homeVisible(PluginCall call) {
        try {
            if (isTvDevice(getContext())) {
                boolean visible = Boolean.TRUE.equals(call.getBoolean("visible", false));
                Activity a = getActivity();
                if (a instanceof MainActivity) {
                    ((MainActivity) a).onHomeVisible(visible);
                }
            }
        } catch (Throwable ignored) {}
        try { call.resolve(); } catch (Throwable ignored) {}
    }

    @PluginMethod
    public void homeHero(PluginCall call) {
        try {
            if (isTvDevice(getContext())) {
                String json = call.getString("json");
                Activity a = getActivity();
                if (a instanceof MainActivity) {
                    ((MainActivity) a).onHomeHero(json);
                }
            }
        } catch (Throwable ignored) {}
        try { call.resolve(); } catch (Throwable ignored) {}
    }

    // ==================== App / Device Info ====================

    /** The promise stays pending until the native player closes. Keep VTT text out of Binder extras. */
    @PluginMethod
    public void playVideo(PluginCall call) {
        if (call == null) return;
        String url = call.getString("url");
        Uri uri;
        try {
            uri = url == null ? null : Uri.parse(url);
        } catch (Exception ignored) {
            uri = null;
        }
        if (uri == null || (!"http".equalsIgnoreCase(uri.getScheme()) && !"https".equalsIgnoreCase(uri.getScheme()))
            || uri.getHost() == null) {
            call.reject("invalid_video_url");
            return;
        }
        Activity activity = getActivity();
        if (activity == null || activity.isFinishing() || activity.isDestroyed()) {
            call.reject("no_activity");
            return;
        }
        if (ioExecutor.isShutdown()) {
            call.reject("native_player_unavailable");
            return;
        }
        long startMs = 0L;
        try {
            JSObject dataObj = call.getData();
            if (dataObj != null) startMs = Math.max(0L, dataObj.optLong("startMs", 0L));
        } catch (Exception ignored) {}
        final PlaySession session = new PlaySession(call, startMs);
        if (!activePlaySession.compareAndSet(null, session)) {
            call.reject("native_player_busy");
            return;
        }
        final String payload = call.getData() != null ? call.getData().toString() : "{}";
        try {
            ioExecutor.execute(() -> {
                try {
                    if (session.settled.get()) return;
                    File dir = new File(getContext().getCacheDir(), "native-player-" + session.id);
                    session.requestDir = dir;
                    File request = new File(dir, "request.json");
                    // Preserve optional player fields (skipIntro, creditsMs, nextTitle) verbatim.
                    writeTextFile(request, payload);
                    Intent intent = new Intent(activity, NativePlayerActivity.class);
                    intent.putExtra("requestPath", request.getAbsolutePath());
                    intent.putExtra("sessionId", session.id);
                    intent.putExtra("progressReceiver", new ResultReceiver(mainHandler) {
                        @Override
                        protected void onReceiveResult(int resultCode, Bundle data) {
                            if (data == null || session.settled.get()) return;
                            long pos = data.getLong("positionMs", session.lastPositionMs);
                            long dur = data.getLong("durationMs", session.lastDurationMs);
                            String diag = data.getString("diag", session.lastDiag);
                            session.lastPositionMs = Math.max(0L, pos);
                            session.lastDurationMs = Math.max(0L, dur);
                            if (diag != null) session.lastDiag = diag;
                            if (resultCode == NativePlayerActivity.RESULT_FINAL) {
                                session.finalBundle = new Bundle(data);
                                return;
                            }
                            if (activePlaySession.get() != session) return;
                            JSObject progress = new JSObject();
                            progress.put("positionMs", session.lastPositionMs);
                            progress.put("durationMs", session.lastDurationMs);
                            progress.put("diag", session.lastDiag);
                            notifyListeners("nativeProgress", progress);
                        }
                    });
                    activity.runOnUiThread(() -> {
                        if (session.settled.get()) {
                            deleteRecursive(session.requestDir);
                            return;
                        }
                        if (activity.isFinishing() || activity.isDestroyed()) {
                            settleReject(session, "no_activity", "no_activity", buildErrorDetails(session, "no_activity"));
                            return;
                        }
                        try {
                            startActivityForResult(call, intent, "nativePlayerResult");
                            // If Capacitor rejected synchronously due to missing launcher, do not reject twice.
                            if (getBridge() != null && getBridge().getSavedCall(call.getCallbackId()) == null) {
                                cleanupSessionWithoutCall(session);
                                return;
                            }
                            session.launched = true;
                        } catch (Throwable t) {
                            settleReject(session, "native_player_launch_failed", t.getClass().getSimpleName(),
                                buildErrorDetails(session, "native_player_launch_failed"));
                        }
                    });
                } catch (Throwable t) {
                    settleReject(session, "native_player_setup_failed", t.getClass().getSimpleName(),
                        buildErrorDetails(session, "native_player_setup_failed"));
                }
            });
        } catch (Throwable t) {
            settleReject(session, "native_player_unavailable", t.getClass().getSimpleName(),
                buildErrorDetails(session, "native_player_unavailable"));
        }
    }

    @ActivityCallback
    private void nativePlayerResult(PluginCall call, ActivityResult result) {
        PlaySession session = activePlaySession.get();
        if (session != null && (call == null || session.call == call
                || (call.getCallbackId() != null && call.getCallbackId().equals(session.call.getCallbackId())))) {
            settleFromActivityResult(session, result);
            return;
        }
        if (call == null) return;
        // Process-recreation fallback: settle directly without an in-memory PlaySession.
        Intent data = result != null ? result.getData() : null;
        if (data == null || result.getResultCode() != Activity.RESULT_OK) {
            JSObject details = new JSObject();
            details.put("positionMs", 0L);
            details.put("durationMs", 0L);
            details.put("code", "native_player_cancelled");
            details.put("diag", "");
            call.reject("native_player_cancelled", "native_player_cancelled", details);
            return;
        }
        if (data.hasExtra("error")) {
            String message = data.getStringExtra("error");
            String code = data.getStringExtra("errorCode");
            if (code == null) code = message;
            JSObject details = new JSObject();
            details.put("positionMs", data.getLongExtra("positionMs", 0L));
            details.put("durationMs", data.getLongExtra("durationMs", 0L));
            details.put("code", code);
            details.put("diag", data.getStringExtra("diag"));
            call.reject(message, code, details);
            return;
        }
        JSObject out = new JSObject();
        out.put("positionMs", data.getLongExtra("positionMs", 0L));
        out.put("durationMs", data.getLongExtra("durationMs", 0L));
        out.put("ended", data.getBooleanExtra("ended", false));
        out.put("next", data.getBooleanExtra("next", false));
        out.put("diag", data.getStringExtra("diag"));
        call.resolve(out);
    }

    private void settleFromActivityResult(PlaySession session, ActivityResult result) {
        Intent data = result != null ? result.getData() : null;
        if (data == null || result.getResultCode() != Activity.RESULT_OK) {
            Bundle finalData = session.finalBundle;
            if (finalData != null) {
                settleFromBundle(session, finalData);
                return;
            }
            settleReject(session, "native_player_cancelled", "native_player_cancelled",
                buildErrorDetails(session, "native_player_cancelled"));
            return;
        }
        if (data.hasExtra("error")) {
            String message = data.getStringExtra("error");
            if (message == null || message.isEmpty()) message = "native_player_error";
            String code = data.getStringExtra("errorCode");
            if (code == null || code.isEmpty()) code = message;
            JSObject details = new JSObject();
            details.put("positionMs", data.getLongExtra("positionMs", session.lastPositionMs));
            details.put("durationMs", data.getLongExtra("durationMs", session.lastDurationMs));
            details.put("code", code);
            String diag = data.getStringExtra("diag");
            details.put("diag", diag != null ? diag : session.lastDiag);
            settleReject(session, message, code, details);
            return;
        }
        JSObject out = new JSObject();
        out.put("positionMs", data.getLongExtra("positionMs", session.lastPositionMs));
        out.put("durationMs", data.getLongExtra("durationMs", session.lastDurationMs));
        out.put("ended", data.getBooleanExtra("ended", false));
        out.put("next", data.getBooleanExtra("next", false));
        String diag = data.getStringExtra("diag");
        out.put("diag", diag != null ? diag : session.lastDiag);
        settleResolve(session, out);
    }

    private void settleFromBundle(PlaySession session, Bundle data) {
        String err = data.getString("error");
        if (err != null && !err.isEmpty()) {
            String code = data.getString("errorCode");
            if (code == null || code.isEmpty()) code = err;
            JSObject details = new JSObject();
            details.put("positionMs", data.getLong("positionMs", session.lastPositionMs));
            details.put("durationMs", data.getLong("durationMs", session.lastDurationMs));
            details.put("code", code);
            details.put("diag", data.getString("diag", session.lastDiag));
            settleReject(session, err, code, details);
            return;
        }
        JSObject out = new JSObject();
        out.put("positionMs", data.getLong("positionMs", session.lastPositionMs));
        out.put("durationMs", data.getLong("durationMs", session.lastDurationMs));
        out.put("ended", data.getBoolean("ended", false));
        out.put("next", data.getBoolean("next", false));
        out.put("diag", data.getString("diag", session.lastDiag));
        settleResolve(session, out);
    }

    private JSObject buildErrorDetails(PlaySession session, String code) {
        JSObject details = new JSObject();
        details.put("positionMs", session.lastPositionMs);
        details.put("durationMs", session.lastDurationMs);
        details.put("code", code);
        details.put("diag", session.lastDiag);
        return details;
    }

    private void cleanupSessionWithoutCall(PlaySession session) {
        session.settled.set(true);
        activePlaySession.compareAndSet(session, null);
        deleteRecursive(session.requestDir);
        session.requestDir = null;
    }

    private void settleResolve(PlaySession session, JSObject out) {
        if (!session.settled.compareAndSet(false, true)) return;
        activePlaySession.compareAndSet(session, null);
        deleteRecursive(session.requestDir);
        session.requestDir = null;
        try {
            session.call.resolve(out);
        } catch (Throwable t) {
            Log.w(TAG, "Failed to resolve playVideo call", t);
        }
    }

    private void settleReject(PlaySession session, String message, String code, JSObject details) {
        if (!session.settled.compareAndSet(false, true)) return;
        activePlaySession.compareAndSet(session, null);
        deleteRecursive(session.requestDir);
        session.requestDir = null;
        try {
            if (details != null) {
                session.call.reject(message, code, details);
            } else {
                session.call.reject(message, code);
            }
        } catch (Throwable t) {
            Log.w(TAG, "Failed to reject playVideo call", t);
        }
    }

    /** Local same-origin address for a remote video (lets the player read its audio for subtitle sync). */
    @PluginMethod
    public void proxyUrl(PluginCall call) {
        String url = call.getString("url");
        String local = (url == null || mediaServer == null) ? null : mediaServer.proxyUrlFor(url);
        JSObject ret = new JSObject();
        ret.put("url", local);
        call.resolve(ret);
    }

    @PluginMethod
    public void getAppInfo(PluginCall call) {
        try {
            Context ctx = getContext();
            PackageManager pm = ctx.getPackageManager();
            PackageInfo info = pm.getPackageInfo(ctx.getPackageName(), 0);
            long versionCode = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                ? info.getLongVersionCode()
                : info.versionCode;
            JSObject out = new JSObject();
            out.put("versionCode", versionCode);
            out.put("versionName", info.versionName != null ? info.versionName : "0.0");
            out.put("packageName", ctx.getPackageName());
            out.put("isTv", isTvDevice(ctx));
            out.put("sdkInt", Build.VERSION.SDK_INT);
            call.resolve(out);
        } catch (Exception e) {
            call.reject("getAppInfo failed: " + e.getMessage(), e);
        }
    }

    private static boolean isTvDevice(Context ctx) {
        UiModeManager ui = (UiModeManager) ctx.getSystemService(Context.UI_MODE_SERVICE);
        if (ui != null && ui.getCurrentModeType() == Configuration.UI_MODE_TYPE_TELEVISION) {
            return true;
        }
        return ctx.getPackageManager().hasSystemFeature(PackageManager.FEATURE_LEANBACK);
    }

    // ==================== Immersive Playback (Item 74b) ====================

    @PluginMethod
    public void enterImmersive(PluginCall call) {
        Activity activity = getActivity();
        if (activity == null) {
            call.reject("no_activity");
            return;
        }
        boolean lockLandscape = Boolean.TRUE.equals(call.getBoolean("landscape", true));
        boolean tv = isTvDevice(getContext());
        activity.runOnUiThread(() -> {
            try {
                immersiveActive = true;
                applySystemBarsHidden(activity, true);
                if (lockLandscape && !tv) {
                    activity.setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
                }
                JSObject res = new JSObject();
                res.put("ok", true);
                call.resolve(res);
            } catch (Exception e) {
                call.reject("enterImmersive failed: " + e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void exitImmersive(PluginCall call) {
        Activity activity = getActivity();
        if (activity == null) {
            call.reject("no_activity");
            return;
        }
        boolean restorePortrait = Boolean.TRUE.equals(call.getBoolean("portrait", true));
        boolean tv = isTvDevice(getContext());
        activity.runOnUiThread(() -> {
            try {
                immersiveActive = false;
                applySystemBarsHidden(activity, false);
                if (!tv) {
                    if (restorePortrait) {
                        activity.setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_PORTRAIT);
                        // Release orientation lock shortly after snapping back to portrait so normal rotation still works if desired.
                        activity.getWindow().getDecorView().postDelayed(() -> {
                            if (!immersiveActive && !activity.isFinishing()) {
                                activity.setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
                            }
                        }, 900);
                    } else {
                        activity.setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
                    }
                }
                JSObject res = new JSObject();
                res.put("ok", true);
                call.resolve(res);
            } catch (Exception e) {
                call.reject("exitImmersive failed: " + e.getMessage(), e);
            }
        });
    }

    private static void applySystemBarsHidden(Activity activity, boolean hide) {
        Window window = activity.getWindow();
        if (window == null) return;
        if (hide) {
            window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            WindowCompat.setDecorFitsSystemWindows(window, false);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                WindowManager.LayoutParams lp = window.getAttributes();
                lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
                window.setAttributes(lp);
            }
            WindowInsetsControllerCompat ctrl = WindowCompat.getInsetsController(window, window.getDecorView());
            if (ctrl != null) {
                ctrl.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                ctrl.hide(WindowInsetsCompat.Type.systemBars());
            }
        } else {
            window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            WindowCompat.setDecorFitsSystemWindows(window, false); // the app stays edge to edge (MainActivity)
            WindowInsetsControllerCompat ctrl = WindowCompat.getInsetsController(window, window.getDecorView());
            if (ctrl != null) {
                ctrl.show(WindowInsetsCompat.Type.systemBars());
            }
        }
    }

    // ==================== Offline Downloads (Item 72c) ====================

    private File getOfflineRoot() {
        File ext = getContext().getExternalFilesDir(OFFLINE_DIR_NAME);
        File root = ext != null ? ext : new File(getContext().getFilesDir(), OFFLINE_DIR_NAME);
        if (!root.exists()) root.mkdirs();
        return root;
    }

    private static String sanitizeSegment(String raw) {
        if (raw == null) return "";
        String cleaned = raw.replaceAll("[^a-zA-Z0-9._-]", "_").replaceAll("\\.+", ".");
        if (cleaned.isEmpty() || ".".equals(cleaned) || "..".equals(cleaned)) return "";
        return cleaned.length() > 120 ? cleaned.substring(0, 120) : cleaned;
    }

    private File getItemDir(String safeId) {
        File dir = new File(getOfflineRoot(), safeId);
        if (!dir.exists()) dir.mkdirs();
        return dir;
    }

    private SharedPreferences downloadPrefs() {
        return getContext().getSharedPreferences(PREFS_DOWNLOADS, Context.MODE_PRIVATE);
    }

    @PluginMethod
    public void startDownload(PluginCall call) {
        String rawId = call.getString("id");
        String url = call.getString("url");
        String rawFile = call.getString("filename", "video.mp4");
        String title = call.getString("title", "Absolute Cinema");
        String description = call.getString("description", "");
        boolean wifiOnly = Boolean.TRUE.equals(call.getBoolean("wifiOnly", false));
        String metaJson = call.getString("metaJson");

        String safeId = sanitizeSegment(rawId);
        String safeFile = sanitizeSegment(rawFile);
        if (safeId.isEmpty() || safeFile.isEmpty() || url == null || (!url.startsWith("http://") && !url.startsWith("https://"))) {
            call.reject("invalid_download_params");
            return;
        }

        ioExecutor.execute(() -> {
            try {
                Context ctx = getContext();
                DownloadManager dm = (DownloadManager) ctx.getSystemService(Context.DOWNLOAD_SERVICE);
                if (dm == null) {
                    call.reject("download_manager_unavailable");
                    return;
                }

                // Cancel any previous DM task for this item before re-enqueueing
                long prevDmId = downloadPrefs().getLong("dm_" + safeId, -1L);
                if (prevDmId > 0) {
                    try { dm.remove(prevDmId); } catch (Exception ignored) {}
                }

                File itemDir = getItemDir(safeId);
                File destFile = new File(itemDir, safeFile);
                if (destFile.exists()) {
                    destFile.delete();
                }

                if (metaJson != null && !metaJson.isEmpty()) {
                    writeTextFile(new File(itemDir, "meta.json"), metaJson);
                }

                DownloadManager.Request req = new DownloadManager.Request(Uri.parse(url));
                req.setTitle(title);
                if (description != null && !description.isEmpty()) {
                    req.setDescription(description);
                }
                req.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
                if (wifiOnly) {
                    req.setAllowedNetworkTypes(DownloadManager.Request.NETWORK_WIFI);
                    req.setAllowedOverMetered(false);
                    req.setAllowedOverRoaming(false);
                } else {
                    req.setAllowedNetworkTypes(DownloadManager.Request.NETWORK_WIFI | DownloadManager.Request.NETWORK_MOBILE);
                    req.setAllowedOverMetered(true);
                }
                req.setDestinationInExternalFilesDir(ctx, OFFLINE_DIR_NAME, safeId + "/" + safeFile);

                long dmId = dm.enqueue(req);
                downloadPrefs().edit().putLong("dm_" + safeId, dmId).putString("id_" + dmId, safeId).apply();

                JSONObject st = new JSONObject();
                st.put("id", safeId);
                st.put("dmId", dmId);
                st.put("filename", safeFile);
                st.put("status", "downloading");
                st.put("wifiOnly", wifiOnly);
                st.put("downloadedBytes", 0L);
                st.put("totalBytes", 0L);
                st.put("updatedAt", System.currentTimeMillis());
                writeTextFile(new File(itemDir, "state.json"), st.toString());

                JSObject res = buildItemStatus(safeId, itemDir, dm);
                call.resolve(res);
                notifyListeners("downloadUpdate", res);
            } catch (Exception e) {
                call.reject("startDownload failed: " + e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void pauseDownload(PluginCall call) {
        String safeId = sanitizeSegment(call.getString("id"));
        if (safeId.isEmpty()) {
            call.reject("invalid_id");
            return;
        }
        ioExecutor.execute(() -> {
            try {
                Context ctx = getContext();
                DownloadManager dm = (DownloadManager) ctx.getSystemService(Context.DOWNLOAD_SERVICE);
                long dmId = downloadPrefs().getLong("dm_" + safeId, -1L);
                if (dm != null && dmId > 0) {
                    try { dm.remove(dmId); } catch (Exception ignored) {}
                }
                downloadPrefs().edit().remove("dm_" + safeId).remove("id_" + dmId).apply();

                File itemDir = new File(getOfflineRoot(), safeId);
                if (itemDir.isDirectory()) {
                    JSONObject st = readJsonFile(new File(itemDir, "state.json"));
                    st.put("id", safeId);
                    st.put("dmId", -1L);
                    st.put("status", "paused");
                    st.put("updatedAt", System.currentTimeMillis());
                    writeTextFile(new File(itemDir, "state.json"), st.toString());
                    JSObject res = buildItemStatus(safeId, itemDir, dm);
                    call.resolve(res);
                    notifyListeners("downloadUpdate", res);
                } else {
                    JSObject res = new JSObject();
                    res.put("id", safeId);
                    res.put("status", "paused");
                    call.resolve(res);
                }
            } catch (Exception e) {
                call.reject("pauseDownload failed: " + e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void deleteDownload(PluginCall call) {
        String safeId = sanitizeSegment(call.getString("id"));
        if (safeId.isEmpty()) {
            call.reject("invalid_id");
            return;
        }
        ioExecutor.execute(() -> {
            try {
                Context ctx = getContext();
                DownloadManager dm = (DownloadManager) ctx.getSystemService(Context.DOWNLOAD_SERVICE);
                long dmId = downloadPrefs().getLong("dm_" + safeId, -1L);
                if (dm != null && dmId > 0) {
                    try { dm.remove(dmId); } catch (Exception ignored) {}
                }
                downloadPrefs().edit().remove("dm_" + safeId).remove("id_" + dmId).apply();

                File itemDir = new File(getOfflineRoot(), safeId);
                deleteRecursive(itemDir);

                JSObject res = new JSObject();
                res.put("ok", true);
                res.put("id", safeId);
                call.resolve(res);
            } catch (Exception e) {
                call.reject("deleteDownload failed: " + e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void listDownloads(PluginCall call) {
        ioExecutor.execute(() -> {
            try {
                Context ctx = getContext();
                DownloadManager dm = (DownloadManager) ctx.getSystemService(Context.DOWNLOAD_SERVICE);
                File root = getOfflineRoot();
                File[] dirs = root.listFiles();
                JSArray items = new JSArray();
                if (dirs != null) {
                    for (File dir : dirs) {
                        if (!dir.isDirectory()) continue;
                        File stateFile = new File(dir, "state.json");
                        File metaFile = new File(dir, "meta.json");
                        if (!stateFile.exists() && !metaFile.exists()) continue;
                        items.put(buildItemStatus(dir.getName(), dir, dm));
                    }
                }
                JSObject res = new JSObject();
                res.put("items", items);
                call.resolve(res);
            } catch (Exception e) {
                call.reject("listDownloads failed: " + e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void saveDownloadSidecar(PluginCall call) {
        String safeId = sanitizeSegment(call.getString("id"));
        String safeName = sanitizeSegment(call.getString("name"));
        String content = call.getString("content");
        if (safeId.isEmpty() || safeName.isEmpty() || content == null) {
            call.reject("invalid_sidecar_params");
            return;
        }
        ioExecutor.execute(() -> {
            try {
                File dir = getItemDir(safeId);
                File target = new File(dir, safeName);
                writeTextFile(target, content);
                JSObject res = new JSObject();
                res.put("ok", true);
                res.put("localPath", target.getAbsolutePath());
                call.resolve(res);
            } catch (Exception e) {
                call.reject("saveDownloadSidecar failed: " + e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void readDownloadSidecar(PluginCall call) {
        String safeId = sanitizeSegment(call.getString("id"));
        String safeName = sanitizeSegment(call.getString("name"));
        if (safeId.isEmpty() || safeName.isEmpty()) {
            call.reject("invalid_sidecar_params");
            return;
        }
        ioExecutor.execute(() -> {
            try {
                File target = new File(new File(getOfflineRoot(), safeId), safeName);
                JSObject res = new JSObject();
                res.put("content", target.isFile() ? readTextFile(target) : null);
                call.resolve(res);
            } catch (Exception e) {
                call.reject("readDownloadSidecar failed: " + e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void cacheDownloadImage(PluginCall call) {
        String safeId = sanitizeSegment(call.getString("id"));
        String safeName = sanitizeSegment(call.getString("name", "poster.jpg"));
        String imageUrl = call.getString("url");
        if (safeId.isEmpty() || safeName.isEmpty() || imageUrl == null || (!imageUrl.startsWith("http://") && !imageUrl.startsWith("https://"))) {
            call.reject("invalid_image_params");
            return;
        }
        ioExecutor.execute(() -> {
            try {
                File dir = getItemDir(safeId);
                File dest = new File(dir, safeName);
                HttpURLConnection conn = openWithRedirects(imageUrl, false);
                try {
                    int code = conn.getResponseCode();
                    if (code < 200 || code >= 300) {
                        call.reject("image_http_" + code);
                        return;
                    }
                    try (InputStream in = new BufferedInputStream(conn.getInputStream());
                         FileOutputStream out = new FileOutputStream(dest)) {
                        byte[] buf = new byte[16 * 1024];
                        int n;
                        long written = 0;
                        while ((n = in.read(buf)) >= 0) {
                            written += n;
                            if (written > 10 * 1024 * 1024) {
                                dest.delete();
                                call.reject("image_too_large");
                                return;
                            }
                            out.write(buf, 0, n);
                        }
                    }
                } finally {
                    conn.disconnect();
                }
                JSObject res = new JSObject();
                res.put("localPath", dest.getAbsolutePath());
                if (mediaServer != null) {
                    res.put("streamUrl", mediaServer.urlFor(safeId + "/" + safeName));
                }
                call.resolve(res);
            } catch (Exception e) {
                call.reject("cacheDownloadImage failed: " + e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void getOfflineMedia(PluginCall call) {
        String safeId = sanitizeSegment(call.getString("id"));
        if (safeId.isEmpty()) {
            call.reject("invalid_id");
            return;
        }
        ioExecutor.execute(() -> {
            try {
                File itemDir = new File(getOfflineRoot(), safeId);
                JSONObject st = readJsonFile(new File(itemDir, "state.json"));
                String filename = sanitizeSegment(st.optString("filename", "video.mp4"));
                File video = new File(itemDir, filename);
                JSObject res = new JSObject();
                res.put("exists", video.isFile() && video.length() > 0);
                res.put("localPath", video.getAbsolutePath());
                res.put("sizeBytes", video.isFile() ? video.length() : 0L);
                if (video.isFile() && mediaServer != null) {
                    res.put("streamUrl", mediaServer.urlFor(safeId + "/" + filename));
                }
                call.resolve(res);
            } catch (Exception e) {
                call.reject("getOfflineMedia failed: " + e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void getStorageInfo(PluginCall call) {
        ioExecutor.execute(() -> {
            try {
                File root = getOfflineRoot();
                long used = dirSize(root);
                StatFs stat = new StatFs(root.getAbsolutePath());
                JSObject res = new JSObject();
                res.put("usedBytes", used);
                res.put("freeBytes", stat.getAvailableBytes());
                res.put("totalBytes", stat.getTotalBytes());
                res.put("offlineDir", root.getAbsolutePath());
                call.resolve(res);
            } catch (Exception e) {
                call.reject("getStorageInfo failed: " + e.getMessage(), e);
            }
        });
    }

    private void onDownloadManagerEvent(long dmId) {
        String safeId = downloadPrefs().getString("id_" + dmId, null);
        if (safeId == null) return;
        File itemDir = new File(getOfflineRoot(), safeId);
        if (!itemDir.isDirectory()) return;
        DownloadManager dm = (DownloadManager) getContext().getSystemService(Context.DOWNLOAD_SERVICE);
        JSObject status = buildItemStatus(safeId, itemDir, dm);
        notifyListeners("downloadUpdate", status);
    }

    private JSObject buildItemStatus(String safeId, File itemDir, DownloadManager dm) {
        JSONObject st = readJsonFile(new File(itemDir, "state.json"));
        String filename = sanitizeSegment(st.optString("filename", "video.mp4"));
        String status = st.optString("status", "paused");
        long downloadedBytes = st.optLong("downloadedBytes", 0L);
        long totalBytes = st.optLong("totalBytes", 0L);
        long dmId = st.optLong("dmId", downloadPrefs().getLong("dm_" + safeId, -1L));
        String error = st.optString("error", "");
        String pauseReason = "";
        boolean stateChanged = false;

        if (dm != null && dmId > 0) {
            DownloadManager.Query q = new DownloadManager.Query().setFilterById(dmId);
            try (Cursor c = dm.query(q)) {
                if (c != null && c.moveToFirst()) {
                    int sCol = c.getColumnIndex(DownloadManager.COLUMN_STATUS);
                    int rCol = c.getColumnIndex(DownloadManager.COLUMN_REASON);
                    int dlCol = c.getColumnIndex(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR);
                    int totCol = c.getColumnIndex(DownloadManager.COLUMN_TOTAL_SIZE_BYTES);
                    int dmStatus = sCol >= 0 ? c.getInt(sCol) : -1;
                    int dmReason = rCol >= 0 ? c.getInt(rCol) : 0;
                    if (dlCol >= 0) downloadedBytes = Math.max(0L, c.getLong(dlCol));
                    if (totCol >= 0 && c.getLong(totCol) > 0) totalBytes = c.getLong(totCol);

                    if (dmStatus == DownloadManager.STATUS_RUNNING || dmStatus == DownloadManager.STATUS_PENDING) {
                        status = "downloading";
                    } else if (dmStatus == DownloadManager.STATUS_PAUSED) {
                        status = "paused";
                        if (dmReason == DownloadManager.PAUSED_QUEUED_FOR_WIFI) pauseReason = "waiting_wifi";
                        else if (dmReason == DownloadManager.PAUSED_WAITING_FOR_NETWORK) pauseReason = "waiting_network";
                        else pauseReason = "waiting";
                    } else if (dmStatus == DownloadManager.STATUS_SUCCESSFUL) {
                        status = "completed";
                        error = "";
                        stateChanged = true;
                    } else if (dmStatus == DownloadManager.STATUS_FAILED) {
                        status = "failed";
                        error = "dm_error_" + dmReason;
                        stateChanged = true;
                    }
                }
            } catch (Exception e) {
                Log.w(TAG, "DownloadManager query failed for " + safeId, e);
            }
        }

        File videoFile = new File(itemDir, filename);
        if ("completed".equals(status) && videoFile.isFile()) {
            long len = videoFile.length();
            if (len > 0) {
                downloadedBytes = len;
                totalBytes = Math.max(totalBytes, len);
            }
        }

        if (stateChanged) {
            try {
                st.put("status", status);
                st.put("downloadedBytes", downloadedBytes);
                st.put("totalBytes", totalBytes);
                st.put("error", error);
                st.put("updatedAt", System.currentTimeMillis());
                if ("completed".equals(status) || "failed".equals(status)) {
                    st.put("dmId", -1L);
                    downloadPrefs().edit().remove("dm_" + safeId).remove("id_" + dmId).apply();
                }
                writeTextFile(new File(itemDir, "state.json"), st.toString());
            } catch (Exception ignored) {}
        }

        JSObject out = new JSObject();
        out.put("id", safeId);
        out.put("status", status);
        out.put("filename", filename);
        out.put("downloadedBytes", downloadedBytes);
        out.put("totalBytes", totalBytes);
        out.put("progress", totalBytes > 0 ? Math.min(1.0, (double) downloadedBytes / (double) totalBytes) : ("completed".equals(status) ? 1.0 : 0.0));
        out.put("wifiOnly", st.optBoolean("wifiOnly", false));
        out.put("updatedAt", st.optLong("updatedAt", System.currentTimeMillis()));
        if (!error.isEmpty()) out.put("error", error);
        if (!pauseReason.isEmpty()) out.put("pauseReason", pauseReason);
        if (videoFile.isFile()) {
            out.put("localPath", videoFile.getAbsolutePath());
            if (mediaServer != null) {
                out.put("streamUrl", mediaServer.urlFor(safeId + "/" + filename));
            }
        }
        File posterFile = new File(itemDir, "poster.jpg");
        if (posterFile.isFile()) {
            out.put("posterPath", posterFile.getAbsolutePath());
            if (mediaServer != null) {
                out.put("posterUrl", mediaServer.urlFor(safeId + "/poster.jpg"));
            }
        }
        String metaRaw = readTextFile(new File(itemDir, "meta.json"));
        if (metaRaw != null) {
            out.put("metaJson", metaRaw);
        }
        return out;
    }

    // ==================== In-App APK Updater (Item 76b/c) ====================

    @PluginMethod
    public void canRequestPackageInstalls(PluginCall call) {
        boolean allowed = true;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            allowed = getContext().getPackageManager().canRequestPackageInstalls();
        }
        JSObject res = new JSObject();
        res.put("allowed", allowed);
        call.resolve(res);
    }

    @PluginMethod
    public void openInstallPermissionSettings(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Intent intent = new Intent(
                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:" + getContext().getPackageName())
            );
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
        }
        JSObject res = new JSObject();
        res.put("opened", true);
        call.resolve(res);
    }

    @PluginMethod
    public void cancelApkUpdate(PluginCall call) {
        apkCancelled.set(true);
        JSObject res = new JSObject();
        res.put("ok", true);
        call.resolve(res);
    }

    @PluginMethod
    public void downloadAndInstallApk(PluginCall call) {
        String url = call.getString("url");
        String expectedSha = call.getString("sha256");
        if (url == null || !isAllowedApkUrl(url)) {
            call.reject("disallowed_apk_url");
            return;
        }
        if (expectedSha == null || !expectedSha.matches("^[0-9a-fA-F]{64}$")) {
            call.reject("invalid_sha256");
            return;
        }
        if (!apkDownloading.compareAndSet(false, true)) {
            call.reject("already_downloading");
            return;
        }
        apkCancelled.set(false);
        String wantHash = expectedSha.toLowerCase(Locale.US);

        ioExecutor.execute(() -> {
            File dir = new File(getContext().getCacheDir(), APK_DIR_NAME);
            if (!dir.exists()) dir.mkdirs();
            File partFile = new File(dir, APK_FILE_NAME + ".part");
            File apkFile = new File(dir, APK_FILE_NAME);
            try {
                // Reuse already-verified cached APK if hash matches
                if (apkFile.isFile() && sha256OfFile(apkFile).equals(wantHash)) {
                    finishInstallFlow(call, apkFile);
                    return;
                }

                if (partFile.exists()) partFile.delete();
                emitApkProgress("downloading", 0, 0, 0);

                HttpURLConnection conn = openWithRedirects(url, true);
                try {
                    int code = conn.getResponseCode();
                    if (code < 200 || code >= 300) {
                        emitApkProgress("error", 0, 0, 0);
                        call.reject("http_" + code);
                        return;
                    }
                    long total = Build.VERSION.SDK_INT >= Build.VERSION_CODES.N
                        ? conn.getContentLengthLong()
                        : conn.getContentLength();
                    MessageDigest md = MessageDigest.getInstance("SHA-256");
                    long received = 0;
                    long lastEmit = 0;
                    try (InputStream in = new BufferedInputStream(conn.getInputStream());
                         FileOutputStream out = new FileOutputStream(partFile)) {
                        byte[] buf = new byte[32 * 1024];
                        int n;
                        while ((n = in.read(buf)) >= 0) {
                            if (apkCancelled.get()) {
                                partFile.delete();
                                emitApkProgress("cancelled", received, total, 0);
                                call.reject("cancelled");
                                return;
                            }
                            out.write(buf, 0, n);
                            md.update(buf, 0, n);
                            received += n;
                            long now = System.currentTimeMillis();
                            if (now - lastEmit >= 200) {
                                lastEmit = now;
                                int pct = total > 0 ? (int) Math.min(99, (received * 100L) / total) : 0;
                                emitApkProgress("downloading", received, total, pct);
                            }
                        }
                    }

                    emitApkProgress("verifying", received, total, 100);
                    String actualHash = bytesToHex(md.digest());
                    if (!actualHash.equals(wantHash)) {
                        partFile.delete();
                        emitApkProgress("error", received, total, 0);
                        call.reject("sha256_mismatch");
                        return;
                    }
                } finally {
                    conn.disconnect();
                }

                if (apkFile.exists()) apkFile.delete();
                if (!partFile.renameTo(apkFile)) {
                    throw new IOException("failed to finalize update.apk");
                }
                emitApkProgress("ready", apkFile.length(), apkFile.length(), 100);
                finishInstallFlow(call, apkFile);
            } catch (Exception e) {
                partFile.delete();
                emitApkProgress("error", 0, 0, 0);
                call.reject("apk_download_failed: " + e.getMessage(), e);
            } finally {
                apkDownloading.set(false);
            }
        });
    }

    @PluginMethod
    public void installCachedApk(PluginCall call) {
        String expectedSha = call.getString("sha256");
        ioExecutor.execute(() -> {
            try {
                File apkFile = new File(new File(getContext().getCacheDir(), APK_DIR_NAME), APK_FILE_NAME);
                if (!apkFile.isFile()) {
                    call.reject("no_cached_apk");
                    return;
                }
                if (expectedSha != null && expectedSha.matches("^[0-9a-fA-F]{64}$")) {
                    if (!sha256OfFile(apkFile).equals(expectedSha.toLowerCase(Locale.US))) {
                        apkFile.delete();
                        call.reject("sha256_mismatch");
                        return;
                    }
                }
                finishInstallFlow(call, apkFile);
            } catch (Exception e) {
                call.reject("install_failed: " + e.getMessage(), e);
            }
        });
    }

    private void finishInstallFlow(PluginCall call, File apkFile) {
        Context ctx = getContext();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !ctx.getPackageManager().canRequestPackageInstalls()) {
            Intent perm = new Intent(
                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:" + ctx.getPackageName())
            );
            perm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(perm);
            JSObject res = new JSObject();
            res.put("status", "needs_permission");
            res.put("apkPath", apkFile.getAbsolutePath());
            call.resolve(res);
            return;
        }
        launchApkInstaller(ctx, apkFile);
        JSObject res = new JSObject();
        res.put("status", "installing");
        res.put("apkPath", apkFile.getAbsolutePath());
        call.resolve(res);
    }

    private static void launchApkInstaller(Context ctx, File apkFile) {
        Intent intent = new Intent(Intent.ACTION_VIEW);
        Uri uri;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            uri = FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".fileprovider", apkFile);
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        } else {
            uri = Uri.fromFile(apkFile);
        }
        intent.setDataAndType(uri, "application/vnd.android.package-archive");
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        ctx.startActivity(intent);
    }

    private void emitApkProgress(String stage, long received, long total, int percent) {
        JSObject ev = new JSObject();
        ev.put("stage", stage);
        ev.put("receivedBytes", received);
        ev.put("totalBytes", total);
        ev.put("percent", percent);
        notifyListeners("apkUpdateProgress", ev);
    }

    private static boolean isAllowedApkUrl(String rawUrl) {
        try {
            URL u = new URL(rawUrl);
            if (!"https".equalsIgnoreCase(u.getProtocol())) return false;
            String host = u.getHost().toLowerCase(Locale.US);
            return host.equals("github.com")
                || host.equals("pinkel-kinkel.github.io")
                || host.endsWith(".githubusercontent.com");
        } catch (Exception e) {
            return false;
        }
    }

    private static HttpURLConnection openWithRedirects(String initialUrl, boolean restrictApkHosts) throws IOException {
        String current = initialUrl;
        for (int i = 0; i <= MAX_REDIRECTS; i++) {
            if (restrictApkHosts && !isAllowedApkUrl(current)) {
                throw new IOException("Disallowed redirect host: " + current);
            }
            HttpURLConnection conn = (HttpURLConnection) new URL(current).openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(15000);
            conn.setReadTimeout(30000);
            conn.setRequestProperty("User-Agent", "AbsoluteCinema-Android/1.0");
            int code = conn.getResponseCode();
            if (code >= 300 && code < 400) {
                String loc = conn.getHeaderField("Location");
                conn.disconnect();
                if (loc == null || loc.isEmpty()) throw new IOException("Empty redirect");
                current = new URL(new URL(current), loc).toString();
                continue;
            }
            return conn;
        }
        throw new IOException("Too many redirects");
    }

    // ==================== File / Crypto Helpers ====================

    private static String sha256OfFile(File file) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        try (InputStream in = new BufferedInputStream(new FileInputStream(file))) {
            byte[] buf = new byte[32 * 1024];
            int n;
            while ((n = in.read(buf)) >= 0) {
                md.update(buf, 0, n);
            }
        }
        return bytesToHex(md.digest());
    }

    private static String bytesToHex(byte[] bytes) {
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) {
            sb.append(String.format(Locale.US, "%02x", b & 0xff));
        }
        return sb.toString();
    }

    private static void writeTextFile(File file, String content) throws IOException {
        File parent = file.getParentFile();
        if (parent != null && !parent.exists()) parent.mkdirs();
        File tmp = new File(parent, file.getName() + ".tmp");
        try (FileOutputStream out = new FileOutputStream(tmp)) {
            out.write(content.getBytes(StandardCharsets.UTF_8));
        }
        if (file.exists()) file.delete();
        if (!tmp.renameTo(file)) {
            try (FileOutputStream out = new FileOutputStream(file)) {
                out.write(content.getBytes(StandardCharsets.UTF_8));
            }
            tmp.delete();
        }
    }

    private static String readTextFile(File file) {
        if (!file.isFile()) return null;
        try (FileInputStream in = new FileInputStream(file)) {
            byte[] data = new byte[(int) Math.min(file.length(), 8 * 1024 * 1024)];
            int offset = 0;
            while (offset < data.length) {
                int n = in.read(data, offset, data.length - offset);
                if (n < 0) break;
                offset += n;
            }
            return new String(data, 0, offset, StandardCharsets.UTF_8);
        } catch (IOException e) {
            return null;
        }
    }

    private static JSONObject readJsonFile(File file) {
        String raw = readTextFile(file);
        if (raw == null || raw.isEmpty()) return new JSONObject();
        try {
            return new JSONObject(raw);
        } catch (JSONException e) {
            return new JSONObject();
        }
    }

    private static void deleteRecursive(File target) {
        if (target == null || !target.exists()) return;
        if (target.isDirectory()) {
            File[] kids = target.listFiles();
            if (kids != null) {
                for (File k : kids) deleteRecursive(k);
            }
        }
        target.delete();
    }

    private static long dirSize(File target) {
        if (target == null || !target.exists()) return 0L;
        if (target.isFile()) return target.length();
        long sum = 0L;
        File[] kids = target.listFiles();
        if (kids != null) {
            for (File k : kids) sum += dirSize(k);
        }
        return sum;
    }
}
