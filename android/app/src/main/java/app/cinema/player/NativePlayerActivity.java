package app.cinema.player;

import android.content.Intent;
import android.graphics.Color;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.ResultReceiver;
import android.view.Gravity;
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
    private PlayerView playerView;
    private ExoPlayer player;
    private long positionMs;
    private long durationMs;
    private boolean playWhenReady = true;
    private boolean ended;
    private boolean resultSent;
    private int subtitleIndex = -1;
    private String error;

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
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        hideSystemBars();
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                finish();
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
        playerView.setControllerShowTimeoutMs(4000);
        playerView.setShowBuffering(PlayerView.SHOW_BUFFERING_WHEN_PLAYING);
        root.addView(playerView, new FrameLayout.LayoutParams(-1, -1));

        TextView heading = new TextView(this);
        String title = request.optString("title", "");
        String subtitle = request.optString("subtitle", "");
        heading.setText(title + (subtitle.isEmpty() ? "" : "\n" + subtitle));
        heading.setTextColor(Color.WHITE);
        heading.setTextSize(20);
        heading.setShadowLayer(3, 1, 1, Color.BLACK);
        int padding = (int) (24 * getResources().getDisplayMetrics().density);
        heading.setPadding(padding, padding, padding, padding);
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
            player.addListener(new Player.Listener() {
                @Override
                public void onTracksChanged(Tracks tracks) {
                    selectSubtitle(tracks);
                }

                @Override
                public void onPlaybackStateChanged(int state) {
                    if (state == Player.STATE_ENDED) {
                        ended = true;
                        finish();
                    }
                }

                @Override
                public void onPlayerError(PlaybackException failure) {
                    error = "native_playback_error_" + failure.errorCode;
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
        boolean toggle = key == KeyEvent.KEYCODE_DPAD_CENTER || key == KeyEvent.KEYCODE_ENTER
            || key == KeyEvent.KEYCODE_NUMPAD_ENTER || key == KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE;
        boolean seek = key == KeyEvent.KEYCODE_DPAD_LEFT || key == KeyEvent.KEYCODE_DPAD_RIGHT;
        boolean show = key == KeyEvent.KEYCODE_DPAD_UP || key == KeyEvent.KEYCODE_DPAD_DOWN;
        if (toggle || seek || show) {
            if (event.getAction() == KeyEvent.ACTION_DOWN && player != null) {
                if (toggle && event.getRepeatCount() == 0) player.setPlayWhenReady(!player.getPlayWhenReady());
                if (seek && player.isCurrentMediaItemSeekable()) {
                    long target = Math.max(0, player.getCurrentPosition() + (key == KeyEvent.KEYCODE_DPAD_LEFT ? -10000 : 10000));
                    long duration = player.getDuration();
                    if (duration != C.TIME_UNSET) target = Math.min(target, Math.max(0, duration));
                    player.seekTo(target);
                }
                playerView.showController();
            }
            return true;
        }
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
        progressReceiver.send(0, data);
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
                .putExtra("ended", ended);
            if (error != null) result.putExtra("error", error);
            setResult(RESULT_OK, result);
        }
        super.finish();
    }

    @Override
    protected void onSaveInstanceState(Bundle state) {
        capturePosition();
        state.putLong("positionMs", positionMs);
        state.putLong("durationMs", durationMs);
        state.putBoolean("playWhenReady", playWhenReady);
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
