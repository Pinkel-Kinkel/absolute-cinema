package app.cinema.player.home;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.LinearGradient;
import android.graphics.Paint;
import android.graphics.RectF;
import android.graphics.Shader;
import android.graphics.drawable.Drawable;
import android.os.Build;
import android.text.TextPaint;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.appcompat.content.res.AppCompatResources;
import com.bumptech.glide.Glide;
import com.bumptech.glide.request.target.CustomTarget;
import com.bumptech.glide.request.transition.Transition;
import app.cinema.player.R;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Objects;

/** Side navigation rail matching .tv-rail (148px wide, start side, icons + bottom avatar). */
public final class RailView extends FrameLayout {

    public interface Listener {
        void onRailFocusChanged(@Nullable View focusedItem, @Nullable String label);
        void onRailItemClicked(String href);
        void onAvatarClicked();
    }

    private final Paint bgPaint = new Paint();
    private final LinearLayout column;
    private final LinearLayout navContainer;
    private final RailAvatarView avatarView;
    private final List<RailItemView> itemViews = new ArrayList<>();

    private List<HomeModel.RailItem> items = Collections.emptyList();
    private HomeModel.Avatar boundAvatar = null;
    private boolean rtl = true;
    private Listener listener;

    public RailView(Context ctx) {
        super(ctx);
        setWillNotDraw(false);
        setClipChildren(false);
        setClipToPadding(false);

        column = new LinearLayout(ctx);
        column.setOrientation(LinearLayout.VERTICAL);
        column.setGravity(Gravity.CENTER_HORIZONTAL);
        column.setClipChildren(false);
        column.setClipToPadding(false);
        int padStart = Ui.px(44);
        int padVert = Ui.px(44);
        column.setPaddingRelative(padStart, padVert, 0, padVert);
        addView(column, new LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT));

        ImageView logo = new ImageView(ctx);
        logo.setImageDrawable(AppCompatResources.getDrawable(ctx, R.drawable.ic_home_logo));
        logo.setScaleType(ImageView.ScaleType.FIT_CENTER);
        LinearLayout.LayoutParams logoLp = new LinearLayout.LayoutParams(Ui.px(40), Ui.px(40));
        logoLp.bottomMargin = Ui.px(36);
        column.addView(logo, logoLp);

        navContainer = new LinearLayout(ctx);
        navContainer.setOrientation(LinearLayout.VERTICAL);
        navContainer.setGravity(Gravity.CENTER_HORIZONTAL);
        navContainer.setClipChildren(false);
        navContainer.setClipToPadding(false);
        column.addView(navContainer, new LinearLayout.LayoutParams(
            LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT));

        View spacer = new View(ctx);
        column.addView(spacer, new LinearLayout.LayoutParams(1, 0, 1f));

