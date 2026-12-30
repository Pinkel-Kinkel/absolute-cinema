package app.cinema.player;

import android.app.ActivityManager;
import android.content.Intent;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.drawable.GradientDrawable;
import android.util.Log;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.text.TextUtils;
import android.net.Uri;
import android.os.Bundle;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.ResultReceiver;
import android.view.Gravity;
import android.view.Display;
import android.view.KeyEvent;
import android.view.WindowManager;
import android.widget.FrameLayout;
import android.widget.TextView;
import androidx.activity.OnBackPressedCallback;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import androidx.media3.common.C;
import androidx.media3.exoplayer.DefaultRenderersFactory;
import androidx.media3.common.AudioAttributes;
import androidx.media3.common.Format;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MediaMetadata;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.common.TrackSelectionOverride;
import androidx.media3.common.Tracks;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.datasource.DefaultDataSource;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.datasource.HttpDataSource;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.ExoPlaybackException;
import androidx.media3.exoplayer.DefaultLoadControl;
import androidx.media3.exoplayer.DecoderReuseEvaluation;
import androidx.media3.exoplayer.analytics.AnalyticsListener;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
import androidx.media3.exoplayer.upstream.DefaultAllocator;
import androidx.media3.ui.AspectRatioFrameLayout;
import androidx.media3.ui.CaptionStyleCompat;
import androidx.media3.ui.PlayerView;
import androidx.media3.ui.SubtitleView;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicReference;
import org.json.JSONArray;
import org.json.JSONObject;

/** Native MediaCodec playback, with remote keys handled before the controller consumes them. */
@UnstableApi
public class NativePlayerActivity extends AppCompatActivity {
    private static final String TAG = "NativePlayer";
    public static final int RESULT_PROGRESS = 0;
    public static final int RESULT_FINAL = 1;

    private static final int MIN_BUFFER_MB = 32;
    private static final int MAX_BUFFER_MB = 96;
    private static final int FALLBACK_BUFFER_MB = 48;
    private static final int MAX_IO_RETRIES = 3;
    private static final int MAX_TOTAL_IO_RETRIES = 6;
    private static final int MAX_SUBTITLE_BYTES = 8 * 1024 * 1024;

    private static final AtomicReference<String> ACTIVE_SESSION_ID = new AtomicReference<>(null);

    public static boolean isSessionActive(String id) {
        return id != null && id.equals(ACTIVE_SESSION_ID.get());
    }

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final List<File> subtitleFiles = new ArrayList<>();
    private final List<MediaItem.SubtitleConfiguration> subtitles = new ArrayList<>();
    private JSONObject request;
    private File requestFile;
    private String sessionId;
    private ResultReceiver progressReceiver;
    private Thread.UncaughtExceptionHandler previousUncaughtHandler;
    private Thread.UncaughtExceptionHandler installedUncaughtHandler;
    // what the TV is really doing, reported back to the app (decoder, picture, dropped frames, stalls)
    private String diagDecoder = "";
    private String diagVideo = "";
    private String diagAudio = "";
    private long diagDropped = 0;
    private int diagStalls = 0;
    private int targetBufferMb = FALLBACK_BUFFER_MB;
    // MKV files often carry no frame rate: it is measured from the first frames' timestamps instead
    private float knownFps = 0f;
    private volatile boolean fpsMeasured = false;
    private long lastPtsUs = -1;
    private final java.util.ArrayList<Long> ptsDeltas = new java.util.ArrayList<>();
    private int ioRetries = 0;
    private int totalIoRetries = 0;
    private Runnable pendingRetry;
    private DefaultAllocator allocator;
    private FrameLayout root;
    private LinearLayout controls;
    private LinearLayout buttonRow;
    private ScrollView trackMenu;
    private final List<TextView> buttons = new ArrayList<>();
    private final List<TextView> menuButtons = new ArrayList<>();
    private TextView playButton;
    private TextView subsButton;
    private TextView actionButton;
    private String lastPlayLabel = "";
    private String lastActionLabel = "";
    private Timeline timeline;
    private View menuReturnFocus;
    private boolean controlsVisible;
    private boolean next;
    private long introStart = -1;
    private long introEnd = -1;
    private long creditsMs = -1;
    private String nextTitle = "";
    private int actionKind; // 0: none, 1: intro, 2: next
    private final Runnable hideControls = () -> {
        try {
            if (isFinishing() || isDestroyed()) return;
            hideControls();
        } catch (Throwable t) {
            handleActivityException("hide_controls", t);
        }
    };
    private final Runnable updateUi = new Runnable() {
        @Override public void run() {
            try {
                if (player == null || isFinishing() || isDestroyed()) return;
                refreshControls();
                // Redraw timeline 4x/sec only while controls are visible; poll 1x/sec when hidden for skip/next prompts.
                handler.postDelayed(this, controlsVisible ? 250 : 1000);
            } catch (Throwable t) {
                handleActivityException("update_ui", t);
            }
        }
    };
    private PlayerView playerView;
    private ExoPlayer player;
    private long positionMs;
    private long durationMs;
    private boolean playWhenReady = true;
    private boolean ended;
    private boolean resultSent;
    private int subtitleIndex = -1;
    private String error;
    private String errorCode;
    private Tracks lastTracks = Tracks.EMPTY;
    private boolean audioRetryAttempted;
    private TrackSelectionOverride recoveredAudio;
    private int originalDisplayModeId;
    private boolean displayModeChanged;

