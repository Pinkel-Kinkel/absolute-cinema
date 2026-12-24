package app.cinema.player.home;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.LinearGradient;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.RectF;
import android.graphics.Shader;
import android.graphics.drawable.Drawable;
import android.os.Build;
import android.text.Layout;
import android.text.StaticLayout;
import android.text.TextPaint;
import android.text.TextUtils;
import android.view.View;
import android.view.animation.DecelerateInterpolator;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import com.bumptech.glide.Glide;
import com.bumptech.glide.request.target.CustomTarget;
import com.bumptech.glide.request.transition.Transition;

/**
 * Single custom View card (poster / wide / list) drawn directly in onDraw with zero allocations.
 * All text ellipsizing, badge geometry, and StaticLayouts are prepared in bind().
 */
public final class HomeCardView extends View {

    private static final DecelerateInterpolator DECEL = new DecelerateInterpolator();

    private final int kind;
    private final int imgW;
    private final int imgH;
    private final int viewW;
    private final int viewH;
    private final float cornerRadius;

    // Preallocated paints (zero allocation in onDraw).
    private final Paint bgPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint borderPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint focusPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint shadePaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint noteShadePaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint badgeBgPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint goldPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint accentPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint progressBgPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint goodPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint checkMarkPaint = new Paint(Paint.ANTI_ALIAS_FLAG);

    private final TextPaint titlePaint = new TextPaint(Paint.ANTI_ALIAS_FLAG);
    private final TextPaint subPaint = new TextPaint(Paint.ANTI_ALIAS_FLAG);
    private final TextPaint badgePaint = new TextPaint(Paint.ANTI_ALIAS_FLAG);
    private final TextPaint imdbTagPaint = new TextPaint(Paint.ANTI_ALIAS_FLAG);
    private final TextPaint scorePaint = new TextPaint(Paint.ANTI_ALIAS_FLAG);
    private final TextPaint starPaint = new TextPaint(Paint.ANTI_ALIAS_FLAG);
    private final TextPaint notePaint = new TextPaint(Paint.ANTI_ALIAS_FLAG);
    private final TextPaint pillPaint = new TextPaint(Paint.ANTI_ALIAS_FLAG);
    private final TextPaint fallbackPaint = new TextPaint(Paint.ANTI_ALIAS_FLAG);

    // Preallocated geometry.
    private final RectF imgRect = new RectF();
    private final RectF focusRect = new RectF();
    private final RectF badgeRect = new RectF();
    private final RectF ratingRect = new RectF();
    private final RectF imdbBoxRect = new RectF();
    private final RectF progTrackRect = new RectF();
    private final RectF progFillRect = new RectF();
    private final RectF noteRect = new RectF();
    private final RectF pillRect = new RectF();
    private final Path checkPath = new Path();
    private final Path clipBottomPath = new Path();

    private final float focusRadius;
    private final float badgeRadius;
    private final float imdbTagRadius;
    private final float progRadius;
    private final float checkRadius;
    private final float pillRadius;

    // Bound state prepared in bind().
    private HomeModel.Card boundCard;
    private boolean rtl = true;
    private Drawable imageDrawable;
    private Drawable logoDrawable;
    private int logoLeft, logoTop, logoRight, logoBottom;

    private CharSequence titleText = "";
    private CharSequence subText = "";
    private CharSequence badgeText = "";
    private CharSequence imdbText = "";
    private CharSequence starText = "";
    private CharSequence noteText = "";
    private CharSequence pillText = "";

    private boolean showBadge;
    private boolean showImdb;
    private boolean showStar;
    private boolean showProgress;
    private boolean showCheck;
    private boolean showNote;
    private boolean showPill;

    private float titleX, titleY;
    private float subX, subY;
    private float badgeTextX, badgeTextY;
    private float imdbTagX, imdbTagY, imdbScoreX, imdbScoreY;
    private float starSymbolX, starScoreX, starTextY;
    private float checkCx, checkCy;
    private float noteTextX, noteTextY;
    private float pillTextX, pillTextY;

    private StaticLayout fallbackLayout;
    private float fallbackY;
    private StaticLayout listTitleLayout;
    private float listTitleY;

