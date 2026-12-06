package app.cinema.player;

import android.content.Intent;
import android.graphics.Color;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Bundle;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.ResultReceiver;
import android.os.SystemClock;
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
    private long lastSeekAt = 0;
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
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        hideSystemBars();
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                // Back first hides the controls (like every TV player); with them hidden it leaves
                if (playerView != null && playerView.isControllerFullyVisible()) playerView.hideController();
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
            prepareSubtitles();
            createPlayerView();
        } catch (Exception ignored) {
            error = "native_player_invalid_request";
            finish();
        }
    }

    private void createPlayerView() {
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);
        playerView = new PlayerView(this);
        playerView.setBackgroundColor(Color.BLACK);
        playerView.setUseController(true);
        playerView.setControllerShowTimeoutMs(5000);
        playerView.setShowBuffering(PlayerView.SHOW_BUFFERING_WHEN_PLAYING);
        root.addView(playerView, new FrameLayout.LayoutParams(-1, -1));

        TextView heading = new TextView(this);
        String title = request.optString("title", "");
        String subtitle = request.optString("subtitle", "");
        heading.setText(title + (subtitle.isEmpty() ? "" : "\n" + subtitle));
        heading.setTextColor(Color.WHITE);
        heading.setTextSize(20);
        heading.setShadowLayer(3, 1, 1, Color.BLACK);
        // TVs crop the picture's edges (overscan): keep everything 5% inside the screen
        int safeX = (int) (getResources().getDisplayMetrics().widthPixels * 0.05f);
        int safeY = (int) (getResources().getDisplayMetrics().heightPixels * 0.05f);
        heading.setPadding(safeX, safeY, safeX, safeY);
        android.view.View controls = playerView.findViewById(androidx.media3.ui.R.id.exo_controller);
        if (controls != null) controls.setPadding(safeX, safeY, safeX, safeY);
        root.addView(heading, new FrameLayout.LayoutParams(-1, -2, Gravity.TOP));
        playerView.setControllerVisibilityListener((PlayerView.ControllerVisibilityListener) heading::setVisibility);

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
        playerView.requestFocus();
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
        boolean center = key == KeyEvent.KEYCODE_DPAD_CENTER || key == KeyEvent.KEYCODE_ENTER || key == KeyEvent.KEYCODE_NUMPAD_ENTER;
        boolean playPause = key == KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE;
        boolean seekKey = key == KeyEvent.KEYCODE_DPAD_LEFT || key == KeyEvent.KEYCODE_DPAD_RIGHT;
        boolean vertical = key == KeyEvent.KEYCODE_DPAD_UP || key == KeyEvent.KEYCODE_DPAD_DOWN;
        if (player == null || playerView == null) return super.dispatchKeyEvent(event);
        boolean down = event.getAction() == KeyEvent.ACTION_DOWN;
        if (playPause) {
            if (down && event.getRepeatCount() == 0) player.setPlayWhenReady(!player.getPlayWhenReady());
            return true;
        }
        boolean visible = playerView.isControllerFullyVisible();
        boolean seeking = SystemClock.uptimeMillis() - lastSeekAt < 2500;
        // left/right seek 10 s while the controls are hidden (and right after a seek); otherwise the
        // arrows move between the buttons (subtitles, audio, settings) and OK presses the focused one
        if (seekKey && (!visible || seeking)) {
            if (down && player.isCurrentMediaItemSeekable()) {
                long target = Math.max(0, player.getCurrentPosition() + (key == KeyEvent.KEYCODE_DPAD_LEFT ? -10000 : 10000));
                long duration = player.getDuration();
                if (duration != C.TIME_UNSET) target = Math.min(target, Math.max(0, duration));
                player.seekTo(target);
                lastSeekAt = SystemClock.uptimeMillis();
                playerView.showController();
            }
            return true;
        }
        if (!visible && (center || vertical)) {
            // hidden: OK pauses / plays and shows the controls, up/down only show them
            if (down && event.getRepeatCount() == 0) {
                if (center) player.setPlayWhenReady(!player.getPlayWhenReady());
                playerView.showController();
            }
            return true;
        }
        if (visible && down) playerView.showController(); // any key keeps the controls up
        return super.dispatchKeyEvent(event);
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
            sendProgress();
            Intent result = new Intent()
                .putExtra("positionMs", positionMs)
                .putExtra("durationMs", durationMs)
                .putExtra("ended", ended)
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
        super.onSaveInstanceState(state);
    }

    @Override
    protected void onStop() {
        handler.removeCallbacks(progress);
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
        if (isFinishing()) {
            for (File file : subtitleFiles) file.delete();
            if (requestFile != null) requestFile.delete();
        }
        super.onDestroy();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) hideSystemBars();
    }

    private void hideSystemBars() {
        WindowInsetsControllerCompat bars = WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        bars.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
        bars.hide(WindowInsetsCompat.Type.systemBars());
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
