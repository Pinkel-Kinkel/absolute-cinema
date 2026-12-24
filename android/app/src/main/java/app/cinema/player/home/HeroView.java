package app.cinema.player.home;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.LinearGradient;
import android.graphics.Paint;
import android.graphics.RectF;
import android.graphics.Shader;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.text.TextUtils;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.animation.DecelerateInterpolator;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.appcompat.content.res.AppCompatResources;
import com.bumptech.glide.Glide;
import com.bumptech.glide.request.target.CustomTarget;
import com.bumptech.glide.request.transition.Transition;
import app.cinema.player.R;
import java.util.ArrayList;
import java.util.List;
import java.util.Objects;

/** Top 54% banner: 16:9 end-aligned backdrop with 200ms crossfade, scrims, metadata, and action buttons. */
public final class HeroView extends FrameLayout {

    public static final int MOVE_OK = 1;
    public static final int MOVE_BEFORE_FIRST = -1;
    public static final int MOVE_PAST_LAST = 2;

    public interface Listener {
        void onHeroButtonFocused(HomeModel.HeroButton button);
        void onHeroButtonClicked(HomeModel.HeroButton button);
    }

    private static final DecelerateInterpolator DECEL = new DecelerateInterpolator();

    private final FrameLayout bgContainer;
    private ImageView bgFront;
    private ImageView bgBack;
    private final BackdropScrimView scrimView;

    private final ImageView logoView;
    private final TextView titleView;
    private final LinearLayout metaRow;
    private final TextView matchView;
    private final LinearLayout imdbWrap;
    private final TextView imdbScoreView;
    private final LinearLayout rtWrap;
    private final ImageView rtIconView;
    private final TextView rtScoreView;
    private final TextView factsView;
    private final TextView descView;
    private final LinearLayout buttonsRow;
    private final List<HeroButtonView> buttonViews = new ArrayList<>();

    private HomeModel.Hero currentHero;
    private String shownBgUrl;
    private String pendingBgUrl;
    private String pendingLogoUrl;
    private String lastFocusedButtonId;
    private boolean rtl = true;
    private Listener listener;

    private final int heroHeight;
    private final int bgWidth;
    private final int logoMaxW;
    private final int logoMaxH;

    // Each picture belongs to its own ImageView: Glide takes a bitmap back when its target is cleared,
    // so the one on screen must not share a target with the one being loaded.
    private final com.bumptech.glide.request.RequestListener<Drawable> bgListener = new com.bumptech.glide.request.RequestListener<Drawable>() {
        @Override
        public boolean onLoadFailed(@Nullable com.bumptech.glide.load.engine.GlideException e, Object model,
                                    @NonNull com.bumptech.glide.request.target.Target<Drawable> target, boolean first) {
            pendingBgUrl = null;
            return false;
        }

        @Override
        public boolean onResourceReady(@NonNull Drawable resource, @NonNull Object model,
                                       com.bumptech.glide.request.target.Target<Drawable> target,
                                       @NonNull com.bumptech.glide.load.DataSource source, boolean first) {
            final String loaded = pendingBgUrl;
            final boolean fade = shownBgUrl != null;
            fading = true;
            bgBack.bringToFront();
            bgBack.setAlpha(fade ? 0f : 1f);
            shownBgUrl = loaded;
            pendingBgUrl = null;
            if (fade) bgBack.animate().alpha(1f).setDuration(200).withEndAction(HeroView.this::finishFade).start();
            else finishFade();
            return false;
        }
    };
    private boolean fading;

    /** The new picture is fully shown: the old one is given back. */
    private void finishFade() {
        if (!fading) return;
        fading = false;
        swapBgViews();
        bgFront.setAlpha(1f);
        final ImageView old = bgBack;
        post(() -> { if (old == bgBack && !fading && pendingBgUrl == null) clearImage(old); });
    }

    private void clearImage(ImageView v) {
        try { Glide.with(getContext()).clear(v); } catch (Throwable ignored) {}
        v.setImageDrawable(null);
    }