    private final CustomTarget<Drawable> imageTarget = new CustomTarget<Drawable>() {
        @Override
        public void onResourceReady(@NonNull Drawable resource, @Nullable Transition<? super Drawable> transition) {
            imageDrawable = resource;
            imageDrawable.setBounds(0, 0, imgW, imgH);
            invalidate();
        }

        @Override
        public void onLoadCleared(@Nullable Drawable placeholder) {
            imageDrawable = null;
            invalidate();
        }

        @Override
        public void onLoadFailed(@Nullable Drawable errorDrawable) {
            imageDrawable = null;
            invalidate();
        }
    };

    private final CustomTarget<Drawable> logoTarget = new CustomTarget<Drawable>() {
        @Override
        public void onResourceReady(@NonNull Drawable resource, @Nullable Transition<? super Drawable> transition) {
            logoDrawable = resource;
            int maxW = Math.round(imgW * 0.74f);
            int maxH = Math.round(imgH * 0.54f);
            int iw = resource.getIntrinsicWidth();
            int ih = resource.getIntrinsicHeight();
            int drawW = maxW;
            int drawH = maxH;
            if (iw > 0 && ih > 0) {
                float s = Math.min((float) maxW / iw, (float) maxH / ih);
                drawW = Math.max(1, Math.round(iw * s));
                drawH = Math.max(1, Math.round(ih * s));
            }
            logoLeft = (imgW - drawW) / 2;
            logoTop = (imgH - drawH) / 2;
            logoRight = logoLeft + drawW;
            logoBottom = logoTop + drawH;
            logoDrawable.setBounds(logoLeft, logoTop, logoRight, logoBottom);
            invalidate();
        }

        @Override
        public void onLoadCleared(@Nullable Drawable placeholder) {
            logoDrawable = null;
            invalidate();
        }

        @Override
        public void onLoadFailed(@Nullable Drawable errorDrawable) {
            logoDrawable = null;
            invalidate();
        }
    };

    public static int imageWidthForKind(int kind) {
        if (kind == HomeModel.KIND_WIDE) return Ui.px(330);
        if (kind == HomeModel.KIND_LIST) return Ui.px(300);
        return Ui.px(176);
    }

    public static int imageHeightForKind(int kind) {
        if (kind == HomeModel.KIND_WIDE) return Ui.px(186);
        if (kind == HomeModel.KIND_LIST) return Ui.px(169);
        return Ui.px(264);
    }

    public static int viewHeightForKind(int kind) {
        if (kind == HomeModel.KIND_POSTER) return imageHeightForKind(kind) + Ui.px(48);
        return imageHeightForKind(kind);
    }

