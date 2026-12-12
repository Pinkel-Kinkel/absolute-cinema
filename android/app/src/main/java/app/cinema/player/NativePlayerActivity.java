package app.cinema.player;

import android.content.Intent;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.drawable.GradientDrawable;
import android.view.View;
import android.view.ViewGroup;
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
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.ExoPlaybackException;
import androidx.media3.exoplayer.DefaultLoadControl;
import androidx.media3.exoplayer.DecoderReuseEvaluation;
import androidx.media3.exoplayer.analytics.AnalyticsListener;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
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
import org.json.JSONArray;
import org.json.JSONObject;

/** Native MediaCodec playback, with remote keys handled before the controller consumes them. */
@UnstableApi
public class NativePlayerActivity extends AppCompatActivity {
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final List<File> subtitleFiles = new ArrayList<>();
    private final List<MediaItem.SubtitleConfiguration> subtitles = new ArrayList<>();
    private JSONObject request;
    private File requestFile;
    private ResultReceiver progressReceiver;
    // what the TV is really doing, reported back to the app (decoder, picture, dropped frames, stalls)
    private String diagDecoder = "";
    private String diagVideo = "";
    private String diagAudio = "";
    private long diagDropped = 0;
    private int diagStalls = 0;
    // MKV files often carry no frame rate: it is measured from the first frames' timestamps instead
    private float knownFps = 0f;
    private volatile boolean fpsMeasured = false;
    private long lastPtsUs = -1;
    private final java.util.ArrayList<Long> ptsDeltas = new java.util.ArrayList<>();
    private int ioRetries = 0;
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
    private final Runnable hideControls = () -> hideControls();
    private final Runnable updateUi = new Runnable() {
        @Override public void run() {
            if (player == null || isFinishing()) return;
            refreshControls();
            // Redraw timeline 4x/sec only while controls are visible; poll 1x/sec when hidden for skip/next prompts.
            handler.postDelayed(this, controlsVisible ? 250 : 1000);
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
            sendProgress();
            handler.postDelayed(this, 10000);
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            originalDisplayModeId = getWindow().getAttributes().preferredDisplayModeId;
        }
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
            | WindowManager.LayoutParams.FLAG_FULLSCREEN);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            WindowManager.LayoutParams lp = getWindow().getAttributes();
            lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
            getWindow().setAttributes(lp);
        }
        getWindow().setLayout(WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.MATCH_PARENT);
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        hideSystemBars();
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                // Back first hides the controls (like every TV player); with them hidden it leaves
                if (trackMenu != null) closeTrackMenu();
                else if (controlsVisible) hideControls();
                else finish();
            }
        });
        progressReceiver = getIntent().getParcelableExtra("progressReceiver");
        try {
            String path = getIntent().getStringExtra("requestPath");
            if (path == null) throw new IllegalArgumentException();
            requestFile = new File(path);
            request = readRequest(requestFile);
            Uri uri = Uri.parse(request.getString("url"));
            if (!"http".equalsIgnoreCase(uri.getScheme()) && !"https".equalsIgnoreCase(uri.getScheme())) {
                throw new IllegalArgumentException();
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
            if (savedInstanceState != null) subtitleIndex = savedInstanceState.getInt("subtitleIndex", subtitleIndex);
            createPlayerView();
        } catch (Exception ignored) {
            error = "native_player_invalid_request";
            finish();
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
        String title = request.optString("title", "");
        String subtitle = request.optString("subtitle", "");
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
            if (player != null) player.setPlayWhenReady(!player.getPlayWhenReady());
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
            int width = r - l;
            int height = b - t;
            int safeX = Math.round(width * .05f);
            int safeY = Math.round(height * .05f);
            if (controls.getPaddingLeft() != safeX || controls.getPaddingBottom() != safeY)
                controls.setPadding(safeX, dp(12), safeX, safeY);
            if (width > 0) actionButton.setMaxWidth(Math.round(width * .50f));
            placeActionButton();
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
        view.setText(label);
        view.setTextSize(17);
        view.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        view.setGravity(Gravity.CENTER);
        view.setTextDirection(View.TEXT_DIRECTION_FIRST_STRONG);
        view.setSingleLine(true);
        view.setEllipsize(TextUtils.TruncateAt.END);
        view.setPadding(dp(12), 0, dp(12), 0);
        view.setFocusable(true);
        view.setFocusableInTouchMode(true);
        view.setOnClickListener(v -> { action.run(); resetHideTimer(); });
        view.setOnFocusChangeListener((v, focused) -> paintButton(view, focused));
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
        if (controlsVisible && trackMenu == null) handler.postDelayed(hideControls, 5000);
    }

    private void showControls() {
        if (controls == null) return;
        boolean wasHidden = !controlsVisible;
        controlsVisible = true;
        controls.setVisibility(View.VISIBLE);
        if (trackMenu == null && (getCurrentFocus() == null || getCurrentFocus() == root
                || !getCurrentFocus().isShown())) playButton.requestFocus();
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
        if (actionKind != 0) actionButton.requestFocus();
        else root.requestFocus(); // no invisible control can consume OK
        placeActionButton();
    }

    private void placeActionButton() {
        if (root == null || actionButton == null) return;
        FrameLayout.LayoutParams p = (FrameLayout.LayoutParams) actionButton.getLayoutParams();
        int right = Math.round(root.getWidth() * .05f);
        int bottom = controlsVisible ? controls.getHeight() + dp(12) : Math.round(root.getHeight() * .05f);
        if (p.rightMargin != right || p.bottomMargin != bottom) {
            p.rightMargin = right;
            p.bottomMargin = bottom;
            actionButton.setLayoutParams(p);
        }
    }

    private void refreshControls() {
        if (player == null || timeline == null) return;
        capturePosition();
        if (controlsVisible) {
            timeline.invalidate();
            String playLabel = player.getPlayWhenReady() ? "Ⅱ  השהה" : "▶  נגן";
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
                if (controlsVisible) playButton.requestFocus(); else root.requestFocus();
            }
        }
        // Countdown follows media time; pausing/buffering never skips the remaining picture.
        if (hasNext && durationMs > 0 && positionMs >= durationMs && player.isPlaying()) finishNext();
    }

    private void finishNext() {
        if (nextTitle.isEmpty() || resultSent) return;
        next = true;
        finish();
    }

    private void seekTo(long target) {
        if (player == null || !player.isCurrentMediaItemSeekable()) return;
        long duration = player.getDuration();
        target = Math.max(0, target);
        if (duration != C.TIME_UNSET) target = Math.min(target, Math.max(0, duration));
        player.seekTo(target);
        refreshControls();
    }

    private void seekBy(long delta) {
        if (player != null) seekTo(player.getCurrentPosition() + delta);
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
            float inset = dp(14), width = getWidth() - 2 * inset;
            paint.setColor(hasFocus() ? Color.WHITE : 0x882A2A2A);
            canvas.drawRoundRect(0, 0, getWidth(), getHeight(), dp(22), dp(22), paint);
            paint.setColor(hasFocus() ? 0xFFAAAAAA : 0xFF777777);
            canvas.drawRoundRect(inset, dp(12), inset + width, dp(20), dp(4), dp(4), paint);
            float fraction = durationMs > 0 ? Math.min(1f, (float) positionMs / durationMs) : 0;
            paint.setColor(hasFocus() ? Color.BLACK : Color.WHITE);
            canvas.drawRoundRect(inset, dp(12), inset + width * fraction, dp(20), dp(4), dp(4), paint);
            canvas.drawCircle(inset + width * fraction, dp(16), dp(6), paint);
            paint.setTextSize(dp(16));
            paint.setTypeface(Typeface.DEFAULT_BOLD);
            canvas.drawText(time(positionMs), inset, dp(46), paint);
            String end = durationMs > 0 ? time(durationMs) : "--:--";
            canvas.drawText(end, getWidth() - inset - paint.measureText(end), dp(46), paint);
        }
    }

    private void openTrackMenu(boolean text) {
        if (player == null || trackMenu != null) return;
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
            addMenuOption(list, "ללא כתוביות", () -> {
                subtitleIndex = -1;
                player.setTrackSelectionParameters(player.getTrackSelectionParameters().buildUpon()
                    .clearOverridesOfType(C.TRACK_TYPE_TEXT).setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true).build());
            });
            for (int i = 0; i < subtitles.size(); i++) {
                final int index = i;
                MediaItem.SubtitleConfiguration sub = subtitles.get(i);
                String label = sub.label != null && !sub.label.isEmpty() ? sub.label : sub.language;
                addMenuOption(list, (i == subtitleIndex ? "✓ " : "") + (label == null ? "כתוביות " + (i + 1) : label), () -> {
                    subtitleIndex = index;
                    selectSubtitle(player.getCurrentTracks());
                });
            }
        } else {
            for (Tracks.Group group : player.getCurrentTracks().getGroups()) {
                if (group.getType() != C.TRACK_TYPE_AUDIO) continue;
                for (int i = 0; i < group.length; i++) {
                    if (!group.isTrackSupported(i)) continue;
                    final int index = i;
                    Format format = group.getTrackFormat(i);
                    String label = format.label != null ? format.label : format.language;
                    addMenuOption(list, (group.isTrackSelected(i) ? "✓ " : "") + (label == null ? "שמע " + (i + 1) : label)
                        + (format.channelCount > 0 ? " · " + format.channelCount + "ch" : ""), () -> {
                        recoveredAudio = new TrackSelectionOverride(group.getMediaTrackGroup(), index);
                        player.setTrackSelectionParameters(player.getTrackSelectionParameters().buildUpon()
                            .setTrackTypeDisabled(C.TRACK_TYPE_AUDIO, false).setOverrideForType(recoveredAudio).build());
                    });
                }
            }
        }
        addMenuOption(list, "חזרה", () -> {});
        int rw = root.getWidth() > 0 ? root.getWidth() : getResources().getDisplayMetrics().widthPixels;
        int rh = root.getHeight() > 0 ? root.getHeight() : getResources().getDisplayMetrics().heightPixels;
        FrameLayout.LayoutParams params = new FrameLayout.LayoutParams(
            Math.round(rw * .60f), Math.round(rh * .70f), Gravity.CENTER);
        root.addView(trackMenu, params);
        actionButton.setVisibility(View.GONE);
        if (!menuButtons.isEmpty()) menuButtons.get(0).requestFocus();
    }

    private void addMenuOption(LinearLayout list, String label, Runnable select) {
        TextView option = makeButton(label, () -> { if (player != null) select.run(); closeTrackMenu(); });
        option.setGravity(Gravity.RIGHT | Gravity.CENTER_VERTICAL);
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(-1, dp(52));
        params.bottomMargin = dp(8);
        list.addView(option, params);
        menuButtons.add(option);
    }

    private void closeTrackMenu() {
        if (trackMenu == null) return;
        root.removeView(trackMenu);
        trackMenu = null;
        menuButtons.clear();
        showControls();
        if (menuReturnFocus != null && menuReturnFocus.isShown()) menuReturnFocus.requestFocus();
        else playButton.requestFocus();
        refreshControls();
    }

    private void prepareSubtitles() throws Exception {
        JSONArray supplied = request.optJSONArray("subtitles");
        subtitleIndex = request.optInt("subtitleIndex", -1);
        if (supplied == null || subtitleIndex < 0 || subtitleIndex >= supplied.length()) subtitleIndex = -1;
        if (supplied == null) return;
        for (int i = 0; i < supplied.length(); i++) {
            JSONObject subtitle = supplied.getJSONObject(i);
            File file = new File(requestFile.getParentFile(), requestFile.getName() + ".subtitle." + i + ".vtt");
            subtitleFiles.add(file);
            try (FileOutputStream out = new FileOutputStream(file)) {
                out.write(subtitle.getString("vtt").getBytes(StandardCharsets.UTF_8));
            }
            MediaItem.SubtitleConfiguration.Builder config = new MediaItem.SubtitleConfiguration.Builder(Uri.fromFile(file))
                .setId("external-" + i)
                .setMimeType(MimeTypes.TEXT_VTT)
                .setLabel(subtitle.optString("label", ""))
                .setSelectionFlags(i == subtitleIndex ? C.SELECTION_FLAG_DEFAULT : 0);
            String language = subtitle.optString("lang", "");
            if (!language.isEmpty()) config.setLanguage(language);
            subtitles.add(config.build());
        }
    }

    @Override
    protected void onStart() {
        super.onStart();
        if (request == null || playerView == null || isFinishing()) return;
        try {
            Map<String, String> headers = new HashMap<>();
            JSONObject suppliedHeaders = request.optJSONObject("headers");
            if (suppliedHeaders != null) {
                Iterator<String> keys = suppliedHeaders.keys();
                while (keys.hasNext()) {
                    String key = keys.next();
                    headers.put(key, suppliedHeaders.getString(key));
                }
            }
            DefaultHttpDataSource.Factory http = new DefaultHttpDataSource.Factory()
                .setAllowCrossProtocolRedirects(true)
                .setDefaultRequestProperties(headers);
            DefaultDataSource.Factory data = new DefaultDataSource.Factory(this, http);
            // Default renderers use the device MediaCodec decoders; no software extensions are bundled.
            // a decoder that refuses the format (e.g. 10-bit HEVC) falls back to the next one on the device
            DefaultRenderersFactory renderers = new DefaultRenderersFactory(this).setEnableDecoderFallback(true);
            player = new ExoPlayer.Builder(this, renderers)
                .setMediaSourceFactory(new DefaultMediaSourceFactory(data))
                .setLoadControl(new DefaultLoadControl.Builder()
                    .setBufferDurationsMs(30000, 120000, 2500, 5000)
                    .setPrioritizeTimeOverSizeThresholds(true).build())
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
            // Leave Media3's surface frame-rate strategy at its default.
            player.addAnalyticsListener(new AnalyticsListener() {
                @Override
                public void onVideoInputFormatChanged(EventTime eventTime, Format format,
                        DecoderReuseEvaluation decoderReuseEvaluation) {
                    diagVideo = format.sampleMimeType + " " + format.codecs + " " + format.width + "x" + format.height
                        + " " + format.frameRate + "fps " + (format.bitrate > 0 ? format.bitrate / 1000 + "kbps" : "");
                    if (format.frameRate > 0) {
                        knownFps = format.frameRate;
                        matchDisplayFrameRate(format.frameRate);
                    }
                }

                @Override
                public void onAudioInputFormatChanged(EventTime eventTime, Format format,
                        DecoderReuseEvaluation decoderReuseEvaluation) {
                    diagAudio = format.sampleMimeType + " " + format.channelCount + "ch " + format.sampleRate + "Hz";
                }

                @Override
                public void onVideoDecoderInitialized(EventTime eventTime, String decoderName,
                        long initializedTimestampMs, long initializationDurationMs) {
                    diagDecoder = decoderName;
                }

                @Override
                public void onDroppedVideoFrames(EventTime eventTime, int droppedFrames, long elapsedMs) {
                    diagDropped += droppedFrames;
                }
            });
            // the TV must show a 24 fps film at 24/48 Hz: at 50 or 60 Hz frames are held unevenly (judder,
            // looks like dropped frames). Without a frame rate in the file, measure it from the timestamps.
            player.setVideoFrameMetadataListener((presentationTimeUs, releaseTimeNs, fmt, mediaFormat) -> {
                if (fpsMeasured || knownFps > 0) return;
                if (lastPtsUs >= 0) {
                    long d = presentationTimeUs - lastPtsUs;
                    if (d > 5000 && d < 200000) ptsDeltas.add(d);
                }
                lastPtsUs = presentationTimeUs;
                if (ptsDeltas.size() < 48) return;
                fpsMeasured = true;
                java.util.ArrayList<Long> sorted = new java.util.ArrayList<>(ptsDeltas);
                java.util.Collections.sort(sorted);
                float fps = snapFps(1000000.0 / sorted.get(sorted.size() / 2));
                handler.post(() -> {
                    diagVideo = diagVideo + " measured=" + fps;
                    if (fps > 0) matchDisplayFrameRate(fps);
                });
            });
            player.addListener(new Player.Listener() {
                @Override
                public void onTracksChanged(Tracks tracks) {
                    if (!tracks.getGroups().isEmpty()) lastTracks = tracks;
                    selectSubtitle(tracks);
                }

                @Override
                public void onPlaybackStateChanged(int state) {
                    if (state == Player.STATE_BUFFERING && player != null && player.getCurrentPosition() > 3000) diagStalls++;
                    if (state == Player.STATE_READY) ioRetries = Math.min(ioRetries, 3);
                    if (state == Player.STATE_ENDED) {
                        ended = true;
                        next = !nextTitle.isEmpty();
                        finish();
                    }
                }

                @Override
                public void onPlayerError(PlaybackException failure) {
                    if (retryAudio(failure)) return;
                    // a network hiccup is not the end of the film: try again from the same point a few times
                    int code = failure.errorCode;
                    if (code >= 2000 && code < 3000 && ioRetries < 6 && player != null) {
                        ioRetries++;
                        diagStalls++;
                        final long at = player.getCurrentPosition();
                        handler.postDelayed(() -> {
                            if (player == null) return;
                            player.seekTo(at);
                            player.prepare();
                            player.setPlayWhenReady(true);
                        }, 1500L * ioRetries);
                        return;
                    }
                    errorCode = failure.getErrorCodeName();
                    error = "native_playback_error_" + errorCode;
                    finish();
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
            handler.postDelayed(progress, 10000);
            handler.removeCallbacks(updateUi);
            handler.post(updateUi);
            showControls();
        } catch (Exception ignored) {
            error = "native_player_initialization_failed";
            finish();
        }
    }

    private boolean retryAudio(PlaybackException failure) {
        if (player == null || audioRetryAttempted || !(failure instanceof ExoPlaybackException)) return false;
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
        for (Tracks.Group group : lastTracks.getGroups()) {
            if (group.getType() != C.TRACK_TYPE_AUDIO) continue;
            for (int i = 0; i < group.length; i++) {
                if (group.isTrackSelected(i) || !group.isTrackSupported(i)
                        || group.getTrackFormat(i).equals(failedFormat)) continue;
                try {
                    recoveredAudio = new TrackSelectionOverride(group.getMediaTrackGroup(), i);
                    player.setTrackSelectionParameters(player.getTrackSelectionParameters().buildUpon()
                        .setTrackTypeDisabled(C.TRACK_TYPE_AUDIO, false)
                        .setOverrideForType(recoveredAudio).build());
                    player.seekTo(positionMs);
                    player.prepare();
                    player.setPlayWhenReady(playWhenReady);
                    return true;
                } catch (RuntimeException ignored) {
                    return false;
                }
            }
        }
        return false;
    }

    private void matchDisplayFrameRate(float fps) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M || isFinishing()
                || fps <= 0 || Float.isNaN(fps) || Float.isInfinite(fps)) return;
        try {
            Display display = getWindowManager().getDefaultDisplay();
            if (display == null) return;
            Display.Mode current = display.getMode();
            if (isFrameRateMultiple(current.getRefreshRate(), fps)) return;
            Display.Mode best = null;
            Display.Mode cadenceFallback = null;
            for (Display.Mode mode : display.getSupportedModes()) {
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
            WindowManager.LayoutParams attributes = getWindow().getAttributes();
            if (attributes.preferredDisplayModeId == best.getModeId()) return;
            attributes.preferredDisplayModeId = best.getModeId();
            getWindow().setAttributes(attributes);
            displayModeChanged = true;
            hideSystemBars();
            if (root != null) root.requestLayout();
        } catch (RuntimeException ignored) {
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
            WindowManager.LayoutParams attributes = getWindow().getAttributes();
            attributes.preferredDisplayModeId = originalDisplayModeId;
            getWindow().setAttributes(attributes);
            displayModeChanged = false;
        } catch (RuntimeException ignored) {
            // Destroying this window also removes its mode preference.
        }
    }

    private void selectSubtitle(Tracks tracks) {
        if (player == null || subtitleIndex < 0) return;
        String id = "external-" + subtitleIndex;
        for (Tracks.Group group : tracks.getGroups()) {
            if (group.getType() != C.TRACK_TYPE_TEXT) continue;
            for (int i = 0; i < group.length; i++) {
                if (!id.equals(group.getTrackFormat(i).id)) continue;
                TrackSelectionOverride override = new TrackSelectionOverride(group.getMediaTrackGroup(), i);
                if (override.equals(player.getTrackSelectionParameters().overrides.get(group.getMediaTrackGroup()))
                    && !player.getTrackSelectionParameters().disabledTrackTypes.contains(C.TRACK_TYPE_TEXT)) return;
                player.setTrackSelectionParameters(player.getTrackSelectionParameters().buildUpon()
                    .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false)
                    .setOverrideForType(override).build());
                return;
            }
        }
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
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
            if (player != null && event.getRepeatCount() == 0) player.setPlayWhenReady(
                key == KeyEvent.KEYCODE_MEDIA_PLAY || (key == KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE && !player.getPlayWhenReady()));
            refreshControls();
            return true;
        }
        if (seekKey) {
            long step = event.getRepeatCount() >= 5 ? 30000 : 10000;
            timeline.requestFocus();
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
        if (focused == actionButton && actionKind != 0) {
            if (center && event.getRepeatCount() == 0) actionButton.performClick();
            else if (left || right || up || bottom) timeline.requestFocus();
            return true;
        }
        long seekStep = event.getRepeatCount() >= 5 ? 30000 : 10000;
        if (wasHidden) {
            if (center && event.getRepeatCount() == 0) {
                // OK toggles play/pause AND reveals the controls bar focused on Play/Pause.
                if (player != null) player.setPlayWhenReady(!player.getPlayWhenReady());
                playButton.requestFocus();
                refreshControls();
            } else if (left || right) {
                timeline.requestFocus();
                seekBy(left ? -seekStep : seekStep);
            } else if (up) {
                if (actionKind != 0) actionButton.requestFocus();
                else if (subsButton != null) subsButton.requestFocus();
                else timeline.requestFocus();
            } else if (bottom) {
                playButton.requestFocus();
            }
            return true;
        }
        focused = getCurrentFocus();
        if (focused == timeline) {
            if (left || right) seekBy(left ? -seekStep : seekStep);
            else if (center && event.getRepeatCount() == 0) {
                if (player != null) player.setPlayWhenReady(!player.getPlayWhenReady());
                refreshControls();
            }
            else if (up && actionKind != 0) actionButton.requestFocus();
            else if (bottom) playButton.requestFocus();
            return true;
        }
        int index = buttons.indexOf(focused);
        if (index < 0) { playButton.requestFocus(); return true; }
        // the row is right to left: the next button is to the left
        if (left || right) buttons.get(Math.max(0, Math.min(buttons.size() - 1, index + (left ? 1 : -1)))).requestFocus();
        else if (up) timeline.requestFocus();
        else if (center && event.getRepeatCount() == 0) buttons.get(index).performClick();
        return true;
    }

    private void capturePosition() {
        if (player == null) return;
        positionMs = Math.max(0, player.getCurrentPosition());
        long duration = player.getDuration();
        durationMs = duration == C.TIME_UNSET ? 0 : Math.max(0, duration);
        playWhenReady = player.getPlayWhenReady();
    }

    private void sendProgress() {
        capturePosition();
        if (progressReceiver == null) return;
        Bundle data = new Bundle();
        data.putLong("positionMs", positionMs);
        data.putLong("durationMs", durationMs);
        data.putString("diag", diagnostics());
        progressReceiver.send(0, data);
    }

    private String diagnostics() {
        String display = "";
        try {
            Display d = getWindowManager().getDefaultDisplay();
            if (d != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                Display.Mode m = d.getMode();
                display = m.getPhysicalWidth() + "x" + m.getPhysicalHeight() + "@" + m.getRefreshRate()
                    + (displayModeChanged ? " (switched)" : "");
            }
        } catch (RuntimeException ignored) { /* unknown */ }
        return "decoder=" + diagDecoder + "; video=" + diagVideo + "; audio=" + diagAudio
            + "; display=" + display + "; dropped=" + diagDropped + "; stalls=" + diagStalls
            + "; device=" + Build.MANUFACTURER + " " + Build.MODEL + " sdk" + Build.VERSION.SDK_INT;
    }

    @Override
    public void finish() {
        if (!resultSent) {
            resultSent = true;
            handler.removeCallbacks(progress);
            handler.removeCallbacks(updateUi);
            handler.removeCallbacks(hideControls);
            sendProgress();
            Intent result = new Intent()
                .putExtra("positionMs", positionMs)
                .putExtra("durationMs", durationMs)
                .putExtra("ended", ended)
                .putExtra("next", next)
                .putExtra("diag", diagnostics());
            if (error != null) result.putExtra("error", error);
            if (errorCode != null) result.putExtra("errorCode", errorCode);
            setResult(RESULT_OK, result);
        }
        restoreDisplayMode();
        super.finish();
    }

    @Override
    protected void onSaveInstanceState(Bundle state) {
        capturePosition();
        state.putLong("positionMs", positionMs);
        state.putLong("durationMs", durationMs);
        state.putBoolean("playWhenReady", playWhenReady);
        state.putBoolean("audioRetryAttempted", audioRetryAttempted);
        state.putInt("subtitleIndex", subtitleIndex);
        super.onSaveInstanceState(state);
    }

    @Override
    protected void onStop() {
        handler.removeCallbacks(progress);
        handler.removeCallbacks(updateUi);
        handler.removeCallbacks(hideControls);
        // Track-group objects belong to the current player; rebuild the menu after restart.
        if (trackMenu != null) {
            root.removeView(trackMenu);
            trackMenu = null;
            menuButtons.clear();
        }
        capturePosition();
        if (player != null) {
            playerView.setPlayer(null);
            player.release();
            player = null;
        }
        restoreDisplayMode();
        super.onStop();
    }

    @Override
    protected void onDestroy() {
        handler.removeCallbacks(progress);
        handler.removeCallbacks(updateUi);
        handler.removeCallbacks(hideControls);
        if (isFinishing()) {
            for (File file : subtitleFiles) file.delete();
            if (requestFile != null) requestFile.delete();
        }
        super.onDestroy();
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        hideSystemBars();
        if (root != null) root.requestLayout();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) hideSystemBars();
    }

    @SuppressWarnings("deprecation")
    private void hideSystemBars() {
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        WindowInsetsControllerCompat bars = WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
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
            getWindow().getDecorView().setSystemUiVisibility(flags);
        }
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