    private final CustomTarget<Drawable> logoTarget = new CustomTarget<Drawable>() {
        @Override
        public void onResourceReady(@NonNull Drawable resource, @Nullable Transition<? super Drawable> transition) {
            if (pendingLogoUrl == null) return;
            logoView.setImageDrawable(resource);
            logoView.setVisibility(VISIBLE);
            titleView.setVisibility(GONE);
        }

        @Override
        public void onLoadCleared(@Nullable Drawable placeholder) {
            logoView.setImageDrawable(null);
        }

        @Override
        public void onLoadFailed(@Nullable Drawable errorDrawable) {
            logoView.setImageDrawable(null);
            logoView.setVisibility(GONE);
            titleView.setVisibility(VISIBLE);
        }
    };

    public HeroView(Context ctx, int heroHeight) {
        super(ctx);
        this.heroHeight = heroHeight;
        this.bgWidth = Math.min(Ui.screenWidth(), Math.round(heroHeight * 16f / 9f));
        this.logoMaxW = Ui.px(440);
        this.logoMaxH = Ui.px(136);

        setClipChildren(false);
        setClipToPadding(false);

        // 16:9 backdrop container aligned to END side.
        bgContainer = new FrameLayout(ctx);
        bgFront = new ImageView(ctx);
        bgFront.setScaleType(ImageView.ScaleType.CENTER_CROP);
        bgBack = new ImageView(ctx);
        bgBack.setScaleType(ImageView.ScaleType.CENTER_CROP);
        bgContainer.addView(bgFront, new LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT));
        bgContainer.addView(bgBack, new LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT));

        LayoutParams bgLp = new LayoutParams(bgWidth, LayoutParams.MATCH_PARENT);
        bgLp.gravity = Gravity.END | Gravity.TOP;
        addView(bgContainer, bgLp);

        // Start-side + bottom scrims.
        scrimView = new BackdropScrimView(ctx, bgWidth);
        addView(scrimView, new LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT));

        // Text & actions column at START side, bottom-aligned.
        LinearLayout textCol = new LinearLayout(ctx);
        textCol.setOrientation(LinearLayout.VERTICAL);
        textCol.setGravity(Gravity.START | Gravity.BOTTOM);
        textCol.setClipChildren(false);
        textCol.setClipToPadding(false);

        LayoutParams colLp = new LayoutParams(Ui.px(560), LayoutParams.WRAP_CONTENT);
        colLp.gravity = Gravity.START | Gravity.BOTTOM;
        colLp.setMarginStart(Ui.px(172));
        colLp.bottomMargin = Ui.px(28);
        addView(textCol, colLp);

        // Title logo (max 440x136, aligned start-bottom).
        logoView = new ImageView(ctx);
        logoView.setAdjustViewBounds(true);
        logoView.setMaxWidth(logoMaxW);
        logoView.setMaxHeight(logoMaxH);
        logoView.setScaleType(ImageView.ScaleType.FIT_CENTER);
        logoView.setVisibility(GONE);
        LinearLayout.LayoutParams logoLp = new LinearLayout.LayoutParams(
            LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT);
        logoLp.gravity = Gravity.START;
        textCol.addView(logoView, logoLp);

        // Fallback title text (48px weight 900, max 2 lines).
        titleView = new TextView(ctx);
        titleView.setTypeface(Ui.font(ctx, 900));
        titleView.setTextSize(TypedValue.COMPLEX_UNIT_PX, Ui.pxf(48));
        titleView.setTextColor(Color.WHITE);
        titleView.setMaxLines(2);
        titleView.setEllipsize(TextUtils.TruncateAt.END);
        titleView.setLineSpacing(0f, 1.05f);
        titleView.setGravity(Gravity.START);
        titleView.setTextAlignment(TEXT_ALIGNMENT_VIEW_START);
        textCol.addView(titleView, new LinearLayout.LayoutParams(
            LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT));

        // Meta row: match %, IMDb chip, Rotten Tomatoes score.
        metaRow = new LinearLayout(ctx);
        metaRow.setOrientation(LinearLayout.HORIZONTAL);
        metaRow.setGravity(Gravity.CENTER_VERTICAL);
        LinearLayout.LayoutParams metaLp = new LinearLayout.LayoutParams(
            LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT);
        metaLp.topMargin = Ui.px(10);
        textCol.addView(metaRow, metaLp);

        matchView = new TextView(ctx);
        matchView.setTypeface(Ui.font(ctx, 700));
        matchView.setTextSize(TypedValue.COMPLEX_UNIT_PX, Ui.pxf(14));
        matchView.setTextColor(Ui.COLOR_GOOD);
        matchView.setSingleLine(true);
        LinearLayout.LayoutParams matchLp = new LinearLayout.LayoutParams(
            LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT);
        matchLp.setMarginEnd(Ui.px(8));
        Ui.chip(matchView, 0x1F3DDC84, 0x333DDC84);
        metaRow.addView(matchView, matchLp);

        imdbWrap = new LinearLayout(ctx);
        imdbWrap.setOrientation(LinearLayout.HORIZONTAL);
        imdbWrap.setGravity(Gravity.CENTER_VERTICAL);
        imdbWrap.setLayoutDirection(LAYOUT_DIRECTION_LTR);
        LinearLayout.LayoutParams imdbWrapLp = new LinearLayout.LayoutParams(
            LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT);
        Ui.chip(imdbWrap, 0, 0x26FFFFFF);
        metaRow.addView(imdbWrap, imdbWrapLp);
        // the chip itself reads left to right, so its own "end" margin would land on the wrong side
        View gap = new View(ctx);
        metaRow.addView(gap, new LinearLayout.LayoutParams(Ui.px(8), 1));

        TextView imdbTag = new TextView(ctx);
        imdbTag.setText("IMDb");
        imdbTag.setTypeface(Ui.font(ctx, 900));
        imdbTag.setTextSize(TypedValue.COMPLEX_UNIT_PX, Ui.pxf(10));
        imdbTag.setTextColor(Color.BLACK);
        imdbTag.setIncludeFontPadding(false);
        int padH = Ui.px(4);
        int padV = Ui.px(2);
        imdbTag.setPadding(padH, padV, padH, padV);
        GradientDrawable goldBg = new GradientDrawable();
        goldBg.setColor(Ui.COLOR_GOLD);
        goldBg.setCornerRadius(Ui.pxf(3));
        imdbTag.setBackground(goldBg);
        imdbWrap.addView(imdbTag);

        imdbScoreView = new TextView(ctx);
        imdbScoreView.setTypeface(Ui.font(ctx, 800));
        imdbScoreView.setTextSize(TypedValue.COMPLEX_UNIT_PX, Ui.pxf(14));
        imdbScoreView.setTextColor(Color.WHITE);
        imdbScoreView.setSingleLine(true);
        LinearLayout.LayoutParams imdbScoreLp = new LinearLayout.LayoutParams(
            LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT);
        imdbScoreLp.leftMargin = Ui.px(5);
        imdbWrap.addView(imdbScoreView, imdbScoreLp);

        rtWrap = new LinearLayout(ctx);
        rtWrap.setOrientation(LinearLayout.HORIZONTAL);
        rtWrap.setGravity(Gravity.CENTER_VERTICAL);
        rtWrap.setLayoutDirection(LAYOUT_DIRECTION_LTR);
        Ui.chip(rtWrap, 0, 0x26FFFFFF);
        metaRow.addView(rtWrap);

        rtIconView = new ImageView(ctx);
        int tomatoSz = Ui.px(16);
        rtWrap.addView(rtIconView, new LinearLayout.LayoutParams(tomatoSz, tomatoSz));

        rtScoreView = new TextView(ctx);
        rtScoreView.setTypeface(Ui.font(ctx, 800));
        rtScoreView.setTextSize(TypedValue.COMPLEX_UNIT_PX, Ui.pxf(14));
        rtScoreView.setTextColor(Color.WHITE);
        rtScoreView.setSingleLine(true);
        LinearLayout.LayoutParams rtScoreLp = new LinearLayout.LayoutParams(
            LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT);
        rtScoreLp.leftMargin = Ui.px(4);
        rtWrap.addView(rtScoreView, rtScoreLp);

        // Facts line (19px weight 500 #d6d6de single line).
        factsView = new TextView(ctx);
        factsView.setTypeface(Ui.font(ctx, 500));
        factsView.setTextSize(TypedValue.COMPLEX_UNIT_PX, Ui.pxf(19));
        factsView.setTextColor(Ui.COLOR_HERO_FACTS);
        factsView.setSingleLine(true);
        factsView.setEllipsize(TextUtils.TruncateAt.END);
        factsView.setTextAlignment(TEXT_ALIGNMENT_VIEW_START);
        LinearLayout.LayoutParams factsLp = new LinearLayout.LayoutParams(
            LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT);
        factsLp.topMargin = Ui.px(6);
        textCol.addView(factsView, factsLp);

        // Description (16px line-height 1.6 max 2 lines #e2e2e8).
        descView = new TextView(ctx);
        descView.setTypeface(Ui.font(ctx, 400));
        descView.setTextSize(TypedValue.COMPLEX_UNIT_PX, Ui.pxf(16));
        descView.setTextColor(Ui.COLOR_HERO_DESC);
        descView.setMaxLines(2);
        descView.setEllipsize(TextUtils.TruncateAt.END);
        descView.setLineSpacing(Ui.pxf(16f * 0.6f), 1.0f);
        descView.setTextAlignment(TEXT_ALIGNMENT_VIEW_START);
        LinearLayout.LayoutParams descLp = new LinearLayout.LayoutParams(
            LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT);
        descLp.topMargin = Ui.px(6);
        textCol.addView(descView, descLp);

        // Action buttons row.
        buttonsRow = new LinearLayout(ctx);
        buttonsRow.setOrientation(LinearLayout.HORIZONTAL);
        buttonsRow.setGravity(Gravity.CENTER_VERTICAL);
        buttonsRow.setClipChildren(false);
        buttonsRow.setClipToPadding(false);
        LinearLayout.LayoutParams btnRowLp = new LinearLayout.LayoutParams(
            LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT);
        btnRowLp.topMargin = Ui.px(16);
        textCol.addView(buttonsRow, btnRowLp);
    }

    public void setListener(Listener listener) {
        this.listener = listener;
    }

    public void setRtl(boolean rtl) {
        if (this.rtl == rtl) return;
        this.rtl = rtl;
        scrimView.setRtl(rtl);
    }

    public void bind(@Nullable HomeModel.Hero hero) {
        if (Objects.equals(currentHero, hero)) return;
        boolean heroHadFocus = hasFocus();
        HomeModel.HeroButton prevFocusedBtn = getFocusedButton();
        String prevFocusedId = prevFocusedBtn != null ? prevFocusedBtn.id : lastFocusedButtonId;

        currentHero = hero;
        if (hero == null) {
            setVisibility(INVISIBLE);
            return;
        }
        setVisibility(VISIBLE);

        // Texts update immediately.
        titleView.setText(hero.title);

        if (!Objects.equals(pendingLogoUrl, hero.logo)) {
            pendingLogoUrl = hero.logo;
            try { Glide.with(getContext()).clear(logoTarget); } catch (Throwable ignored) {}
            if (hero.logo != null && !hero.logo.isEmpty()) {
                logoView.setVisibility(GONE);
                titleView.setVisibility(VISIBLE);
                Glide.with(getContext())
                    .asDrawable()
                    .load(HomeImages.model(hero.logo))
                    .apply(HomeImages.fitLogoOptions(logoMaxW, logoMaxH))
                    .into(logoTarget);
            } else {
                logoView.setImageDrawable(null);
                logoView.setVisibility(GONE);
                titleView.setVisibility(VISIBLE);
            }
        }

        boolean anyMeta = false;
        if (hero.match != null) {
            matchView.setText(hero.match);
            matchView.setVisibility(VISIBLE);
            anyMeta = true;
        } else {
            matchView.setVisibility(GONE);
        }
        if (hero.imdb != null) {
            imdbScoreView.setText(hero.imdb);
            imdbWrap.setVisibility(VISIBLE);
            anyMeta = true;
        } else {
            imdbWrap.setVisibility(GONE);
        }
        if (hero.rt != null) {
            rtIconView.setImageDrawable(AppCompatResources.getDrawable(getContext(),
                Ui.isRtFresh(hero.rt) ? R.drawable.ic_home_tomato_fresh : R.drawable.ic_home_tomato_rotten));
            rtScoreView.setText(hero.rt);
            rtWrap.setVisibility(VISIBLE);
            anyMeta = true;
        } else {
            rtWrap.setVisibility(GONE);
        }
        metaRow.setVisibility(anyMeta ? VISIBLE : GONE);

        if (hero.facts != null) {
            factsView.setText(hero.facts);
            factsView.setVisibility(VISIBLE);
        } else {
            factsView.setVisibility(GONE);
        }

        if (hero.desc != null) {
            descView.setText(hero.desc);
            descView.setVisibility(VISIBLE);
        } else {
            descView.setVisibility(GONE);
        }

        bindButtons(hero.buttons, heroHadFocus, prevFocusedId);
        loadBackdrop(hero.bg);
    }

    private void bindButtons(List<HomeModel.HeroButton> buttons, boolean heroHadFocus, String prevFocusedId) {
        int count = buttons.size();
        int btnHeight = Ui.px(46);
        int gap = Ui.px(10);

        while (buttonViews.size() < count) {
            HeroButtonView bv = new HeroButtonView(getContext());
            bv.setOnFocusChangeListener((v, hasFocus) -> {
                HeroButtonView hb = (HeroButtonView) v;
                hb.onFocusUpdated(hasFocus);
                if (hasFocus && hb.button != null) {
                    lastFocusedButtonId = hb.button.id;
                    if (listener != null) listener.onHeroButtonFocused(hb.button);
                }
            });
            bv.setOnClickListener(v -> {
                HeroButtonView hb = (HeroButtonView) v;
                if (hb.button != null && !hb.button.disabled && listener != null) {
                    listener.onHeroButtonClicked(hb.button);
                }
            });
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                LayoutParams.WRAP_CONTENT, btnHeight);
            lp.setMarginEnd(gap);
            buttonsRow.addView(bv, lp);
            buttonViews.add(bv);
        }
        while (buttonViews.size() > count) {
            int last = buttonViews.size() - 1;
            buttonsRow.removeViewAt(last);
            buttonViews.remove(last);
        }

        HeroButtonView restoreTarget = null;
        for (int i = 0; i < count; i++) {
            HomeModel.HeroButton b = buttons.get(i);
            HeroButtonView bv = buttonViews.get(i);
            bv.bind(b, i == 0);
            if (!b.disabled && Objects.equals(prevFocusedId, b.id)) {
                restoreTarget = bv;
            }
        }

        if (heroHadFocus) {
            if (restoreTarget != null) {
                if (!restoreTarget.isFocused()) restoreTarget.requestFocus();
            } else {
                focusFirstEnabledButton();
            }
        }
    }

    private void loadBackdrop(@Nullable String bgUrl) {
        if (Objects.equals(bgUrl, shownBgUrl) && pendingBgUrl == null) return;
        if (Objects.equals(bgUrl, pendingBgUrl)) return;

        // a fade still running ends now, so the hidden view is free for the next picture
        if (fading) {
            bgBack.animate().cancel();
            finishFade();
        }
        pendingBgUrl = bgUrl;

        if (bgUrl == null || bgUrl.isEmpty()) {
            shownBgUrl = null;
            pendingBgUrl = null;
            clearImage(bgFront);
            clearImage(bgBack);
            return;
        }

        bgBack.setAlpha(0f);
        Glide.with(getContext())
            .asDrawable()
            .load(HomeImages.model(bgUrl))
            .apply(HomeImages.backdropOptions(bgWidth, heroHeight))
            .listener(bgListener)
            .into(bgBack);
    }

    private void swapBgViews() {
        ImageView tmp = bgFront;
        bgFront = bgBack;
        bgBack = tmp;
    }

    public boolean focusFirstEnabledButton() {
        for (int i = 0; i < buttonViews.size(); i++) {
            HeroButtonView bv = buttonViews.get(i);
            if (bv.button != null && !bv.button.disabled) {
                return bv.requestFocus();
            }
        }
        return false;
    }

    public boolean focusRememberedOrFirstButton() {
        if (lastFocusedButtonId != null) {
            for (int i = 0; i < buttonViews.size(); i++) {
                HeroButtonView bv = buttonViews.get(i);
                if (bv.button != null && !bv.button.disabled && lastFocusedButtonId.equals(bv.button.id)) {
                    return bv.requestFocus();
                }
            }
        }
        return focusFirstEnabledButton();
    }

    public int moveHorizontal(int delta) {
        int cur = -1;
        for (int i = 0; i < buttonViews.size(); i++) {
            if (buttonViews.get(i).isFocused()) {
                cur = i;
                break;
            }
        }
        if (cur < 0) {
            return focusFirstEnabledButton() ? MOVE_OK : (delta < 0 ? MOVE_BEFORE_FIRST : MOVE_PAST_LAST);
        }
        for (int i = cur + delta; i >= 0 && i < buttonViews.size(); i += delta) {
            HeroButtonView bv = buttonViews.get(i);
            if (bv.button != null && !bv.button.disabled) {
                bv.requestFocus();
                return MOVE_OK;
            }
        }
        return delta < 0 ? MOVE_BEFORE_FIRST : MOVE_PAST_LAST;
    }

    @Nullable
    public HomeModel.HeroButton getFocusedButton() {
        for (int i = 0; i < buttonViews.size(); i++) {
            if (buttonViews.get(i).isFocused()) {
                return buttonViews.get(i).button;
            }
        }
        return null;
    }

    public boolean hasEnabledButtons() {
        for (int i = 0; i < buttonViews.size(); i++) {
            HeroButtonView bv = buttonViews.get(i);
            if (bv.button != null && !bv.button.disabled) return true;
        }
        return false;
    }

    public void cleanup() {
        clearImage(bgFront);
        clearImage(bgBack);
        try { Glide.with(getContext()).clear(logoTarget); } catch (Throwable ignored) {}
    }

    private static final class BackdropScrimView extends View {
        private final Paint sidePaint = new Paint();
        private final Paint bottomPaint = new Paint();
        private final int bgWidth;
        private boolean rtl = true;

        BackdropScrimView(Context ctx, int bgWidth) {
            super(ctx);
            this.bgWidth = bgWidth;
        }

        void setRtl(boolean rtl) {
            if (this.rtl == rtl) return;
            this.rtl = rtl;
            rebuildShaders(getWidth(), getHeight());
            invalidate();
        }

        @Override
        protected void onSizeChanged(int w, int h, int oldw, int oldh) {
            super.onSizeChanged(w, h, oldw, oldh);
            rebuildShaders(w, h);
        }

        private void rebuildShaders(int w, int h) {
            if (w <= 0 || h <= 0) return;
            // Side fade across backdrop width: 0%: 100%, 18%: 55%, 42%: 0%
            int[] sideColors = new int[]{0xFF07070B, 0x8C07070B, 0x0007070B};
            float[] sideStops = new float[]{0f, 0.18f, 0.42f};
            if (rtl) {
                // Backdrop sits on the LEFT [0..bgWidth]; its start side is x = bgWidth.
                float startX = Math.min(w, bgWidth);
                sidePaint.setShader(new LinearGradient(startX, 0, 0, 0, sideColors, sideStops, Shader.TileMode.CLAMP));
            } else {
                // Backdrop sits on the RIGHT [w - bgWidth..w]; its start side is x = w - bgWidth.
                float startX = Math.max(0, w - bgWidth);
                sidePaint.setShader(new LinearGradient(startX, 0, w, 0, sideColors, sideStops, Shader.TileMode.CLAMP));
            }

            // Bottom fade: 0 at 55% from bottom (y = 0.45h), 60% at 22% from bottom (y = 0.78h), 100% at bottom.
            int[] botColors = new int[]{0x0007070B, 0x0007070B, 0x9907070B, 0xFF07070B};
            float[] botStops = new float[]{0f, 0.45f, 0.78f, 1.0f};
            bottomPaint.setShader(new LinearGradient(0, 0, 0, h, botColors, botStops, Shader.TileMode.CLAMP));
        }

        @Override
        protected void onDraw(Canvas canvas) {
            int w = getWidth();
            int h = getHeight();
            if (rtl) {
                canvas.drawRect(0, 0, Math.min(w, bgWidth), h, sidePaint);
            } else {
                canvas.drawRect(Math.max(0, w - bgWidth), 0, w, h, sidePaint);
            }
            canvas.drawRect(0, 0, w, h, bottomPaint);
        }
    }

    private static final class HeroButtonView extends LinearLayout {
        private final Paint bgPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint ringPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final RectF boxRect = new RectF();
        private final RectF ringRect = new RectF();
        private final float radius;
        private final float ringRadius;
        private final float ringOffset;

        private final ImageView iconView;
        private final TextView labelView;

        HomeModel.HeroButton button;
        private boolean isPrimary;
        private String loadedIconId;
        private Drawable iconDrawable;

        HeroButtonView(Context ctx) {
            super(ctx);
            setWillNotDraw(false);
            setOrientation(HORIZONTAL);
            setGravity(Gravity.CENTER_VERTICAL);
            setClickable(true);
            setFocusable(true);
            setFocusableInTouchMode(false);
            if (Build.VERSION.SDK_INT >= 26) setDefaultFocusHighlightEnabled(false);

            int padH = Ui.px(22);
            setPadding(padH, 0, padH, 0);

            radius = Ui.pxf(12);
            float stroke = Ui.pxf(3);
            ringOffset = Ui.pxf(3) + stroke * 0.5f;
            ringRadius = radius + Ui.pxf(3);

            ringPaint.setStyle(Paint.Style.STROKE);
            ringPaint.setColor(Color.WHITE);
            ringPaint.setStrokeWidth(stroke);

            iconView = new ImageView(ctx);
            int iconSz = Ui.px(20);
            LayoutParams iconLp = new LayoutParams(iconSz, iconSz);
            iconLp.setMarginEnd(Ui.px(10));
            addView(iconView, iconLp);

            labelView = new TextView(ctx);
            labelView.setTypeface(Ui.font(ctx, 700));
            labelView.setTextSize(TypedValue.COMPLEX_UNIT_PX, Ui.pxf(16));
            labelView.setSingleLine(true);
            addView(labelView);
        }

        void bind(HomeModel.HeroButton btn, boolean primary) {
            this.button = btn;
            this.isPrimary = primary;
            labelView.setText(btn.label);
            setEnabled(!btn.disabled);
            setFocusable(!btn.disabled);
            setAlpha(btn.disabled ? 0.4f : 1f);

            if (!Objects.equals(loadedIconId, btn.id)) {
                loadedIconId = btn.id;
                Drawable d = AppCompatResources.getDrawable(getContext(), Ui.heroButtonIconRes(btn.id));
                iconDrawable = d != null ? d.mutate() : null;
                iconView.setImageDrawable(iconDrawable);
            }
            applyVisualState(isFocused());
        }

        void onFocusUpdated(boolean hasFocus) {
            applyVisualState(hasFocus);
            float targetScale = hasFocus ? 1.04f : 1.0f;
            animate().scaleX(targetScale).scaleY(targetScale).setDuration(120).setInterpolator(DECEL).start();
        }

        private void applyVisualState(boolean focused) {
            int fg;
            if (focused) {
                bgPaint.setColor(Color.WHITE);
                fg = Color.BLACK;
            } else if (isPrimary) {
                bgPaint.setColor(0xEBFFFFFF);
                fg = Color.BLACK;
            } else {
                bgPaint.setColor(0x24FFFFFF);
                fg = Color.WHITE;
            }
            labelView.setTextColor(fg);
            if (iconDrawable != null) {
                iconDrawable.setTint(fg);
            }
            invalidate();
        }

        @Override
        protected void onSizeChanged(int w, int h, int oldw, int oldh) {
            boxRect.set(0, 0, w, h);
            ringRect.set(-ringOffset, -ringOffset, w + ringOffset, h + ringOffset);
            setPivotX(w * 0.5f);
            setPivotY(h * 0.5f);
        }

        @Override
        protected void onDraw(Canvas canvas) {
            canvas.drawRoundRect(boxRect, radius, radius, bgPaint);
            if (isFocused()) {
                canvas.drawRoundRect(ringRect, ringRadius, ringRadius, ringPaint);
            }
        }
    }
}