    public HomeCardView(Context ctx, int kind) {
        super(ctx);
        this.kind = kind;
        this.imgW = imageWidthForKind(kind);
        this.imgH = imageHeightForKind(kind);
        this.viewW = imgW;
        this.viewH = viewHeightForKind(kind);
        this.cornerRadius = Ui.pxf(12);

        setFocusable(true);
        setFocusableInTouchMode(false);
        setClickable(true);
        if (Build.VERSION.SDK_INT >= 26) setDefaultFocusHighlightEnabled(false);

        setPivotX(imgW * 0.5f);
        setPivotY(imgH * 0.5f);

        imgRect.set(0, 0, imgW, imgH);
        float stroke = Ui.pxf(3);
        float focusOff = Ui.pxf(2) + stroke * 0.5f;
        focusRect.set(-focusOff, -focusOff, imgW + focusOff, imgH + focusOff);
        focusRadius = cornerRadius + Ui.pxf(3.5f);

        badgeRadius = Ui.pxf(7);
        imdbTagRadius = Ui.pxf(3);
        progRadius = Ui.pxf(2);
        checkRadius = Ui.pxf(12);
        pillRadius = Ui.pxf(14);

        bgPaint.setColor(Ui.COLOR_BG_2);

        borderPaint.setStyle(Paint.Style.STROKE);
        borderPaint.setColor(0x0FFFFFFF);
        borderPaint.setStrokeWidth(Math.max(1f, Ui.pxf(1)));

        focusPaint.setStyle(Paint.Style.STROKE);
        focusPaint.setColor(Color.WHITE);
        focusPaint.setStrokeWidth(stroke);

        badgeBgPaint.setColor(Ui.COLOR_BADGE_BG);
        goldPaint.setColor(Ui.COLOR_GOLD);
        accentPaint.setColor(Ui.COLOR_ACCENT);
        progressBgPaint.setColor(0x40FFFFFF);
        goodPaint.setColor(Ui.COLOR_GOOD);

        checkMarkPaint.setStyle(Paint.Style.STROKE);
        checkMarkPaint.setColor(Ui.COLOR_CHECK_DARK);
        checkMarkPaint.setStrokeWidth(Ui.pxf(2.4f));
        checkMarkPaint.setStrokeCap(Paint.Cap.ROUND);
        checkMarkPaint.setStrokeJoin(Paint.Join.ROUND);

        if (kind == HomeModel.KIND_WIDE) {
            shadePaint.setShader(new LinearGradient(
                0, imgH * 0.35f, 0, imgH,
                new int[]{0x00000000, 0xD9000000},
                new float[]{0f, 1f},
                Shader.TileMode.CLAMP
            ));
            titlePaint.setTypeface(Ui.font(ctx, 700));
            titlePaint.setTextSize(Ui.pxf(15));
            titlePaint.setColor(Color.WHITE);

            subPaint.setTypeface(Ui.font(ctx, 400));
            subPaint.setTextSize(Ui.pxf(12.5f));
            subPaint.setColor(Ui.COLOR_WIDE_SUB);
        } else if (kind == HomeModel.KIND_LIST) {
            shadePaint.setColor(0x66000000);
            titlePaint.setTypeface(Ui.font(ctx, 800));
            titlePaint.setTextSize(Ui.pxf(16));
            titlePaint.setColor(Color.WHITE);

            pillPaint.setTypeface(Ui.font(ctx, 700));
            pillPaint.setTextSize(Ui.pxf(11));
            pillPaint.setColor(Color.WHITE);
            pillPaint.setTextAlign(Paint.Align.CENTER);
        } else {
            // Poster
            titlePaint.setTypeface(Ui.font(ctx, 600));
            titlePaint.setTextSize(Ui.pxf(13.5f));
            titlePaint.setColor(Ui.COLOR_LABEL);

            subPaint.setTypeface(Ui.font(ctx, 400));
            subPaint.setTextSize(Ui.pxf(12));
            subPaint.setColor(Ui.COLOR_FAINT);

            badgePaint.setTypeface(Ui.font(ctx, 800));
            badgePaint.setTextSize(Ui.pxf(11));

            imdbTagPaint.setTypeface(Ui.font(ctx, 900));
            imdbTagPaint.setTextSize(Ui.pxf(9));
            imdbTagPaint.setColor(Color.BLACK);

            scorePaint.setTypeface(Ui.font(ctx, 800));
            scorePaint.setTextSize(Ui.pxf(11.5f));
            scorePaint.setColor(Color.WHITE);

            starPaint.setTypeface(Ui.font(ctx, 800));
            starPaint.setTextSize(Ui.pxf(11.5f));
            starPaint.setColor(Ui.COLOR_GOLD);

            notePaint.setTypeface(Ui.font(ctx, 600));
            notePaint.setTextSize(Ui.pxf(11.5f));
            notePaint.setColor(Color.WHITE);
            notePaint.setTextAlign(Paint.Align.CENTER);

            noteRect.set(0, imgH - Ui.pxf(40), imgW, imgH);
            noteShadePaint.setShader(new LinearGradient(
                0, noteRect.top, 0, imgH,
                new int[]{0x00000000, 0xD9000000},
                new float[]{0f, 1f},
                Shader.TileMode.CLAMP
            ));
        }

        fallbackPaint.setTypeface(Ui.font(ctx, 700));
        fallbackPaint.setTextSize(Ui.pxf(14));
        fallbackPaint.setColor(Ui.COLOR_MUTED);

        clipBottomPath.addRoundRect(imgRect, cornerRadius, cornerRadius, Path.Direction.CW);
    }

    @Override
    protected void onMeasure(int widthMeasureSpec, int heightMeasureSpec) {
        setMeasuredDimension(viewW, viewH);
    }