        avatarView = new RailAvatarView(ctx);
        avatarView.setOnFocusChangeListener((v, hasFocus) -> {
            v.invalidate();
            if (listener != null) {
                if (hasFocus) {
                    listener.onRailFocusChanged(v, null);
                } else if (!hasFocus()) {
                    listener.onRailFocusChanged(null, null);
                }
            }
        });
        avatarView.setOnClickListener(v -> {
            if (listener != null) listener.onAvatarClicked();
        });
        int avSize = Ui.px(34);
        LinearLayout.LayoutParams avLp = new LinearLayout.LayoutParams(avSize, avSize);
        avLp.bottomMargin = Ui.px(11);
        column.addView(avatarView, avLp);
        avatarView.setVisibility(GONE);
    }

    public void setListener(Listener listener) {
        this.listener = listener;
    }

    public void setRtl(boolean rtl) {
        if (this.rtl == rtl) return;
        this.rtl = rtl;
        rebuildBgShader(getWidth());
        invalidate();
    }

    public void bind(List<HomeModel.RailItem> newItems, HomeModel.Avatar avatar, boolean rtl) {
        setRtl(rtl);
        List<HomeModel.RailItem> safeItems = newItems != null ? newItems : Collections.emptyList();

        String prevFocusedHref = getFocusedHref();
        boolean prevAvatarFocused = isAvatarFocused();

        if (!safeItems.equals(items)) {
            items = safeItems;
            int count = items.size();
            int itemSize = Ui.px(68);
            int gap = Ui.px(10);

            // Reuse existing item views in place to avoid tearing down focus.
            while (itemViews.size() < count) {
                RailItemView iv = new RailItemView(getContext());
                iv.setOnFocusChangeListener((v, hasFocus) -> {
                    v.invalidate();
                    if (listener != null) {
                        if (hasFocus) {
                            HomeModel.RailItem it = ((RailItemView) v).item;
                            listener.onRailFocusChanged(v, it != null ? it.label : null);
                        } else if (!hasFocus()) {
                            listener.onRailFocusChanged(null, null);
                        }
                    }
                });
                iv.setOnClickListener(v -> {
                    HomeModel.RailItem it = ((RailItemView) v).item;
                    if (it != null && listener != null) {
                        listener.onRailItemClicked(it.href);
                    }
                });
                LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(itemSize, itemSize);
                lp.bottomMargin = gap;
                navContainer.addView(iv, lp);
                itemViews.add(iv);
            }
            while (itemViews.size() > count) {
                int last = itemViews.size() - 1;
                navContainer.removeViewAt(last);
                itemViews.remove(last);
            }
            for (int i = 0; i < count; i++) {
                itemViews.get(i).bind(items.get(i));
            }

            if (prevFocusedHref != null) {
                for (int i = 0; i < itemViews.size(); i++) {
                    if (Objects.equals(prevFocusedHref, itemViews.get(i).item.href)) {
                        itemViews.get(i).requestFocus();
                        break;
                    }
                }
            }
        }

        if (!Objects.equals(boundAvatar, avatar)) {
            boundAvatar = avatar;
            if (avatar == null) {
                avatarView.setVisibility(GONE);
                avatarView.clear();
            } else {
                avatarView.setVisibility(VISIBLE);
                avatarView.bind(avatar);
                if (prevAvatarFocused) {
                    avatarView.requestFocus();
                }
            }
        }
    }

    public boolean focusActiveItem() {
        for (int i = 0; i < itemViews.size(); i++) {
            HomeModel.RailItem it = itemViews.get(i).item;
            if (it != null && it.active) {
                return itemViews.get(i).requestFocus();
            }
        }
        if (!itemViews.isEmpty()) {
            return itemViews.get(0).requestFocus();
        }
        if (avatarView.getVisibility() == VISIBLE) {
            return avatarView.requestFocus();
        }
        return false;
    }

    /** Move up (-1) or down (+1) inside the rail without wrap-around. */
    public boolean moveVertical(int delta) {
        int count = itemViews.size();
        boolean hasAv = avatarView.getVisibility() == VISIBLE;
        int total = count + (hasAv ? 1 : 0);
        if (total == 0) return false;

        int cur = -1;
        for (int i = 0; i < count; i++) {
            if (itemViews.get(i).isFocused()) {
                cur = i;
                break;
            }
        }
        if (cur < 0 && hasAv && avatarView.isFocused()) {
            cur = count;
        }
        if (cur < 0) {
            return focusActiveItem();
        }
        int next = cur + delta;
        if (next < 0 || next >= total) {
            return true; // consume at edge, no wrap
        }
        if (next == count) {
            avatarView.requestFocus();
        } else {
            itemViews.get(next).requestFocus();
        }
        return true;
    }

    @Nullable
    public String getFocusedHref() {
        for (int i = 0; i < itemViews.size(); i++) {
            if (itemViews.get(i).isFocused() && itemViews.get(i).item != null) {
                return itemViews.get(i).item.href;
            }
        }
        return null;
    }

    public boolean isAvatarFocused() {
        return avatarView.getVisibility() == VISIBLE && avatarView.isFocused();
    }

    @Override
    protected void onSizeChanged(int w, int h, int oldw, int oldh) {
        super.onSizeChanged(w, h, oldw, oldh);
        rebuildBgShader(w);
    }

    private void rebuildBgShader(int w) {
        if (w <= 0) return;
        int[] colors = new int[]{Ui.COLOR_BG, Ui.COLOR_BG, 0x0007070B};
        float[] stops = new float[]{0f, 0.70f, 1f};
        if (rtl) {
            bgPaint.setShader(new LinearGradient(w, 0, 0, 0, colors, stops, Shader.TileMode.CLAMP));
        } else {
            bgPaint.setShader(new LinearGradient(0, 0, w, 0, colors, stops, Shader.TileMode.CLAMP));
        }
    }

    @Override
    protected void onDraw(Canvas canvas) {
        canvas.drawRect(0, 0, getWidth(), getHeight(), bgPaint);
    }

    private static final class RailItemView extends View {
        private final Paint bgPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint dotPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final RectF rect = new RectF();
        private final float radius;
        private final int iconSize;
        private final float dotRadius;
        private final float dotOffsetY;

        HomeModel.RailItem item;
        private Drawable iconDrawable;
        private String loadedIconKey;

        RailItemView(Context ctx) {
            super(ctx);
            setFocusable(true);
            setFocusableInTouchMode(false);
            setClickable(true);
            if (Build.VERSION.SDK_INT >= 26) setDefaultFocusHighlightEnabled(false);

            bgPaint.setColor(Color.WHITE);
            radius = Ui.pxf(20);
            iconSize = Ui.px(34);
            dotRadius = Ui.pxf(2.5f);
            dotOffsetY = Ui.pxf(26);
        }

        void bind(HomeModel.RailItem newItem) {
            this.item = newItem;
            if (!Objects.equals(loadedIconKey, newItem.icon)) {
                loadedIconKey = newItem.icon;
                Drawable d = AppCompatResources.getDrawable(getContext(), Ui.railIconRes(newItem.icon));
                iconDrawable = d != null ? d.mutate() : null;
            }
            invalidate();
        }

        @Override
        protected void onSizeChanged(int w, int h, int oldw, int oldh) {
            rect.set(0, 0, w, h);
        }

        @Override
        protected void onDraw(Canvas canvas) {
            int w = getWidth();
            int h = getHeight();
            boolean focused = isFocused();
            boolean active = item != null && item.active;

            if (focused) {
                canvas.drawRoundRect(rect, radius, radius, bgPaint);
            }

            if (iconDrawable != null) {
                int tint = focused ? Color.BLACK : (active ? Color.WHITE : 0x80FFFFFF);
                iconDrawable.setTint(tint);
                int left = (w - iconSize) / 2;
                int top = (h - iconSize) / 2;
                iconDrawable.setBounds(left, top, left + iconSize, top + iconSize);
                iconDrawable.draw(canvas);
            }

            if (active) {
                dotPaint.setColor(focused ? Color.BLACK : Color.WHITE);
                canvas.drawCircle(w * 0.5f, h * 0.5f + dotOffsetY, dotRadius, dotPaint);
            }
        }
    }

    private static final class RailAvatarView extends View {
        private final Paint bgPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint ringPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final TextPaint textPaint = new TextPaint(Paint.ANTI_ALIAS_FLAG);
        private final RectF boxRect = new RectF();
        private final RectF ringRect = new RectF();
        private final float radius;
        private final float ringRadius;
        private final float ringOffset;

        private String text = "";
        private String loadedImg = null;
        private Drawable imgDrawable = null;

        private final CustomTarget<Drawable> target = new CustomTarget<Drawable>() {
            @Override
            public void onResourceReady(@NonNull Drawable resource, @Nullable Transition<? super Drawable> transition) {
                imgDrawable = resource;
                if (getWidth() > 0 && getHeight() > 0) {
                    imgDrawable.setBounds(0, 0, getWidth(), getHeight());
                }
                invalidate();
            }

            @Override
            public void onLoadCleared(@Nullable Drawable placeholder) {
                imgDrawable = null;
                invalidate();
            }

            @Override
            public void onLoadFailed(@Nullable Drawable errorDrawable) {
                imgDrawable = null;
                invalidate();
            }
        };

        RailAvatarView(Context ctx) {
            super(ctx);
            setFocusable(true);
            setFocusableInTouchMode(false);
            setClickable(true);
            if (Build.VERSION.SDK_INT >= 26) setDefaultFocusHighlightEnabled(false);

            radius = Ui.pxf(10);
            float stroke = Ui.pxf(3);
            ringOffset = Ui.pxf(4) + stroke * 0.5f;
            ringRadius = radius + Ui.pxf(4);

            ringPaint.setStyle(Paint.Style.STROKE);
            ringPaint.setColor(Color.WHITE);
            ringPaint.setStrokeWidth(stroke);

            textPaint.setColor(Color.WHITE);
            textPaint.setTypeface(Ui.font(ctx, 800));
            textPaint.setTextSize(Ui.pxf(14));
            textPaint.setTextAlign(Paint.Align.CENTER);
        }

        void bind(HomeModel.Avatar avatar) {
            bgPaint.setColor(avatar.color);
            text = avatar.text != null ? avatar.text : "";
            if (!Objects.equals(loadedImg, avatar.img)) {
                loadedImg = avatar.img;
                clearImage();
                if (avatar.img != null && !avatar.img.isEmpty()) {
                    int sz = Ui.px(56);
                    Glide.with(getContext())
                        .asDrawable()
                        .load(HomeImages.model(avatar.img))
                        .apply(HomeImages.avatarOptions(sz, Ui.px(16)))
                        .into(target);
                }
            }
            invalidate();
        }

        void clear() {
            loadedImg = null;
            clearImage();
        }

        private void clearImage() {
            try {
                Glide.with(getContext()).clear(target);
            } catch (Throwable ignored) {}
            imgDrawable = null;
        }

        @Override
        protected void onSizeChanged(int w, int h, int oldw, int oldh) {
            boxRect.set(0, 0, w, h);
            ringRect.set(-ringOffset, -ringOffset, w + ringOffset, h + ringOffset);
            if (imgDrawable != null) {
                imgDrawable.setBounds(0, 0, w, h);
            }
        }

        @Override
        protected void onDraw(Canvas canvas) {
            if (imgDrawable != null) {
                imgDrawable.draw(canvas);
            } else {
                canvas.drawRoundRect(boxRect, radius, radius, bgPaint);
                if (!text.isEmpty()) {
                    Paint.FontMetrics fm = textPaint.getFontMetrics();
                    float cy = getHeight() * 0.5f - (fm.ascent + fm.descent) * 0.5f;
                    canvas.drawText(text, getWidth() * 0.5f, cy, textPaint);
                }
            }
            if (isFocused()) {
                canvas.drawRoundRect(ringRect, ringRadius, ringRadius, ringPaint);
            }
        }
    }
}
