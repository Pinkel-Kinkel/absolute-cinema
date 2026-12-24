package app.cinema.player.home;

import android.content.Context;
import android.graphics.Typeface;
import android.graphics.fonts.Font;
import android.graphics.fonts.FontFamily;
import android.os.Build;
import android.util.DisplayMetrics;
import android.util.SparseArray;
import androidx.annotation.DrawableRes;
import app.cinema.player.R;

/** Design-unit scaling (1600px reference width), colors, and cached Heebo variable fonts. */
public final class Ui {

    public static final int COLOR_BG = 0xFF07070B;
    public static final int COLOR_BG_2 = 0xFF0E0E15;
    public static final int COLOR_TEXT = 0xFFF4F4F7;
    public static final int COLOR_MUTED = 0xFFA3A3B2;
    public static final int COLOR_FAINT = 0xFF6C6C7C;
    public static final int COLOR_ACCENT = 0xFFFF4D5A;
    public static final int COLOR_GOOD = 0xFF3DDC84;
    public static final int COLOR_GOLD = 0xFFF5C518;
    public static final int COLOR_LOW_MATCH = 0xFFC9C9D2;
    public static final int COLOR_BADGE_BG = 0xE60A0A0E;
    public static final int COLOR_LABEL = 0xFFDCDCE4;
    public static final int COLOR_WIDE_SUB = 0xFFCFCFD8;
    public static final int COLOR_HERO_FACTS = 0xFFD6D6DE;
    public static final int COLOR_HERO_DESC = 0xFFE2E2E8;
    public static final int COLOR_CHECK_DARK = 0xFF006622;

    private static int screenWidth = 1920;
    private static int screenHeight = 1080;
    private static float scale = 1920f / 1600f;
    private static final SparseArray<Typeface> FONT_CACHE = new SparseArray<>();

    private Ui() {}

    public static void init(Context ctx) {
        if (ctx == null) return;
        DisplayMetrics dm = ctx.getResources().getDisplayMetrics();
        if (dm.widthPixels > 0 && dm.heightPixels > 0) {
            updateSize(dm.widthPixels, dm.heightPixels);
        }
    }

    public static void updateSize(int w, int h) {
        if (w <= 0 || h <= 0) return;
        screenWidth = w;
        screenHeight = h;
        scale = w / 1600f;
    }

    public static int screenWidth() {
        return screenWidth;
    }

    public static int screenHeight() {
        return screenHeight;
    }

    public static int px(float n) {
        return Math.round(n * scale);
    }

    public static float pxf(float n) {
        return n * scale;
    }

    public static Typeface font(Context ctx, int weight) {
        synchronized (FONT_CACHE) {
            Typeface cached = FONT_CACHE.get(weight);
            if (cached != null) return cached;
        }
        Typeface tf = buildFont(ctx, weight);
        synchronized (FONT_CACHE) {
            FONT_CACHE.put(weight, tf);
        }
        return tf;
    }

    private static Typeface buildFont(Context ctx, int weight) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && ctx != null) {
            try {
                String variation = "'wght' " + weight;
                Font latin = new Font.Builder(ctx.getAssets(), "fonts/heebo_latin.ttf")
                    .setWeight(weight)
                    .setFontVariationSettings(variation)
                    .build();
                Font hebrew = new Font.Builder(ctx.getAssets(), "fonts/heebo_hebrew.ttf")
                    .setWeight(weight)
                    .setFontVariationSettings(variation)
                    .build();
                FontFamily latinFamily = new FontFamily.Builder(latin).build();
                FontFamily hebrewFamily = new FontFamily.Builder(hebrew).build();
                return new Typeface.CustomFallbackBuilder(latinFamily)
                    .addCustomFallback(hebrewFamily)
                    .setSystemFallback("sans-serif")
                    .build();
            } catch (Throwable ignored) {
                // Fall back to system sans-serif below.
            }
        }
        return Typeface.create("sans-serif", weight >= 600 ? Typeface.BOLD : Typeface.NORMAL);
    }

    @DrawableRes
    public static int railIconRes(String icon) {
        if (icon == null) return R.drawable.ic_home_nav_home;
        switch (icon) {
            case "search":
                return R.drawable.ic_home_nav_search;
            case "movies":
                return R.drawable.ic_home_nav_movies;
            case "series":
                return R.drawable.ic_home_nav_series;
            case "anime":
                return R.drawable.ic_home_nav_anime;
            case "myList":
                return R.drawable.ic_home_nav_mylist;
            case "settings":
                return R.drawable.ic_home_nav_settings;
            case "home":
            default:
                return R.drawable.ic_home_nav_home;
        }
    }

    @DrawableRes
    public static int heroButtonIconRes(String id) {
        if ("info".equals(id)) return R.drawable.ic_home_info;
        if ("trailer".equals(id)) return R.drawable.ic_home_nav_movies;
        return R.drawable.ic_home_play;
    }

    public static boolean isRtFresh(String rt) {
        if (rt == null) return true;
        int val = 0;
        boolean found = false;
        for (int i = 0; i < rt.length(); i++) {
            char c = rt.charAt(i);
            if (c >= '0' && c <= '9') {
                val = val * 10 + (c - '0');
                found = true;
            } else if (found) {
                break;
            }
        }
        return !found || val >= 60;
    }

    /** A thin rounded frame behind a rating. */
    static void chip(android.view.View v, int fill, int line) {
        android.graphics.drawable.GradientDrawable bg = new android.graphics.drawable.GradientDrawable();
        bg.setColor(fill);
        bg.setStroke(Math.max(1, px(1)), line);
        bg.setCornerRadius(pxf(8));
        v.setBackground(bg);
        v.setPadding(px(11), px(2), px(11), px(2));
    }
}