    public void bind(HomeModel.Card card, boolean rtl, boolean metaOnly) {
        HomeModel.Card prev = boundCard;
        boolean sameImg = metaOnly || (prev != null && card.sameImage(prev));
        this.boundCard = card;
        this.rtl = rtl;

        if (!sameImg) {
            clearGlideTargets();
            HomeImages.loadCardImage(
                getContext(),
                card.img,
                card.alt,
                HomeImages.cardOptions(kind, card.top, imgW, imgH, Math.round(cornerRadius)),
                imageTarget
            );
            if (kind == HomeModel.KIND_LIST && card.logo != null) {
                int maxW = Math.round(imgW * 0.74f);
                int maxH = Math.round(imgH * 0.54f);
                Glide.with(getContext())
                    .asDrawable()
                    .load(HomeImages.model(card.logo))
                    .apply(HomeImages.fitLogoOptions(maxW, maxH))
                    .into(logoTarget);
            }
        }

        prepareDrawData(card, rtl);
        invalidate();
    }

    public void unbind() {
        animate().cancel();
        setScaleX(1f);
        setScaleY(1f);
        clearGlideTargets();
        boundCard = null;
    }

    private void clearGlideTargets() {
        try { Glide.with(getContext()).clear(imageTarget); } catch (Throwable ignored) {}
        if (kind == HomeModel.KIND_LIST) {
            try { Glide.with(getContext()).clear(logoTarget); } catch (Throwable ignored) {}
        }
        imageDrawable = null;
        logoDrawable = null;
    }

    public void animateFocus(boolean focused) {
        float target = focused ? (kind == HomeModel.KIND_WIDE ? 1.03f : 1.05f) : 1.0f;
        animate().scaleX(target).scaleY(target).setDuration(120).setInterpolator(DECEL).start();
        invalidate();
    }

    private void prepareDrawData(HomeModel.Card c, boolean rtl) {
        // Fallback centered title inside card box when no image is shown.
        int fbPad = Ui.px(14);
        int fbW = Math.max(1, imgW - fbPad * 2);
        fallbackLayout = buildCenteredLayout(c.title != null ? c.title : "", fallbackPaint, fbW, 3);
        fallbackY = (imgH - fallbackLayout.getHeight()) * 0.5f;

        if (kind == HomeModel.KIND_POSTER) {
            preparePoster(c, rtl);
        } else if (kind == HomeModel.KIND_WIDE) {
            prepareWide(c, rtl);
        } else {
            prepareList(c);
        }
    }

