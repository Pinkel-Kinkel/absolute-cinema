package app.cinema.player.home;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Matrix;
import android.graphics.Paint;
import android.graphics.drawable.Drawable;
import android.util.SparseArray;
import androidx.annotation.NonNull;
import com.bumptech.glide.Glide;
import com.bumptech.glide.RequestBuilder;
import com.bumptech.glide.RequestManager;
import com.bumptech.glide.load.DecodeFormat;
import com.bumptech.glide.load.MultiTransformation;
import com.bumptech.glide.load.Transformation;
import com.bumptech.glide.load.engine.DiskCacheStrategy;
import com.bumptech.glide.load.engine.bitmap_recycle.BitmapPool;
import com.bumptech.glide.load.model.GlideUrl;
import com.bumptech.glide.load.model.LazyHeaders;
import com.bumptech.glide.load.resource.bitmap.BitmapTransformation;
import com.bumptech.glide.load.resource.bitmap.CenterCrop;
import com.bumptech.glide.load.resource.bitmap.RoundedCorners;
import com.bumptech.glide.request.RequestOptions;
import com.bumptech.glide.request.target.Target;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.List;

/** Glide image loading, fallback chains, transforms, and row preloading. */
public final class HomeImages {

    private static final String USER_AGENT =
        "Mozilla/5.0 (Linux; Android 12; Android TV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

    private static final LazyHeaders HEADERS = new LazyHeaders.Builder()
        .addHeader("User-Agent", USER_AGENT)
        .build();

    private static final CenterCrop CENTER_CROP = new CenterCrop();
    private static final TopCropTransform TOP_CROP = new TopCropTransform(0.22f);

    private static final SparseArray<RequestOptions> CARD_OPTIONS_CACHE = new SparseArray<>();
    private static int cachedOptionsScreenWidth = -1;

    private HomeImages() {}

    public static Object model(String url) {
        if (url == null || url.isEmpty()) return null;
        if (url.startsWith("http://") || url.startsWith("https://")) {
            return new GlideUrl(url, HEADERS);
        }
        return url;
    }

    public static RequestOptions cardOptions(int kind, boolean top, int w, int h, int radius) {
        int sw = Ui.screenWidth();
        if (sw != cachedOptionsScreenWidth) {
            CARD_OPTIONS_CACHE.clear();
            cachedOptionsScreenWidth = sw;
        }
        int key = (kind << 1) | (top ? 1 : 0);
        RequestOptions cached = CARD_OPTIONS_CACHE.get(key);
        if (cached != null) return cached;

        Transformation<Bitmap> crop = top ? TOP_CROP : CENTER_CROP;
        RequestOptions opts = new RequestOptions()
            .override(w, h)
            .transform(new MultiTransformation<>(crop, new RoundedCorners(Math.max(1, radius))))
            .diskCacheStrategy(DiskCacheStrategy.ALL)
            .dontAnimate();
        CARD_OPTIONS_CACHE.put(key, opts);
        return opts;
    }

    public static RequestOptions backdropOptions(int w, int h) {
        return new RequestOptions()
            .override(w, h)
            .centerCrop()
            .format(DecodeFormat.PREFER_RGB_565)
            .diskCacheStrategy(DiskCacheStrategy.ALL)
            .dontAnimate();
    }

    public static RequestOptions fitLogoOptions(int maxW, int maxH) {
        return new RequestOptions()
            .override(maxW, maxH)
            .fitCenter()
            .diskCacheStrategy(DiskCacheStrategy.ALL)
            .dontAnimate();
    }

    public static RequestOptions avatarOptions(int size, int radius) {
        return new RequestOptions()
            .override(size, size)
            .transform(new MultiTransformation<>(CENTER_CROP, new RoundedCorners(Math.max(1, radius))))
            .diskCacheStrategy(DiskCacheStrategy.ALL)
            .dontAnimate();
    }

    /** Load img with fallback chain through alt[] into a Target. */
    public static void loadCardImage(Context ctx, String img, List<String> alt,
                                     RequestOptions opts, Target<Drawable> target) {
        if (ctx == null) return;
        RequestManager rm = Glide.with(ctx);
        RequestBuilder<Drawable> builder = buildFallbackChain(rm, img, alt, opts);
        if (builder == null) {
            rm.clear(target);
            target.onLoadFailed(null);
            return;
        }
        builder.into(target);
    }