    private final Runnable progress = new Runnable() {
        @Override
        public void run() {
            try {
                if (player == null || isFinishing() || isDestroyed()) return;
                sendProgress();
                handler.postDelayed(this, 10000);
            } catch (Throwable t) {
                handleActivityException("progress", t);
            }
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        installUncaughtExceptionHandler();
        try {
            Intent intent = getIntent();
            sessionId = intent != null ? intent.getStringExtra("sessionId") : null;
            if (sessionId != null) ACTIVE_SESSION_ID.set(sessionId);
            progressReceiver = intent != null ? intent.getParcelableExtra("progressReceiver") : null;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                try {
                    Window w = getWindow();
                    if (w != null && w.getAttributes() != null) {
                        originalDisplayModeId = w.getAttributes().preferredDisplayModeId;
                    }
                } catch (Throwable ignored) {}
            }
            Window w = getWindow();
            if (w != null) {
                w.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
                    | WindowManager.LayoutParams.FLAG_FULLSCREEN);
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                    try {
                        WindowManager.LayoutParams lp = w.getAttributes();
                        if (lp != null) {
                            lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
                            w.setAttributes(lp);
                        }
                    } catch (Throwable ignored) {}
                }
                w.setLayout(WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.MATCH_PARENT);
                WindowCompat.setDecorFitsSystemWindows(w, false);
            }
            hideSystemBars();
            getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
                @Override
                public void handleOnBackPressed() {
                    try {
                        // Back first hides the controls (like every TV player); with them hidden it leaves
                        if (trackMenu != null) closeTrackMenu();
                        else if (controlsVisible) hideControls();
                        else finish();
                    } catch (Throwable t) {
                        handleActivityException("back_pressed", t);
                    }
                }
            });
            String path = intent != null ? intent.getStringExtra("requestPath") : null;
            if (path == null || path.isEmpty()) throw new IllegalArgumentException("missing_request_path");
            requestFile = new File(path);
            request = readRequest(requestFile);
            String urlStr = request.optString("url", "");
            Uri uri = Uri.parse(urlStr);
            if (uri == null || (!"http".equalsIgnoreCase(uri.getScheme()) && !"https".equalsIgnoreCase(uri.getScheme()))) {
                throw new IllegalArgumentException("invalid_url_scheme");
            }
            positionMs = Math.max(0, request.optLong("startMs", 0));
            if (savedInstanceState != null) {
                positionMs = savedInstanceState.getLong("positionMs", positionMs);
                durationMs = savedInstanceState.getLong("durationMs", 0);
                playWhenReady = savedInstanceState.getBoolean("playWhenReady", true);
                audioRetryAttempted = savedInstanceState.getBoolean("audioRetryAttempted", false);
            }
            JSONObject intro = request.optJSONObject("skipIntro");
            if (intro != null) {
                introStart = intro.optLong("startMs", -1);
                introEnd = intro.optLong("endMs", -1);
                if (introStart < 0 || introEnd <= introStart) introStart = introEnd = -1;
            }
            creditsMs = request.optLong("creditsMs", -1);
            nextTitle = request.optString("nextTitle", "").trim();
            prepareSubtitles();
            if (savedInstanceState != null) {
                int savedSub = savedInstanceState.getInt("subtitleIndex", subtitleIndex);
                subtitleIndex = (savedSub >= 0 && savedSub < subtitles.size()) ? savedSub : -1;
            }
            createPlayerView();
        } catch (Throwable t) {
            Log.e(TAG, "onCreate failed", t);
            failAndFinish("native_player_invalid_request", t.getClass().getSimpleName());
        }
    }

    private void installUncaughtExceptionHandler() {
        try {
            previousUncaughtHandler = Thread.getDefaultUncaughtExceptionHandler();
            installedUncaughtHandler = (thread, throwable) -> {
                boolean isMain = thread == Looper.getMainLooper().getThread();
                if (!isMain && !isFinishing() && !isDestroyed() && isPlayerRelatedThrowable(thread, throwable)) {
                    Log.e(TAG, "Caught background playback exception on " + thread.getName(), throwable);
                    final String code = throwable != null ? throwable.getClass().getSimpleName() : "UNKNOWN";
                    handler.post(() -> failAndFinish("native_player_uncaught_" + code, code));
                    return;
                }
                try {
                    String code = throwable != null ? throwable.getClass().getSimpleName() : "UNKNOWN";
                    if (error == null) error = "native_player_uncaught_" + code;
                    if (errorCode == null) errorCode = code;
                    sendFinalResult();
                    if (sessionId != null) ACTIVE_SESSION_ID.compareAndSet(sessionId, null);
                } catch (Throwable ignored) {}
                if (previousUncaughtHandler != null) {
                    previousUncaughtHandler.uncaughtException(thread, throwable);
                }
            };
            Thread.setDefaultUncaughtExceptionHandler(installedUncaughtHandler);
        } catch (Throwable ignored) {}
    }

    private void restoreUncaughtExceptionHandler() {
        try {
            if (installedUncaughtHandler != null
                    && Thread.getDefaultUncaughtExceptionHandler() == installedUncaughtHandler) {
                Thread.setDefaultUncaughtExceptionHandler(previousUncaughtHandler);
            }
            installedUncaughtHandler = null;
        } catch (Throwable ignored) {}
    }

    private static boolean isPlayerRelatedThrowable(Thread thread, Throwable throwable) {
        if (thread != null && thread.getName() != null) {
            String name = thread.getName();
            if (name.contains("ExoPlayer") || name.contains("MediaCodec") || name.contains("Playback")) {
                return true;
            }
        }
        Throwable cur = throwable;
        int depth = 0;
        while (cur != null && depth++ < 6) {
            StackTraceElement[] frames = cur.getStackTrace();
            if (frames != null) {
                for (StackTraceElement el : frames) {
                    String cls = el.getClassName();
                    if (cls.startsWith("app.cinema.player.")
                            || cls.startsWith("androidx.media3.")
                            || cls.startsWith("android.media.")) {
                        return true;
                    }
                }
            }
            cur = cur.getCause();
        }
        return false;
    }

    private void handleActivityException(String where, Throwable t) {
        Log.e(TAG, "Unhandled exception in " + where, t);
        String code = t != null ? t.getClass().getSimpleName() : "UNKNOWN";
        failAndFinish("native_player_exception_" + where, code);
    }

    private void failAndFinish(String err, String code) {
        if (error == null) {
            error = (err != null && !err.isEmpty()) ? err : "native_player_error";
        }
        if (errorCode == null) {
            errorCode = (code != null && !code.isEmpty()) ? code : error;
        }
        if (!isFinishing()) {
            finish();
        } else if (!resultSent) {
            sendFinalResult();
        }
    }

    private int dp(float value) { return Math.round(value * getResources().getDisplayMetrics().density); }

    private void createPlayerView() {
        root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);
        root.setFitsSystemWindows(false);
        root.setFocusable(true);
        root.setFocusableInTouchMode(true);
        playerView = new PlayerView(this);
        playerView.setBackgroundColor(Color.BLACK);
        playerView.setFitsSystemWindows(false);
        playerView.setResizeMode(AspectRatioFrameLayout.RESIZE_MODE_FIT);
        playerView.setUseController(false);
        playerView.setControllerAutoShow(false);
        playerView.setKeepContentOnPlayerReset(true);
        playerView.setFocusable(false);
        playerView.setDescendantFocusability(ViewGroup.FOCUS_BLOCK_DESCENDANTS);
        playerView.setShowBuffering(PlayerView.SHOW_BUFFERING_WHEN_PLAYING);
        root.addView(playerView, new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        controls = new LinearLayout(this);
        controls.setOrientation(LinearLayout.VERTICAL);
        controls.setLayoutDirection(View.LAYOUT_DIRECTION_LTR);
        controls.setBackground(new GradientDrawable(GradientDrawable.Orientation.TOP_BOTTOM,
            new int[] {Color.TRANSPARENT, 0xE6000000, 0xF5000000}));
        TextView heading = new TextView(this);
        String title = request != null ? request.optString("title", "") : "";
        String subtitle = request != null ? request.optString("subtitle", "") : "";
        heading.setText(title + (subtitle.isEmpty() ? "" : "\n" + subtitle));
        heading.setTextColor(Color.WHITE);
        heading.setTextSize(23);
        heading.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        heading.setMaxLines(2);
        heading.setEllipsize(TextUtils.TruncateAt.END);
        heading.setTextDirection(View.TEXT_DIRECTION_FIRST_STRONG);
        heading.setTextAlignment(View.TEXT_ALIGNMENT_TEXT_START);
        heading.setPadding(0, dp(32), 0, dp(8));
        controls.addView(heading, new LinearLayout.LayoutParams(-1, -2));
        timeline = new Timeline();
        controls.addView(timeline, new LinearLayout.LayoutParams(-1, dp(62)));
        buttonRow = new LinearLayout(this);
        buttonRow.setOrientation(LinearLayout.HORIZONTAL);
        // Hebrew: the row reads right to left (Play/Pause on the right), like the rest of the app
        buttonRow.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        controls.addView(buttonRow, new LinearLayout.LayoutParams(-1, dp(56)));
        playButton = addControl("Ⅱ  השהה", () -> {
            ExoPlayer p = player;
            if (p != null) p.setPlayWhenReady(!p.getPlayWhenReady());
            refreshControls();
        });
        addControl("−10", () -> seekBy(-10000));
        addControl("+10", () -> seekBy(10000));
        subsButton = addControl("כתוביות", () -> openTrackMenu(true));
        addControl("שמע", () -> openTrackMenu(false));
        if (!nextTitle.isEmpty()) addControl("הפרק הבא", this::finishNext);
        root.addView(controls, new FrameLayout.LayoutParams(-1, -2, Gravity.BOTTOM));
        actionButton = makeButton("", () -> {
            if (actionKind == 1) seekTo(introEnd);
            else if (actionKind == 2) finishNext();
        });
        actionButton.setMaxWidth((int) (getResources().getDisplayMetrics().widthPixels * .50f));
        actionButton.setVisibility(View.GONE);
        root.addView(actionButton, new FrameLayout.LayoutParams(-2, dp(56), Gravity.BOTTOM | Gravity.RIGHT));
        root.addOnLayoutChangeListener((v, l, t, r, b, ol, ot, or, ob) -> {
            try {
                int width = r - l;
                int height = b - t;
                int safeX = Math.round(width * .05f);
                int safeY = Math.round(height * .05f);
                if (controls != null && (controls.getPaddingLeft() != safeX || controls.getPaddingBottom() != safeY))
                    controls.setPadding(safeX, dp(12), safeX, safeY);
                if (width > 0 && actionButton != null) actionButton.setMaxWidth(Math.round(width * .50f));
                placeActionButton();
            } catch (Throwable ignored) {}
        });
        SubtitleView captions = playerView.getSubtitleView();
        if (captions != null) {
            captions.setApplyEmbeddedStyles(false);
            captions.setApplyEmbeddedFontSizes(false);
            captions.setStyle(new CaptionStyleCompat(Color.WHITE, Color.TRANSPARENT, Color.TRANSPARENT,
                CaptionStyleCompat.EDGE_TYPE_OUTLINE, Color.BLACK, Typeface.DEFAULT_BOLD));
            captions.setFractionalTextSize(0.055f);
            captions.setBottomPaddingFraction(0.10f);
        }
        setContentView(root);
        showControls();
    }

    private TextView makeButton(String label, Runnable action) {
        TextView view = new TextView(this);
        view.setText(label != null ? label : "");
        view.setTextSize(17);
        view.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        view.setGravity(Gravity.CENTER);
        view.setTextDirection(View.TEXT_DIRECTION_FIRST_STRONG);
        view.setSingleLine(true);
        view.setEllipsize(TextUtils.TruncateAt.END);
        view.setPadding(dp(12), 0, dp(12), 0);
        view.setFocusable(true);
        view.setFocusableInTouchMode(true);
        view.setOnClickListener(v -> {
            try {
                if (action != null) action.run();
                resetHideTimer();
            } catch (Throwable t) {
                handleActivityException("button_click", t);
            }
        });
        view.setOnFocusChangeListener((v, focused) -> {
            try {
                paintButton(view, focused);
            } catch (Throwable ignored) {}
        });
        paintButton(view, false);
        return view;
    }

    private void paintButton(TextView view, boolean focused) {
        GradientDrawable pill = new GradientDrawable();
        pill.setColor(focused ? Color.WHITE : 0xCC22222A);
        pill.setCornerRadius(dp(28));
        pill.setStroke(dp(focused ? 2 : 1), focused ? Color.WHITE : 0xFF777777);
        view.setBackground(pill);
        view.setTextColor(focused ? Color.BLACK : Color.WHITE);
        view.setScaleX(focused ? 1.04f : 1f);
        view.setScaleY(focused ? 1.04f : 1f);
    }

    private TextView addControl(String label, Runnable action) {
        TextView button = makeButton(label, action);
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(0, -1, 1);
        params.setMargins(dp(4), 0, dp(4), 0);
        buttonRow.addView(button, params);
        buttons.add(button);
        return button;
    }

    private void resetHideTimer() {
        handler.removeCallbacks(hideControls);
        if (controlsVisible && trackMenu == null && !isFinishing() && !isDestroyed()) {
            handler.postDelayed(hideControls, 5000);
        }
    }

    private void showControls() {
        if (controls == null || isFinishing() || isDestroyed()) return;
        boolean wasHidden = !controlsVisible;
        controlsVisible = true;
        controls.setVisibility(View.VISIBLE);
        View curFocus = getCurrentFocus();
        if (trackMenu == null && playButton != null && (curFocus == null || curFocus == root
                || !curFocus.isShown())) playButton.requestFocus();
        if (wasHidden && player != null) {
            refreshControls();
            handler.removeCallbacks(updateUi);
            handler.postDelayed(updateUi, 250);
        }
        placeActionButton();
        resetHideTimer();
    }

    private void hideControls() {
        if (controls == null || trackMenu != null) return;
        controlsVisible = false;
        controls.setVisibility(View.GONE);
        handler.removeCallbacks(hideControls);
        if (actionKind != 0 && actionButton != null) actionButton.requestFocus();
        else if (root != null) root.requestFocus(); // no invisible control can consume OK
        placeActionButton();
    }

    private void placeActionButton() {
        if (root == null || actionButton == null || controls == null) return;
        ViewGroup.LayoutParams raw = actionButton.getLayoutParams();
        if (!(raw instanceof FrameLayout.LayoutParams)) return;
        FrameLayout.LayoutParams p = (FrameLayout.LayoutParams) raw;
        int right = Math.round(root.getWidth() * .05f);
        int bottom = controlsVisible ? controls.getHeight() + dp(12) : Math.round(root.getHeight() * .05f);
        if (p.rightMargin != right || p.bottomMargin != bottom) {
            p.rightMargin = right;
            p.bottomMargin = bottom;
            actionButton.setLayoutParams(p);
        }
    }

    private void refreshControls() {
        ExoPlayer p = player;
        if (p == null || timeline == null || playButton == null || actionButton == null) return;
        capturePosition();
        if (controlsVisible) {
            timeline.invalidate();
            String playLabel = p.getPlayWhenReady() ? "Ⅱ  השהה" : "▶  נגן";
            if (!playLabel.equals(lastPlayLabel)) {
                lastPlayLabel = playLabel;
                playButton.setText(playLabel);
            }
        }
        long remaining = durationMs > 0 ? Math.max(0, durationMs - positionMs) : Long.MAX_VALUE;
        boolean hasNext = !nextTitle.isEmpty();
        long nextAt = creditsMs >= 0 ? creditsMs : (durationMs > 0 ? Math.max(0, durationMs - 45000) : Long.MAX_VALUE);
        int kind = introStart >= 0 && positionMs >= introStart && positionMs < introEnd ? 1
            : hasNext && (positionMs >= nextAt || remaining <= 8000) ? 2 : 0;
        boolean changed = actionKind != kind;
        boolean hadFocus = actionButton.hasFocus();
        actionKind = kind;
        int wantVis = kind == 0 || trackMenu != null ? View.GONE : View.VISIBLE;
        if (actionButton.getVisibility() != wantVis) actionButton.setVisibility(wantVis);
        String actionLabel = kind == 1 ? "דלג על הפתיח"
            : kind == 2 ? ("הפרק הבא" + (remaining <= 8000 ? " · " + ((remaining + 999) / 1000) : "") + " · " + nextTitle)
            : "";
        if (!actionLabel.equals(lastActionLabel)) {
            lastActionLabel = actionLabel;
            if (!actionLabel.isEmpty()) actionButton.setText(actionLabel);
        }
        if (controlsVisible || changed) placeActionButton();
        if (trackMenu == null) {
            if (changed && kind != 0) actionButton.requestFocus();
            else if (changed && hadFocus) {
                if (controlsVisible) playButton.requestFocus(); else if (root != null) root.requestFocus();
            }
        }
        // Countdown follows media time; pausing/buffering never skips the remaining picture.
        if (hasNext && durationMs > 0 && positionMs >= durationMs && p.isPlaying()) finishNext();
    }

    private void finishNext() {
        if (nextTitle.isEmpty() || resultSent) return;
        next = true;
        finish();
    }

    private void seekTo(long target) {
        ExoPlayer p = player;
        if (p == null) return;
        try {
            if (!p.isCurrentMediaItemSeekable()) return;
            long duration = p.getDuration();
            target = Math.max(0, target);
            if (duration != C.TIME_UNSET) target = Math.min(target, Math.max(0, duration));
            p.seekTo(target);
            refreshControls();
        } catch (Throwable ignored) {}
    }

    private void seekBy(long delta) {
        ExoPlayer p = player;
        if (p != null) {
            try {
                seekTo(p.getCurrentPosition() + delta);
            } catch (Throwable ignored) {}
        }
    }

    private String time(long millis) {
        long sec = Math.max(0, millis) / 1000;
        return sec >= 3600 ? String.format(java.util.Locale.US, "%d:%02d:%02d", sec / 3600, sec / 60 % 60, sec % 60)
            : String.format(java.util.Locale.US, "%d:%02d", sec / 60, sec % 60);
    }

    private class Timeline extends View {
        private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        Timeline() {
            super(NativePlayerActivity.this);
            setFocusable(true);
            setFocusableInTouchMode(true);
            setContentDescription("ציר זמן, ימינה או שמאלה לדילוג של עשר שניות");
            setOnFocusChangeListener((v, focused) -> invalidate());
        }
        @Override protected void onDraw(Canvas canvas) {
            super.onDraw(canvas);
            try {
                int viewWidth = getWidth();
                int viewHeight = getHeight();
                if (viewWidth <= 0 || viewHeight <= 0) return;
                float inset = dp(14), width = Math.max(0f, viewWidth - 2 * inset);
                paint.setColor(hasFocus() ? Color.WHITE : 0x882A2A2A);
                canvas.drawRoundRect(0, 0, viewWidth, viewHeight, dp(22), dp(22), paint);
                paint.setColor(hasFocus() ? 0xFFAAAAAA : 0xFF777777);
                canvas.drawRoundRect(inset, dp(12), inset + width, dp(20), dp(4), dp(4), paint);
                float fraction = durationMs > 0 ? Math.min(1f, Math.max(0f, (float) positionMs / durationMs)) : 0;
                paint.setColor(hasFocus() ? Color.BLACK : Color.WHITE);
                canvas.drawRoundRect(inset, dp(12), inset + width * fraction, dp(20), dp(4), dp(4), paint);
                canvas.drawCircle(inset + width * fraction, dp(16), dp(6), paint);
                paint.setTextSize(dp(16));
                paint.setTypeface(Typeface.DEFAULT_BOLD);
                canvas.drawText(time(positionMs), inset, dp(46), paint);
                String end = durationMs > 0 ? time(durationMs) : "--:--";
                canvas.drawText(end, viewWidth - inset - paint.measureText(end), dp(46), paint);
            } catch (Throwable ignored) {}
        }
    }

    private void openTrackMenu(boolean text) {
        ExoPlayer p = player;
        if (p == null || root == null || trackMenu != null || isFinishing() || isDestroyed()) return;
        try {
            menuReturnFocus = getCurrentFocus();
            handler.removeCallbacks(hideControls);
            trackMenu = new ScrollView(this);
            trackMenu.setFillViewport(false);
            trackMenu.setBackgroundColor(0xF5111111);
            LinearLayout list = new LinearLayout(this);
            list.setOrientation(LinearLayout.VERTICAL);
            list.setPadding(dp(18), dp(18), dp(18), dp(18));
            trackMenu.addView(list);
            menuButtons.clear();
            if (text) {
                addMenuOption(list, (subtitleIndex < 0 ? "✓ " : "") + "ללא כתוביות", () -> {
                    ExoPlayer cur = player;
                    if (cur == null) return;
                    subtitleIndex = -1;
                    try {
                        cur.setTrackSelectionParameters(cur.getTrackSelectionParameters().buildUpon()
                            .clearOverridesOfType(C.TRACK_TYPE_TEXT).setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true).build());
                    } catch (Throwable ignored) {}
                });
                int subCount = 0;
                for (int i = 0; i < subtitles.size(); i++) {
                    final int index = i;
                    MediaItem.SubtitleConfiguration sub = subtitles.get(i);
                    if (sub == null) continue;
                    subCount++;
                    String label = sub.label != null && !sub.label.isEmpty() ? sub.label : sub.language;
                    addMenuOption(list, (i == subtitleIndex ? "✓ " : "") + (label == null || label.isEmpty() ? "כתוביות " + (i + 1) : label), () -> {
                        ExoPlayer cur = player;
                        if (cur == null) return;
                        subtitleIndex = index;
                        try {
                            selectSubtitle(cur.getCurrentTracks());
                        } catch (Throwable ignored) {}
                    });
                }
                if (subCount == 0) {
                    addMenuOption(list, "אין כתוביות זמינות", () -> {});
                }
            } else {
                Tracks currentTracks = null;
                try {
                    currentTracks = p.getCurrentTracks();
                } catch (Throwable ignored) {}
                int audioCount = 0;
                if (currentTracks != null && currentTracks.getGroups() != null) {
                    for (Tracks.Group group : currentTracks.getGroups()) {
                        if (group == null || group.getType() != C.TRACK_TYPE_AUDIO) continue;
                        for (int i = 0; i < group.length; i++) {
                            if (!group.isTrackSupported(i)) continue;
                            final int index = i;
                            Format format = group.getTrackFormat(i);
                            if (format == null) continue;
                            audioCount++;
                            String label = format.label != null && !format.label.isEmpty() ? format.label : format.language;
                            addMenuOption(list, (group.isTrackSelected(i) ? "✓ " : "") + (label == null || label.isEmpty() ? "שמע " + audioCount : label)
                                + (format.channelCount > 0 ? " · " + format.channelCount + "ch" : ""), () -> {
                                ExoPlayer cur = player;
                                if (cur == null) return;
                                try {
                                    recoveredAudio = new TrackSelectionOverride(group.getMediaTrackGroup(), index);
                                    cur.setTrackSelectionParameters(cur.getTrackSelectionParameters().buildUpon()
                                        .setTrackTypeDisabled(C.TRACK_TYPE_AUDIO, false).setOverrideForType(recoveredAudio).build());
                                } catch (Throwable ignored) {}
                            });
                        }
                    }
                }
                if (audioCount == 0) {
                    addMenuOption(list, "אין רצועות שמע זמינות", () -> {});
                }
            }
            addMenuOption(list, "חזרה", () -> {});
            int rw = root.getWidth() > 0 ? root.getWidth() : getResources().getDisplayMetrics().widthPixels;
            int rh = root.getHeight() > 0 ? root.getHeight() : getResources().getDisplayMetrics().heightPixels;
            FrameLayout.LayoutParams params = new FrameLayout.LayoutParams(
                Math.max(dp(240), Math.round(rw * .60f)), Math.max(dp(180), Math.round(rh * .70f)), Gravity.CENTER);
            root.addView(trackMenu, params);
            if (actionButton != null) actionButton.setVisibility(View.GONE);
            if (!menuButtons.isEmpty()) menuButtons.get(0).requestFocus();
        } catch (Throwable t) {
            Log.w(TAG, "openTrackMenu failed", t);
            closeTrackMenu();
        }
    }

    private void addMenuOption(LinearLayout list, String label, Runnable select) {
        TextView option = makeButton(label, () -> {
            if (player != null && select != null) {
                try { select.run(); } catch (Throwable ignored) {}
            }
            closeTrackMenu();
        });
        option.setGravity(Gravity.RIGHT | Gravity.CENTER_VERTICAL);
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(-1, dp(52));
        params.bottomMargin = dp(8);
        list.addView(option, params);
        menuButtons.add(option);
    }

    private void closeTrackMenu() {
        try {
            if (trackMenu == null) return;
            if (root != null) root.removeView(trackMenu);
            trackMenu = null;
            menuButtons.clear();
            showControls();
            if (menuReturnFocus != null && menuReturnFocus.isShown()) menuReturnFocus.requestFocus();
            else if (playButton != null) playButton.requestFocus();
            refreshControls();
        } catch (Throwable ignored) {
            trackMenu = null;
            menuButtons.clear();
        }
    }

    /** Sanitize subtitle VTT text; returns null if the text has no usable cue timings. */
    private static String sanitizeVtt(String raw) {
        if (raw == null) return null;
        String cleaned = raw.replace("\uFEFF", "").replace("\u0000", "");
        cleaned = cleaned.replace("\r\n", "\n").replace('\r', '\n').trim();
        if (cleaned.isEmpty() || !cleaned.contains("-->")) return null;
        if (cleaned.length() > MAX_SUBTITLE_BYTES) return null;
        if (!cleaned.startsWith("WEBVTT")) {
            cleaned = "WEBVTT\n\n" + cleaned;
        }
        return cleaned;
    }

    private void prepareSubtitles() {
        subtitles.clear();
        subtitleIndex = -1;
        if (request == null) return;
        JSONArray supplied = request.optJSONArray("subtitles");
        int requestedIndex = request.optInt("subtitleIndex", -1);
        if (supplied == null || supplied.length() == 0) return;
        File baseDir = (requestFile != null && requestFile.getParentFile() != null)
            ? requestFile.getParentFile() : getCacheDir();
        String baseName = requestFile != null ? requestFile.getName() : "native-sub";
        for (int i = 0; i < supplied.length(); i++) {
            try {
                JSONObject subtitle = supplied.optJSONObject(i);
                if (subtitle == null) continue;
                String vtt = sanitizeVtt(subtitle.optString("vtt", ""));
                if (vtt == null) continue;
                byte[] bytes = vtt.getBytes(StandardCharsets.UTF_8);
                if (bytes.length == 0 || bytes.length > MAX_SUBTITLE_BYTES) continue;
                int outIndex = subtitles.size();
                File file = new File(baseDir, baseName + ".subtitle." + outIndex + ".vtt");
                try (FileOutputStream out = new FileOutputStream(file)) {
                    out.write(bytes);
                }
                subtitleFiles.add(file);
                MediaItem.SubtitleConfiguration.Builder config = new MediaItem.SubtitleConfiguration.Builder(Uri.fromFile(file))
                    .setId("external-" + outIndex)
                    .setMimeType(MimeTypes.TEXT_VTT)
                    .setLabel(subtitle.optString("label", ""))
                    .setSelectionFlags(i == requestedIndex ? C.SELECTION_FLAG_DEFAULT : 0);
                String language = subtitle.optString("lang", "").trim();
                if (!language.isEmpty()) config.setLanguage(language);
                subtitles.add(config.build());
                if (i == requestedIndex) subtitleIndex = outIndex;
            } catch (Throwable ignored) {
                // Bad subtitle entry must never prevent video playback.
            }
        }
    }

    /** Compute a safe ExoPlayer buffer byte cap (~1/4 of app memory class, clamped 32-96 MB). */
    private int computeTargetBufferBytes() {
        int chosenMb = FALLBACK_BUFFER_MB;
        try {
            ActivityManager am = (ActivityManager) getSystemService(ACTIVITY_SERVICE);
            if (am != null) {
                if (am.isLowRamDevice()) {
                    chosenMb = MIN_BUFFER_MB;
                } else {
                    int memClassMb = am.getMemoryClass();
                    if (memClassMb > 0) {
                        chosenMb = Math.max(MIN_BUFFER_MB, Math.min(MAX_BUFFER_MB, memClassMb / 4));
                    }
                }
            }
        } catch (Throwable ignored) {
            chosenMb = FALLBACK_BUFFER_MB;
        }
        targetBufferMb = chosenMb;
        return chosenMb * 1024 * 1024;
    }

    private static int extractHttpStatusCode(Throwable t) {
        int depth = 0;
        while (t != null && depth++ < 10) {
            if (t instanceof HttpDataSource.InvalidResponseCodeException) {
                return ((HttpDataSource.InvalidResponseCodeException) t).responseCode;
            }
            t = t.getCause();
        }
        return -1;
    }

    private static boolean isRetryableNetworkError(PlaybackException failure) {
        if (failure == null) return false;
        int httpCode = extractHttpStatusCode(failure);
        if (httpCode > 0) {
            // Permanent client errors (403, 404, 410, 451, etc.) must fail immediately.
            return httpCode == 408 || httpCode == 429 || (httpCode >= 500 && httpCode < 600);
        }
        int code = failure.errorCode;
        return code == PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED
            || code == PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT
            || code == PlaybackException.ERROR_CODE_IO_UNSPECIFIED;
    }

    @Override
    protected void onStart() {
        super.onStart();
        if (request == null || playerView == null || isFinishing() || isDestroyed()) return;
        try {
            Map<String, String> headers = new HashMap<>();
            JSONObject suppliedHeaders = request.optJSONObject("headers");
            if (suppliedHeaders != null) {
                Iterator<String> keys = suppliedHeaders.keys();
                while (keys.hasNext()) {
                    String key = keys.next();
                    String val = suppliedHeaders.optString(key, null);
                    if (key != null && val != null) headers.put(key, val);
                }
            }
            DefaultHttpDataSource.Factory http = new DefaultHttpDataSource.Factory()
                .setAllowCrossProtocolRedirects(true)
                .setConnectTimeoutMs(10000)
                .setReadTimeoutMs(15000)
                .setDefaultRequestProperties(headers);
            DefaultDataSource.Factory data = new DefaultDataSource.Factory(this, http);
            // Default renderers use the device MediaCodec decoders; no software extensions are bundled.
            // a decoder that refuses the format (e.g. 10-bit HEVC) falls back to the next one on the device
            DefaultRenderersFactory renderers = new DefaultRenderersFactory(this).setEnableDecoderFallback(true);
            int targetBytes = computeTargetBufferBytes();
            allocator = new DefaultAllocator(true, C.DEFAULT_BUFFER_SEGMENT_SIZE);
            DefaultLoadControl loadControl = new DefaultLoadControl.Builder()
                .setAllocator(allocator)
                .setBufferDurationsMs(15000, 50000, 2000, 4000)
                .setTargetBufferBytes(targetBytes)
                .setPrioritizeTimeOverSizeThresholds(false)
                .setBackBuffer(0, false)
                .build();
            player = new ExoPlayer.Builder(this, renderers)
                .setMediaSourceFactory(new DefaultMediaSourceFactory(data))
                .setLoadControl(loadControl)
                .setSeekBackIncrementMs(10000)
                .setSeekForwardIncrementMs(10000)
                .build();
            player.setAudioAttributes(AudioAttributes.DEFAULT, true);
            player.setHandleAudioBecomingNoisy(true);
            player.setVideoScalingMode(C.VIDEO_SCALING_MODE_SCALE_TO_FIT);
            playerView.setPlayer(player);
            player.setTrackSelectionParameters(player.getTrackSelectionParameters().buildUpon()
                .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true)
                .setPreferredAudioLanguage(request.optString("audioLang", ""))
                .build());
            if (recoveredAudio != null) {
                player.setTrackSelectionParameters(player.getTrackSelectionParameters().buildUpon()
                    .setOverrideForType(recoveredAudio).build());
            }
            // back from the home screen: leaving restored 60 Hz, and the film's rate is not measured twice
            if (knownFps > 0) matchDisplayFrameRate(knownFps);
            // Leave Media3's surface frame-rate strategy at its default.
            player.addAnalyticsListener(new AnalyticsListener() {
                @Override
                public void onVideoInputFormatChanged(EventTime eventTime, Format format,
                        DecoderReuseEvaluation decoderReuseEvaluation) {
                    if (format == null) return;
                    try {
                        diagVideo = format.sampleMimeType + " " + format.codecs + " " + format.width + "x" + format.height
                            + " " + format.frameRate + "fps " + (format.bitrate > 0 ? format.bitrate / 1000 + "kbps" : "");
                        if (format.frameRate > 0) {
                            knownFps = format.frameRate;
                            matchDisplayFrameRate(format.frameRate);
                        }
                    } catch (Throwable ignored) {}
                }

                @Override
                public void onAudioInputFormatChanged(EventTime eventTime, Format format,
                        DecoderReuseEvaluation decoderReuseEvaluation) {
                    if (format == null) return;
                    try {
                        diagAudio = format.sampleMimeType + " " + format.channelCount + "ch " + format.sampleRate + "Hz";
                    } catch (Throwable ignored) {}
                }

                @Override
                public void onVideoDecoderInitialized(EventTime eventTime, String decoderName,
                        long initializedTimestampMs, long initializationDurationMs) {
                    if (decoderName != null) diagDecoder = decoderName;
                }

                @Override
                public void onDroppedVideoFrames(EventTime eventTime, int droppedFrames, long elapsedMs) {
                    diagDropped += droppedFrames;
                }
            });
            // the TV must show a 24 fps film at 24/48 Hz: at 50 or 60 Hz frames are held unevenly (judder,
            // looks like dropped frames). Without a frame rate in the file, measure it from the timestamps.
            player.setVideoFrameMetadataListener((presentationTimeUs, releaseTimeNs, fmt, mediaFormat) -> {
                try {
                    if (fpsMeasured || knownFps > 0) return;
                    if (lastPtsUs >= 0) {
                        long d = presentationTimeUs - lastPtsUs;
                        if (d > 5000 && d < 200000) ptsDeltas.add(d);
                    }
                    lastPtsUs = presentationTimeUs;
                    if (ptsDeltas.size() < 48) return;
                    fpsMeasured = true;
                    java.util.ArrayList<Long> sorted = new java.util.ArrayList<>(ptsDeltas);
                    ptsDeltas.clear();
                    java.util.Collections.sort(sorted);
                    long median = sorted.get(sorted.size() / 2);
                    if (median <= 0) return;
                    float fps = snapFps(1000000.0 / median);
                    handler.post(() -> {
                        try {
                            if (player == null || isFinishing() || isDestroyed()) return;
                            diagVideo = diagVideo + " measured=" + fps;
                            if (fps > 0) { knownFps = fps; matchDisplayFrameRate(fps); }
                        } catch (Throwable ignored) {}
                    });
                } catch (Throwable ignored) {}
            });
            player.addListener(new Player.Listener() {
                @Override
                public void onTracksChanged(Tracks tracks) {
                    try {
                        if (player == null || tracks == null) return;
                        if (!tracks.getGroups().isEmpty()) lastTracks = tracks;
                        selectSubtitle(tracks);
                    } catch (Throwable ignored) {}
                }

                @Override
                public void onPlaybackStateChanged(int state) {
                    try {
                        ExoPlayer p = player;
                        if (p == null || isFinishing() || isDestroyed()) return;
                        if (state == Player.STATE_BUFFERING && p.getCurrentPosition() > 3000) diagStalls++;
                        if (state == Player.STATE_READY) ioRetries = 0;
                        if (state == Player.STATE_ENDED) {
                            ended = true;
                            next = !nextTitle.isEmpty();
                            finish();
                        }
                    } catch (Throwable t) {
                        handleActivityException("playback_state", t);
                    }
                }

                @Override
                public void onPlayerError(PlaybackException failure) {
                    try {
                        if (resultSent || isFinishing() || isDestroyed()) return;
                        if (retryAudio(failure)) return;
                        ExoPlayer p = player;
                        if (p != null && isRetryableNetworkError(failure)
                                && ioRetries < MAX_IO_RETRIES && totalIoRetries < MAX_TOTAL_IO_RETRIES) {
                            ioRetries++;
                            totalIoRetries++;
                            diagStalls++;
                            capturePosition();
                            final long at = positionMs;
                            if (pendingRetry != null) handler.removeCallbacks(pendingRetry);
                            long delayMs = 1000L << (ioRetries - 1); // 1s, 2s, 4s backoff
                            pendingRetry = () -> {
                                pendingRetry = null;
                                ExoPlayer cur = player;
                                if (cur == null || isFinishing() || isDestroyed() || resultSent) return;
                                try {
                                    cur.seekTo(at);
                                    cur.prepare();
                                    cur.setPlayWhenReady(true);
                                } catch (Throwable t) {
                                    handleActivityException("retry_prepare", t);
                                }
                            };
                            handler.postDelayed(pendingRetry, delayMs);
                            return;
                        }
                        if (pendingRetry != null) {
                            handler.removeCallbacks(pendingRetry);
                            pendingRetry = null;
                        }
                        capturePosition();
                        String baseCode = failure != null ? failure.getErrorCodeName() : "UNKNOWN";
                        int httpCode = extractHttpStatusCode(failure);
                        String fullCode = httpCode > 0 ? (baseCode + "_" + httpCode) : baseCode;
                        failAndFinish("native_playback_error_" + fullCode, fullCode);
                    } catch (Throwable t) {
                        handleActivityException("player_error", t);
                    }
                }
            });
            MediaItem.Builder item = new MediaItem.Builder()
                .setUri(request.getString("url"))
                .setMediaMetadata(new MediaMetadata.Builder()
                    .setTitle(request.optString("title", ""))
                    .setSubtitle(request.optString("subtitle", "")).build())
                .setSubtitleConfigurations(subtitles);
            // Extensionless HLS endpoints cannot be inferred from their URI.
            String mimeType = request.optString("mimeType", "");
            if (!mimeType.isEmpty()) item.setMimeType(mimeType);
            player.setMediaItem(item.build(), positionMs);
            player.prepare();
            player.setPlayWhenReady(playWhenReady);
            handler.removeCallbacks(progress);
            handler.postDelayed(progress, 10000);
            handler.removeCallbacks(updateUi);
            handler.post(updateUi);
            showControls();
        } catch (Throwable t) {
            Log.e(TAG, "onStart failed", t);
            failAndFinish("native_player_initialization_failed", t.getClass().getSimpleName());
        }
    }

    private boolean retryAudio(PlaybackException failure) {
        ExoPlayer p = player;
        if (p == null || failure == null || audioRetryAttempted || !(failure instanceof ExoPlaybackException)) return false;
        ExoPlaybackException rendererFailure = (ExoPlaybackException) failure;
        if (rendererFailure.type != ExoPlaybackException.TYPE_RENDERER) return false;
        Format failedFormat = rendererFailure.rendererFormat;
        boolean audio = failedFormat != null && MimeTypes.isAudio(failedFormat.sampleMimeType);
        if (!audio && rendererFailure.rendererName != null) {
            audio = rendererFailure.rendererName.contains("Audio");
        }
        if (!audio) return false;
        audioRetryAttempted = true;
        capturePosition();
        if (lastTracks == null || lastTracks.getGroups() == null) return false;
        for (Tracks.Group group : lastTracks.getGroups()) {
            if (group == null || group.getType() != C.TRACK_TYPE_AUDIO) continue;
            for (int i = 0; i < group.length; i++) {
                if (group.isTrackSelected(i) || !group.isTrackSupported(i)) continue;
                Format cand = group.getTrackFormat(i);
                if (cand != null && cand.equals(failedFormat)) continue;
                try {
                    recoveredAudio = new TrackSelectionOverride(group.getMediaTrackGroup(), i);
                    p.setTrackSelectionParameters(p.getTrackSelectionParameters().buildUpon()
                        .setTrackTypeDisabled(C.TRACK_TYPE_AUDIO, false)
                        .setOverrideForType(recoveredAudio).build());
                    p.seekTo(positionMs);
                    p.prepare();
                    p.setPlayWhenReady(playWhenReady);
                    return true;
                } catch (Throwable ignored) {
                    return false;
                }
            }
        }
        return false;
    }

    @SuppressWarnings("deprecation")
    private Display currentDisplay() {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                Display d = getDisplay();
                if (d != null) return d;
            }
            WindowManager wm = getWindowManager();
            return wm != null ? wm.getDefaultDisplay() : null;
        } catch (Throwable ignored) {
            return null;
        }
    }

    private void matchDisplayFrameRate(float fps) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M || isFinishing() || isDestroyed()
                || fps <= 0 || Float.isNaN(fps) || Float.isInfinite(fps)) return;
        try {
            Display display = currentDisplay();
            if (display == null) return;
            Display.Mode current = display.getMode();
            if (current == null) return;
            if (isFrameRateMultiple(current.getRefreshRate(), fps)) return;
            Display.Mode[] supportedModes = display.getSupportedModes();
            if (supportedModes == null || supportedModes.length == 0) return;
            Display.Mode best = null;
            Display.Mode cadenceFallback = null;
            for (Display.Mode mode : supportedModes) {
                if (mode == null || mode.getRefreshRate() <= 0) continue;
                if (mode.getPhysicalWidth() != current.getPhysicalWidth()
                        || mode.getPhysicalHeight() != current.getPhysicalHeight()) continue;
                if (isFrameRateMultiple(mode.getRefreshRate(), fps)) {
                    if (best == null || mode.getRefreshRate() < best.getRefreshRate()) best = mode;
                } else if (Math.abs(fps - 24000f / 1001f) < 0.005f
                        && Math.abs(mode.getRefreshRate() - 60000f / 1001f) < 0.01f) {
                    // Requested 59.94 fallback uses 3:2 cadence, not an integer multiple.
                    cadenceFallback = mode;
                }
            }
            if (best == null) best = cadenceFallback;
            if (best == null || best.getModeId() == current.getModeId()) return;
            Window w = getWindow();
            if (w == null) return;
            WindowManager.LayoutParams attributes = w.getAttributes();
            if (attributes == null || attributes.preferredDisplayModeId == best.getModeId()) return;
            attributes.preferredDisplayModeId = best.getModeId();
            w.setAttributes(attributes);
            displayModeChanged = true;
            hideSystemBars();
            if (root != null) root.requestLayout();
        } catch (Throwable ignored) {
            // Some TV firmware refuses a mode change. Continue in the current mode.
        }
    }

    /** A measured frame rate, snapped to the standard one it is (23.976 vs 24 matters). */
    private static float snapFps(double fps) {
        double[] std = {24000.0 / 1001, 24, 25, 30000.0 / 1001, 30, 50, 60000.0 / 1001, 60};
        for (double s : std) if (Math.abs(fps - s) / s < 0.004) return (float) s;
        for (double s : std) if (Math.abs(fps - s) / s < 0.02) return (float) s;
        return 0f;
    }

    private static boolean isFrameRateMultiple(float refreshRate, float fps) {
        int multiple = Math.round(refreshRate / fps);
        // Compare the implied fps so fractional and integer rates remain distinct.
        return multiple >= 1 && Math.abs(refreshRate / multiple - fps) < 0.005f;
    }

    private void restoreDisplayMode() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M || !displayModeChanged) return;
        try {
            Window w = getWindow();
            if (w != null) {
                WindowManager.LayoutParams attributes = w.getAttributes();
                if (attributes != null) {
                    attributes.preferredDisplayModeId = originalDisplayModeId;
                    w.setAttributes(attributes);
                }
            }
            displayModeChanged = false;
        } catch (Throwable ignored) {
            // Destroying this window also removes its mode preference.
            displayModeChanged = false;
        }
    }

    private void selectSubtitle(Tracks tracks) {
        ExoPlayer p = player;
        if (p == null || tracks == null || subtitleIndex < 0) return;
        try {
            String id = "external-" + subtitleIndex;
            for (Tracks.Group group : tracks.getGroups()) {
                if (group == null || group.getType() != C.TRACK_TYPE_TEXT) continue;
                for (int i = 0; i < group.length; i++) {
                    Format format = group.getTrackFormat(i);
                    // Media3 prefixes merged (side-loaded) track ids with "<source>:", e.g. "1:external-0"
                    if (format == null || format.id == null
                        || !(id.equals(format.id) || format.id.endsWith(":" + id))) continue;
                    TrackSelectionOverride override = new TrackSelectionOverride(group.getMediaTrackGroup(), i);
                    if (override.equals(p.getTrackSelectionParameters().overrides.get(group.getMediaTrackGroup()))
                        && !p.getTrackSelectionParameters().disabledTrackTypes.contains(C.TRACK_TYPE_TEXT)) return;
                    p.setTrackSelectionParameters(p.getTrackSelectionParameters().buildUpon()
                        .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false)
                        .setOverrideForType(override).build());
                    return;
                }
            }
        } catch (Throwable ignored) {}
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        try {
            if (event == null) return false;
            int key = event.getKeyCode();
            if (key == KeyEvent.KEYCODE_BACK || playerView == null) return super.dispatchKeyEvent(event);
            boolean down = event.getAction() == KeyEvent.ACTION_DOWN;
            if (key == KeyEvent.KEYCODE_ESCAPE) {
                if (down && event.getRepeatCount() == 0) getOnBackPressedDispatcher().onBackPressed();
                return true;
            }
            boolean center = key == KeyEvent.KEYCODE_DPAD_CENTER || key == KeyEvent.KEYCODE_ENTER
                || key == KeyEvent.KEYCODE_NUMPAD_ENTER || key == KeyEvent.KEYCODE_SPACE;
            boolean left = key == KeyEvent.KEYCODE_DPAD_LEFT, right = key == KeyEvent.KEYCODE_DPAD_RIGHT;
            boolean up = key == KeyEvent.KEYCODE_DPAD_UP, bottom = key == KeyEvent.KEYCODE_DPAD_DOWN;
            boolean media = key == KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE || key == KeyEvent.KEYCODE_MEDIA_PLAY || key == KeyEvent.KEYCODE_MEDIA_PAUSE;
            boolean seekKey = key == KeyEvent.KEYCODE_MEDIA_REWIND || key == KeyEvent.KEYCODE_MEDIA_FAST_FORWARD;
            boolean captionsKey = key == KeyEvent.KEYCODE_CAPTIONS;
            if (!(center || left || right || up || bottom || media || seekKey || captionsKey)) {
                if (down) showControls();
                return super.dispatchKeyEvent(event);
            }
            if (!down) return true;
            boolean wasHidden = !controlsVisible;
            View focused = getCurrentFocus();
            showControls();
            if (media) {
                ExoPlayer p = player;
                if (p != null && event.getRepeatCount() == 0) p.setPlayWhenReady(
                    key == KeyEvent.KEYCODE_MEDIA_PLAY || (key == KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE && !p.getPlayWhenReady()));
                refreshControls();
                return true;
            }
            if (seekKey) {
                long step = event.getRepeatCount() >= 5 ? 30000 : 10000;
                if (timeline != null) timeline.requestFocus();
                seekBy(key == KeyEvent.KEYCODE_MEDIA_REWIND ? -step : step);
                return true;
            }
            if (captionsKey && event.getRepeatCount() == 0) {
                if (trackMenu == null) openTrackMenu(true);
                else closeTrackMenu();
                return true;
            }
            if (trackMenu != null) {
                if (menuButtons.isEmpty()) return true;
                int index = Math.max(0, menuButtons.indexOf(getCurrentFocus()));
                if (index >= menuButtons.size()) index = 0;
                if (center && event.getRepeatCount() == 0) {
                    menuButtons.get(index).performClick();
                } else if (up || bottom) {
                    int nextIdx = Math.max(0, Math.min(menuButtons.size() - 1, index + (up ? -1 : 1)));
                    TextView target = menuButtons.get(nextIdx);
                    target.requestFocus();
                    trackMenu.scrollTo(0, Math.max(0, target.getTop() - dp(40)));
                }
                return true;
            }
            // A visible prompt retains OK even while the main controls were hidden.
            if (focused == actionButton && actionButton != null && actionKind != 0) {
                if (center && event.getRepeatCount() == 0) actionButton.performClick();
                else if ((left || right || up || bottom) && timeline != null) timeline.requestFocus();
                return true;
            }
            long seekStep = event.getRepeatCount() >= 5 ? 30000 : 10000;
            if (wasHidden) {
                if (center && event.getRepeatCount() == 0) {
                    // OK toggles play/pause AND reveals the controls bar focused on Play/Pause.
                    ExoPlayer p = player;
                    if (p != null) p.setPlayWhenReady(!p.getPlayWhenReady());
                    if (playButton != null) playButton.requestFocus();
                    refreshControls();
                } else if (left || right) {
                    if (timeline != null) timeline.requestFocus();
                    seekBy(left ? -seekStep : seekStep);
                } else if (up) {
                    if (actionKind != 0 && actionButton != null) actionButton.requestFocus();
                    else if (subsButton != null) subsButton.requestFocus();
                    else if (timeline != null) timeline.requestFocus();
                } else if (bottom && playButton != null) {
                    playButton.requestFocus();
                }
                return true;
            }
            focused = getCurrentFocus();
            if (focused == timeline && timeline != null) {
                if (left || right) seekBy(left ? -seekStep : seekStep);
                else if (center && event.getRepeatCount() == 0) {
                    ExoPlayer p = player;
                    if (p != null) p.setPlayWhenReady(!p.getPlayWhenReady());
                    refreshControls();
                }
                else if (up && actionKind != 0 && actionButton != null) actionButton.requestFocus();
                else if (bottom && playButton != null) playButton.requestFocus();
                return true;
            }
            if (buttons.isEmpty()) return true;
            int index = buttons.indexOf(focused);
            if (index < 0) { if (playButton != null) playButton.requestFocus(); return true; }
            // the row is right to left: the next button is to the left
            if (left || right) buttons.get(Math.max(0, Math.min(buttons.size() - 1, index + (left ? 1 : -1)))).requestFocus();
            else if (up && timeline != null) timeline.requestFocus();
            else if (center && event.getRepeatCount() == 0) buttons.get(index).performClick();
            return true;
        } catch (Throwable t) {
            handleActivityException("dispatch_key", t);
            return true;
        }
    }

    private void capturePosition() {
        ExoPlayer p = player;
        if (p == null) return;
        try {
            positionMs = Math.max(0, p.getCurrentPosition());
            long duration = p.getDuration();
            durationMs = duration == C.TIME_UNSET ? 0 : Math.max(0, duration);
            playWhenReady = p.getPlayWhenReady();
        } catch (Throwable ignored) {}
    }

    private void sendProgress() {
        capturePosition();
        sendResultReceiver(RESULT_PROGRESS, diagnostics());
    }

    private void sendResultReceiver(int resultCode, String diag) {
        if (progressReceiver == null) return;
        try {
            Bundle data = new Bundle();
            data.putLong("positionMs", positionMs);
            data.putLong("durationMs", durationMs);
            data.putBoolean("ended", ended);
            data.putBoolean("next", next);
            data.putString("diag", diag != null ? diag : "");
            if (error != null) data.putString("error", error);
            if (errorCode != null) data.putString("errorCode", errorCode);
            progressReceiver.send(resultCode, data);
        } catch (Throwable ignored) {}
    }

    private String diagnostics() {
        String display = "";
        try {
            Display d = currentDisplay();
            if (d != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                Display.Mode m = d.getMode();
                if (m != null) {
                    display = m.getPhysicalWidth() + "x" + m.getPhysicalHeight() + "@" + m.getRefreshRate()
                        + (displayModeChanged ? " (switched)" : "");
                }
            }
        } catch (Throwable ignored) { /* unknown */ }
        return "decoder=" + diagDecoder + "; video=" + diagVideo + "; audio=" + diagAudio
            + "; display=" + display + "; dropped=" + diagDropped + "; stalls=" + diagStalls
            + "; buf=" + targetBufferMb + "MB"
            + "; device=" + Build.MANUFACTURER + " " + Build.MODEL + " sdk" + Build.VERSION.SDK_INT;
    }

    private void sendFinalResult() {
        if (resultSent) return;
        resultSent = true;
        handler.removeCallbacksAndMessages(null);
        pendingRetry = null;
        capturePosition();
        String diag = diagnostics();
        Intent result = new Intent()
            .putExtra("positionMs", positionMs)
            .putExtra("durationMs", durationMs)
            .putExtra("ended", ended)
            .putExtra("next", next)
            .putExtra("diag", diag);
        if (error != null) result.putExtra("error", error);
        if (errorCode != null) result.putExtra("errorCode", errorCode);
        try {
            setResult(RESULT_OK, result);
        } catch (Throwable ignored) {}
        sendResultReceiver(RESULT_FINAL, diag);
    }

    @Override
    public void finish() {
        try {
            sendFinalResult();
            restoreDisplayMode();
            if (sessionId != null) ACTIVE_SESSION_ID.compareAndSet(sessionId, null);
        } catch (Throwable ignored) {}
        super.finish();
    }

    @Override
    protected void onSaveInstanceState(Bundle state) {
        try {
            capturePosition();
            state.putLong("positionMs", positionMs);
            state.putLong("durationMs", durationMs);
            state.putBoolean("playWhenReady", playWhenReady);
            state.putBoolean("audioRetryAttempted", audioRetryAttempted);
            state.putInt("subtitleIndex", subtitleIndex);
        } catch (Throwable ignored) {}
        super.onSaveInstanceState(state);
    }

    private void releasePlayer() {
        ExoPlayer p = player;
        player = null;
        if (playerView != null) {
            try {
                playerView.setPlayer(null);
            } catch (Throwable ignored) {}
        }
        if (p != null) {
            try {
                p.release();
            } catch (Throwable ignored) {}
        }
        DefaultAllocator alloc = allocator;
        allocator = null;
        if (alloc != null) {
            try {
                alloc.trim();
            } catch (Throwable ignored) {}
        }
    }

    private void cleanupTempFiles() {
        try {
            for (File file : subtitleFiles) {
                try { if (file != null) file.delete(); } catch (Throwable ignored) {}
            }
            if (requestFile != null) {
                try { requestFile.delete(); } catch (Throwable ignored) {}
            }
        } catch (Throwable ignored) {}
    }

    @Override
    protected void onStop() {
        try {
            handler.removeCallbacksAndMessages(null);
            pendingRetry = null;
            // Track-group objects belong to the current player; rebuild the menu after restart.
            if (trackMenu != null) {
                if (root != null) root.removeView(trackMenu);
                trackMenu = null;
                menuButtons.clear();
            }
            capturePosition();
            sendProgress();
            releasePlayer();
            restoreDisplayMode();
        } catch (Throwable ignored) {}
        super.onStop();
    }

    @Override
    protected void onDestroy() {
        try {
            handler.removeCallbacksAndMessages(null);
            pendingRetry = null;
            restoreUncaughtExceptionHandler();
            releasePlayer();
            if (isFinishing()) {
                if (!resultSent) sendFinalResult();
                cleanupTempFiles();
            }
            if (sessionId != null) ACTIVE_SESSION_ID.compareAndSet(sessionId, null);
        } catch (Throwable ignored) {}
        super.onDestroy();
    }

    @Override
    public void onTrimMemory(int level) {
        try {
            super.onTrimMemory(level);
            if (level >= TRIM_MEMORY_RUNNING_LOW) {
                DefaultAllocator alloc = allocator;
                if (alloc != null) {
                    try { alloc.trim(); } catch (Throwable ignored) {}
                }
                if (fpsMeasured) ptsDeltas.clear();
            }
        } catch (Throwable ignored) {}
    }

    @Override
    public void onLowMemory() {
        try {
            super.onLowMemory();
            DefaultAllocator alloc = allocator;
            if (alloc != null) {
                try { alloc.trim(); } catch (Throwable ignored) {}
            }
            if (fpsMeasured) ptsDeltas.clear();
        } catch (Throwable ignored) {}
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        try {
            super.onConfigurationChanged(newConfig);
            hideSystemBars();
            if (root != null) root.requestLayout();
        } catch (Throwable ignored) {}
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        try {
            super.onWindowFocusChanged(hasFocus);
            if (hasFocus) hideSystemBars();
        } catch (Throwable ignored) {}
    }

    @SuppressWarnings("deprecation")
    private void hideSystemBars() {
        try {
            Window w = getWindow();
            if (w == null) return;
            View decor = w.getDecorView();
            if (decor == null) return;
            WindowCompat.setDecorFitsSystemWindows(w, false);
            WindowInsetsControllerCompat bars = WindowCompat.getInsetsController(w, decor);
            if (bars != null) {
                bars.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                bars.hide(WindowInsetsCompat.Type.systemBars());
            }
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
                int flags = View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                    | View.SYSTEM_UI_FLAG_FULLSCREEN
                    | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                    | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                    | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                    | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION;
                decor.setSystemUiVisibility(flags);
            }
        } catch (Throwable ignored) {}
    }

    private static JSONObject readRequest(File file) throws Exception {
        try (FileInputStream input = new FileInputStream(file); ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[8192];
            int count;
            while ((count = input.read(buffer)) != -1) output.write(buffer, 0, count);
            return new JSONObject(new String(output.toByteArray(), StandardCharsets.UTF_8));
        }
    }
}