    private void preparePoster(HomeModel.Card c, boolean rtl) {
        // Title & year below poster.
        titlePaint.setTextAlign(rtl ? Paint.Align.RIGHT : Paint.Align.LEFT);
        subPaint.setTextAlign(rtl ? Paint.Align.RIGHT : Paint.Align.LEFT);
        titleText = TextUtils.ellipsize(c.title != null ? c.title : "", titlePaint, imgW, TextUtils.TruncateAt.END);
        subText = c.sub != null ? TextUtils.ellipsize(c.sub, subPaint, imgW, TextUtils.TruncateAt.END) : "";
        Paint.FontMetrics tfm = titlePaint.getFontMetrics();
        Paint.FontMetrics sfm = subPaint.getFontMetrics();
        titleX = rtl ? imgW : 0f;
        titleY = imgH + Ui.pxf(13) - tfm.ascent;
        subX = titleX;
        subY = titleY + tfm.descent + Ui.pxf(2) - sfm.ascent;

        // Match badge at top-start (8, 8).
        showBadge = c.badge != null && !c.badge.isEmpty();
        if (showBadge) {
            badgeText = c.badge;
            badgePaint.setColor(c.low ? Ui.COLOR_LOW_MATCH : Ui.COLOR_GOOD);
            badgePaint.setTextAlign(Paint.Align.LEFT);
            float tw = badgePaint.measureText(badgeText, 0, badgeText.length());
            float padH = Ui.pxf(7);
            float padV = Ui.pxf(2);
            Paint.FontMetrics bfm = badgePaint.getFontMetrics();
            float bh = Math.max(Ui.pxf(22), (bfm.descent - bfm.ascent) + padV * 2);
            float bw = tw + padH * 2;
            float inset = Ui.pxf(8);
            float left = rtl ? (imgW - inset - bw) : inset;
            badgeRect.set(left, inset, left + bw, inset + bh);
            badgeTextX = left + padH;
            badgeTextY = badgeRect.centerY() - (bfm.ascent + bfm.descent) * 0.5f;
        }

        // IMDb or star chip at top-end (8, 8), height 22, always LTR inside chip.
        showImdb = c.imdb != null && !c.imdb.isEmpty();
        showStar = !showImdb && c.star != null && !c.star.isEmpty();
        if (showImdb) {
            imdbText = c.imdb;
            float chipH = Ui.pxf(22);
            float chipPadH = Ui.pxf(6);
            float tagPadH = Ui.pxf(3);
            float tagPadV = Ui.pxf(1);
            float gap = Ui.pxf(4);
            float tagTw = imdbTagPaint.measureText("IMDb");
            Paint.FontMetrics tagFm = imdbTagPaint.getFontMetrics();
            float tagH = (tagFm.descent - tagFm.ascent) + tagPadV * 2;
            float tagW = tagTw + tagPadH * 2;
            float scoreTw = scorePaint.measureText(imdbText, 0, imdbText.length());
            float chipW = chipPadH + tagW + gap + scoreTw + chipPadH;
            float inset = Ui.pxf(8);
            float left = rtl ? inset : (imgW - inset - chipW);
            ratingRect.set(left, inset, left + chipW, inset + chipH);

            float tagTop = ratingRect.centerY() - tagH * 0.5f;
            imdbBoxRect.set(left + chipPadH, tagTop, left + chipPadH + tagW, tagTop + tagH);
            imdbTagX = imdbBoxRect.left + tagPadH;
            imdbTagY = imdbBoxRect.centerY() - (tagFm.ascent + tagFm.descent) * 0.5f;

            Paint.FontMetrics scFm = scorePaint.getFontMetrics();
            imdbScoreX = imdbBoxRect.right + gap;
            imdbScoreY = ratingRect.centerY() - (scFm.ascent + scFm.descent) * 0.5f;
        } else if (showStar) {
            starText = c.star;
            float chipH = Ui.pxf(22);
            float chipPadH = Ui.pxf(6);
            float gap = Ui.pxf(3);
            float starW = starPaint.measureText("\u2605");
            float scoreTw = scorePaint.measureText(starText, 0, starText.length());
            float chipW = chipPadH + starW + gap + scoreTw + chipPadH;
            float inset = Ui.pxf(8);
            float left = rtl ? inset : (imgW - inset - chipW);
            ratingRect.set(left, inset, left + chipW, inset + chipH);
            Paint.FontMetrics scFm = scorePaint.getFontMetrics();
            starSymbolX = left + chipPadH;
            starScoreX = starSymbolX + starW + gap;
            starTextY = ratingRect.centerY() - (scFm.ascent + scFm.descent) * 0.5f;
        }

        // Progress bar bottom 8 inset height 4.
        showProgress = c.progress > 0.005f;
        if (showProgress) {
            float inset = Ui.pxf(8);
            float barH = Ui.pxf(4);
            float barW = imgW - inset * 2;
            progTrackRect.set(inset, imgH - inset - barH, imgW - inset, imgH - inset);
            float fillW = Math.max(barH, barW * c.progress);
            if (rtl) {
                progFillRect.set(progTrackRect.right - fillW, progTrackRect.top, progTrackRect.right, progTrackRect.bottom);
            } else {
                progFillRect.set(progTrackRect.left, progTrackRect.top, progTrackRect.left + fillW, progTrackRect.bottom);
            }
        }

        // Note at bottom (e.g. "In cinemas").
        showNote = c.note != null && !c.note.isEmpty();
        if (showNote) {
            noteText = TextUtils.ellipsize(c.note, notePaint, imgW - Ui.pxf(16), TextUtils.TruncateAt.END);
            Paint.FontMetrics nfm = notePaint.getFontMetrics();
            noteTextX = imgW * 0.5f;
            float bottomOffset = showProgress ? Ui.pxf(16) : Ui.pxf(7);
            noteTextY = imgH - bottomOffset - nfm.descent;
        }

        // Checkmark 24px circle --good at bottom-end.
        showCheck = c.check;
        if (showCheck) {
            float inset = Ui.pxf(8);
            float extraBottom = showProgress ? Ui.pxf(8) : 0f;
            checkCx = rtl ? (inset + checkRadius) : (imgW - inset - checkRadius);
            checkCy = imgH - inset - extraBottom - checkRadius;
            checkPath.reset();
            checkPath.moveTo(checkCx - Ui.pxf(5), checkCy + Ui.pxf(0.5f));
            checkPath.lineTo(checkCx - Ui.pxf(1.5f), checkCy + Ui.pxf(4f));
            checkPath.lineTo(checkCx + Ui.pxf(5.5f), checkCy - Ui.pxf(3.5f));
        }
    }