    private static RequestBuilder<Drawable> buildFallbackChain(RequestManager rm, String img,
                                                               List<String> alt, RequestOptions opts) {
        // Collect unique non-empty urls: [img, alt...]
        int altCount = alt == null ? 0 : alt.size();
        String[] urls = new String[1 + altCount];
        int count = 0;
        if (img != null && !img.isEmpty()) urls[count++] = img;
        if (alt != null) {
            for (int i = 0; i < altCount; i++) {
                String u = alt.get(i);
                if (u != null && !u.isEmpty() && !u.equals(img)) {
                    urls[count++] = u;
                }
            }
        }
        if (count == 0) return null;

        RequestBuilder<Drawable> chain = null;
        for (int i = count - 1; i >= 0; i--) {
            RequestBuilder<Drawable> step = rm.asDrawable().load(model(urls[i])).apply(opts);
            if (chain != null) {
                step = step.error(chain);
            }
            chain = step;
        }
        return chain;
    }

    /** Preload the first 8 card images of the next 3 rows starting after focusedRowIndex. */
    public static void preloadUpcomingRows(Context ctx, List<HomeModel.Row> rows, int focusedRowIndex) {
        if (ctx == null || rows == null || rows.isEmpty()) return;
        RequestManager rm;
        try {
            rm = Glide.with(ctx);
        } catch (Throwable ignored) {
            return;
        }
        int radius = Ui.px(12);
        int start = Math.max(0, focusedRowIndex + 1);
        int end = Math.min(rows.size(), start + 3);
        for (int r = start; r < end; r++) {
            HomeModel.Row row = rows.get(r);
            int w = HomeCardView.imageWidthForKind(row.kind);
            int h = HomeCardView.imageHeightForKind(row.kind);
            int limit = Math.min(8, row.cards.size());
            for (int c = 0; c < limit; c++) {
                HomeModel.Card card = row.cards.get(c);
                String url = card.img;
                if ((url == null || url.isEmpty()) && !card.alt.isEmpty()) {
                    url = card.alt.get(0);
                }
                if (url == null || url.isEmpty()) continue;
                RequestOptions opts = cardOptions(row.kind, card.top, w, h, radius);
                rm.asDrawable().load(model(url)).apply(opts).preload(w, h);
            }
        }
    }

    /** Center-crop horizontally, anchored at verticalAnchor (0.22 = 22% from the top) vertically. */
    public static final class TopCropTransform extends BitmapTransformation {
        private static final String ID_PREFIX = "app.cinema.player.home.TopCropTransform.";
        private final float anchor;
        private final byte[] idBytes;

        public TopCropTransform(float anchor) {
            this.anchor = anchor;
            this.idBytes = (ID_PREFIX + anchor).getBytes(StandardCharsets.UTF_8);
        }

        @Override
        protected Bitmap transform(@NonNull BitmapPool pool, @NonNull Bitmap toTransform,
                                   int outWidth, int outHeight) {
            if (toTransform.getWidth() == outWidth && toTransform.getHeight() == outHeight) {
                return toTransform;
            }
            float scaleX = (float) outWidth / toTransform.getWidth();
            float scaleY = (float) outHeight / toTransform.getHeight();
            float scale = Math.max(scaleX, scaleY);
            float dx = (outWidth - toTransform.getWidth() * scale) * 0.5f;
            float dy = (outHeight - toTransform.getHeight() * scale) * anchor;

            Matrix matrix = new Matrix();
            matrix.setScale(scale, scale);
            matrix.postTranslate(dx, dy);

            Bitmap.Config cfg = toTransform.getConfig() != null ? toTransform.getConfig() : Bitmap.Config.ARGB_8888;
            Bitmap result = pool.get(outWidth, outHeight, cfg);
            result.setHasAlpha(toTransform.hasAlpha());
            Canvas canvas = new Canvas(result);
            Paint paint = new Paint(Paint.DITHER_FLAG | Paint.FILTER_BITMAP_FLAG);
            canvas.drawBitmap(toTransform, matrix, paint);
            return result;
        }

        @Override
        public boolean equals(Object o) {
            return o instanceof TopCropTransform && Float.compare(((TopCropTransform) o).anchor, anchor) == 0;
        }

        @Override
        public int hashCode() {
            return (ID_PREFIX + anchor).hashCode();
        }

        @Override
        public void updateDiskCacheKey(@NonNull MessageDigest messageDigest) {
            messageDigest.update(idBytes);
        }
    }
}