    private void prepareWide(HomeModel.Card c, boolean rtl) {
        float padH = Ui.pxf(12);
        float availW = imgW - padH * 2;
        titlePaint.setTextAlign(rtl ? Paint.Align.RIGHT : Paint.Align.LEFT);
        subPaint.setTextAlign(rtl ? Paint.Align.RIGHT : Paint.Align.LEFT);

        titleText = TextUtils.ellipsize(c.title != null ? c.title : "", titlePaint, availW, TextUtils.TruncateAt.END);
        subText = c.sub != null ? TextUtils.ellipsize(c.sub, subPaint, availW, TextUtils.TruncateAt.END) : "";

        Paint.FontMetrics tfm = titlePaint.getFontMetrics();
        Paint.FontMetrics sfm = subPaint.getFontMetrics();
        boolean hasSub = subText.length() > 0;

        float bottomPad = Ui.pxf(14);
        titleX = rtl ? (imgW - padH) : padH;
        subX = titleX;
        if (hasSub) {
            subY = imgH - bottomPad - sfm.descent;
            titleY = subY + sfm.ascent - Ui.pxf(2) - tfm.descent;
        } else {
            titleY = imgH - bottomPad - tfm.descent;
        }

        showProgress = c.progress > 0.005f;
        if (showProgress) {
            float barH = Ui.pxf(4);
            progTrackRect.set(0, imgH - barH, imgW, imgH);
            float fillW = Math.max(barH, imgW * c.progress);
            if (rtl) {
                progFillRect.set(imgW - fillW, progTrackRect.top, imgW, progTrackRect.bottom);
            } else {
                progFillRect.set(0, progTrackRect.top, fillW, progTrackRect.bottom);
            }
        }
    }

    private void prepareList(HomeModel.Card c) {
        int padH = Ui.px(16);
        int availW = Math.max(1, imgW - padH * 2);
        listTitleLayout = buildCenteredLayout(c.title != null ? c.title : "", titlePaint, availW, 2);
        listTitleY = (imgH - listTitleLayout.getHeight()) * 0.5f;

        showPill = c.newEp != null && !c.newEp.isEmpty();
        if (showPill) {
            pillText = TextUtils.ellipsize(c.newEp, pillPaint, imgW - Ui.pxf(32), TextUtils.TruncateAt.END);
            float tw = pillPaint.measureText(pillText, 0, pillText.length());
            Paint.FontMetrics pfm = pillPaint.getFontMetrics();
            float padX = Ui.pxf(10);
            float padY = Ui.pxf(3);
            float ph = (pfm.descent - pfm.ascent) + padY * 2;
            float pw = tw + padX * 2;
            float left = (imgW - pw) * 0.5f;
            float bottom = imgH - Ui.pxf(10);
            pillRect.set(left, bottom - ph, left + pw, bottom);
            pillTextX = imgW * 0.5f;
            pillTextY = pillRect.centerY() - (pfm.ascent + pfm.descent) * 0.5f;
        }
    }

    @SuppressWarnings("deprecation")
    private static StaticLayout buildCenteredLayout(CharSequence text, TextPaint paint, int width, int maxLines) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            return StaticLayout.Builder.obtain(text, 0, text.length(), paint, width)
                .setAlignment(Layout.Alignment.ALIGN_CENTER)
                .setMaxLines(maxLines)
                .setEllipsize(TextUtils.TruncateAt.END)
                .setIncludePad(false)
                .build();
        }
        return new StaticLayout(text, paint, width, Layout.Alignment.ALIGN_CENTER, 1.0f, 0f, false);
    }

    @Override
    protected void onDraw(Canvas canvas) {
        // 1. Card image or fallback box.
        if (imageDrawable != null) {
            imageDrawable.draw(canvas);
        } else {
            canvas.drawRoundRect(imgRect, cornerRadius, cornerRadius, bgPaint);
            if (kind != HomeModel.KIND_LIST && fallbackLayout != null) {
                canvas.save();
                canvas.translate(Ui.px(14), fallbackY);
                fallbackLayout.draw(canvas);
                canvas.restore();
            }
        }

        // 2. Kind-specific overlays.
        if (kind == HomeModel.KIND_POSTER) {
            canvas.drawRoundRect(imgRect, cornerRadius, cornerRadius, borderPaint);

            if (showNote) {
                canvas.save();
                canvas.clipPath(clipBottomPath);
                canvas.drawRect(noteRect, noteShadePaint);
                canvas.restore();
                canvas.drawText(noteText, 0, noteText.length(), noteTextX, noteTextY, notePaint);
            }
            if (showBadge) {
                canvas.drawRoundRect(badgeRect, badgeRadius, badgeRadius, badgeBgPaint);
                canvas.drawText(badgeText, 0, badgeText.length(), badgeTextX, badgeTextY, badgePaint);
            }
            if (showImdb) {
                canvas.drawRoundRect(ratingRect, badgeRadius, badgeRadius, badgeBgPaint);
                canvas.drawRoundRect(imdbBoxRect, imdbTagRadius, imdbTagRadius, goldPaint);
                canvas.drawText("IMDb", imdbTagX, imdbTagY, imdbTagPaint);
                canvas.drawText(imdbText, 0, imdbText.length(), imdbScoreX, imdbScoreY, scorePaint);
            } else if (showStar) {
                canvas.drawRoundRect(ratingRect, badgeRadius, badgeRadius, badgeBgPaint);
                canvas.drawText("\u2605", starSymbolX, starTextY, starPaint);
                canvas.drawText(starText, 0, starText.length(), starScoreX, starTextY, scorePaint);
            }
            if (showProgress) {
                canvas.drawRoundRect(progTrackRect, progRadius, progRadius, progressBgPaint);
                canvas.drawRoundRect(progFillRect, progRadius, progRadius, accentPaint);
            }
            if (showCheck) {
                canvas.drawCircle(checkCx, checkCy, checkRadius, goodPaint);
                canvas.drawPath(checkPath, checkMarkPaint);
            }
            // Title & year below poster.
            if (titleText.length() > 0) {
                canvas.drawText(titleText, 0, titleText.length(), titleX, titleY, titlePaint);
            }
            if (subText.length() > 0) {
                canvas.drawText(subText, 0, subText.length(), subX, subY, subPaint);
            }
        } else if (kind == HomeModel.KIND_WIDE) {
            canvas.drawRoundRect(imgRect, cornerRadius, cornerRadius, shadePaint);
            if (titleText.length() > 0) {
                canvas.drawText(titleText, 0, titleText.length(), titleX, titleY, titlePaint);
            }
            if (subText.length() > 0) {
                canvas.drawText(subText, 0, subText.length(), subX, subY, subPaint);
            }
            if (showProgress) {
                canvas.save();
                canvas.clipPath(clipBottomPath);
                canvas.drawRect(progTrackRect, progressBgPaint);
                canvas.drawRect(progFillRect, accentPaint);
                canvas.restore();
            }
        } else {
            // List kind
            canvas.drawRoundRect(imgRect, cornerRadius, cornerRadius, shadePaint);
            if (logoDrawable != null) {
                logoDrawable.draw(canvas);
            } else if (listTitleLayout != null) {
                canvas.save();
                canvas.translate(Ui.px(16), listTitleY);
                listTitleLayout.draw(canvas);
                canvas.restore();
            }
            if (showPill) {
                canvas.drawRoundRect(pillRect, pillRadius, pillRadius, accentPaint);
                canvas.drawText(pillText, 0, pillText.length(), pillTextX, pillTextY, pillPaint);
            }
        }

        // 3. Focus ring outside the image box.
        if (isFocused()) {
            canvas.drawRoundRect(focusRect, focusRadius, focusRadius, focusPaint);
        }
    }
}
