package app.cinema.player.home;

import android.app.Activity;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.graphics.drawable.GradientDrawable;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.ViewParent;
import android.webkit.WebView;
import android.widget.FrameLayout;
import android.widget.TextView;
import android.widget.Toast;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.leanback.widget.BaseGridView;
import androidx.leanback.widget.HorizontalGridView;
import androidx.leanback.widget.OnChildViewHolderSelectedListener;
import androidx.leanback.widget.VerticalGridView;
import androidx.recyclerview.widget.RecyclerView;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicLong;
import org.json.JSONObject;

/**
 * Opaque native Android TV Home screen overlay positioned above the Capacitor WebView.
 * Parses JSON state off the UI thread, diffs in place, and owns all remote focus & back handling.
 */
public final class HomeOverlay extends FrameLayout {

    private enum Zone { RAIL, HERO, ROWS }

    private static final long LEAVE_GUARD_MS = 1500L;
    private static final long EXIT_BACK_WINDOW_MS = 2500L;

    private final Activity activity;
    private final WebView webView;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final ExecutorService parseExecutor = Executors.newSingleThreadExecutor();
    private final AtomicLong stateSeq = new AtomicLong(0L);
    private final AtomicLong heroSeq = new AtomicLong(0L);

    private final HeroView heroView;
    private final VerticalGridView rowsGrid;
    private final RowsAdapter rowsAdapter;
    private final RailView railView;
    private final TextView railBubble;

    private final Map<String, Integer> rowCardMemory = new HashMap<>();

    private HomeModel.State currentState;
    private boolean rtl = true;
    private String exitText = "Press Back again to exit";

    private boolean requestedVisible = false;
    private boolean hasRenderableState = false;
    private boolean overlayShown = false;
    private boolean hasDoneInitialFocus = false;

    private Zone lastContentZone = Zone.HERO;
    private String lastFocusedRowKey = null;
    private int lastFocusedRowIndex = 0;
    private int lastPreloadedRowIndex = -1;

    private Zone savedZoneOnHide = null;
    private String savedRowKeyOnHide = null;
    private int savedCardIdxOnHide = 0;
    private boolean savedAvatarOnHide = false;
    private String savedRailHrefOnHide = null;

    private long okBlockedUntilMs = 0L;
    private long lastBackToastMs = 0L;
    private int focusToken = 0;
    private int pendingRowIdx = -1;
    private boolean destroyed = false;
    private int downKey = 0;

    private final Runnable autoHideRunnable = () -> {
        if (overlayShown) {
            hideOverlayInternal();
        }
    };

    public HomeOverlay(Activity activity, WebView webView) {
        super(activity);
        this.activity = activity;
        this.webView = webView;

        Ui.init(activity);

        setBackgroundColor(Ui.COLOR_BG);
        // the rows' area is cut at its top edge: a row scrolling away does not run over the banner
        setClipChildren(true);
        setClipToPadding(false);
        setVisibility(GONE);
        setLayoutDirection(LAYOUT_DIRECTION_RTL);

        int heroHeight = Math.round(Ui.screenHeight() * 0.54f);

        // 1. Banner (top 54%, full width behind the rail).
        heroView = new HeroView(activity, heroHeight);
        heroView.setListener(new HeroView.Listener() {
            @Override
            public void onHeroButtonFocused(HomeModel.HeroButton button) {
                lastContentZone = Zone.HERO;
                pendingRowIdx = -1;
                hideRailBubble();
                sendFocusHero();
            }

            @Override
            public void onHeroButtonClicked(HomeModel.HeroButton button) {
                triggerHeroButton(button);
            }
        });
        addView(heroView, new LayoutParams(LayoutParams.MATCH_PARENT, heroHeight));

        // 2. Rows VerticalGridView below the banner to bottom of screen.
        rowsAdapter = new RowsAdapter(new CardsAdapter.Listener() {
            @Override
            public void onCardFocused(String rowKey, int cardIndex, HomeModel.Card card) {
                lastContentZone = Zone.ROWS;
                lastFocusedRowKey = rowKey;
                int rIdx = rowsAdapter.findRowIndex(rowKey);
                if (rIdx >= 0) {
                    lastFocusedRowIndex = rIdx;
                    if (rIdx == pendingRowIdx) {
                        pendingRowIdx = -1;
                    }
                    if (rIdx != lastPreloadedRowIndex) {
                        lastPreloadedRowIndex = rIdx;
                        HomeImages.preloadUpcomingRows(getContext(), rowsAdapter.getRows(), rIdx);
                    }
                }
                rowCardMemory.put(rowKey, cardIndex);
                hideRailBubble();
                sendFocusCard(rowKey, cardIndex);
            }

            @Override
            public void onCardClicked(String rowKey, int cardIndex, HomeModel.Card card) {
                triggerCardOpen(rowKey, cardIndex);
            }
        }, rowCardMemory);

        rowsGrid = new VerticalGridView(activity);
        rowsGrid.setAdapter(rowsAdapter);
        rowsGrid.setItemAnimator(null);
        rowsGrid.setHasFixedSize(true);
        rowsGrid.setAnimateChildLayout(false);
        rowsGrid.setClipChildren(false);
        rowsGrid.setClipToPadding(false);
        rowsGrid.setVerticalSpacing(Ui.px(26));
        int rowsTopPad = Ui.px(8);
        rowsGrid.setPadding(0, rowsTopPad, 0, Ui.px(160));
        rowsGrid.setWindowAlignment(BaseGridView.WINDOW_ALIGN_LOW_EDGE);
        rowsGrid.setWindowAlignmentOffset(rowsTopPad);
        rowsGrid.setWindowAlignmentOffsetPercent(BaseGridView.WINDOW_ALIGN_OFFSET_PERCENT_DISABLED);
        rowsGrid.setItemAlignmentOffset(0);
        rowsGrid.setItemAlignmentOffsetPercent(0f);
        rowsGrid.setOnChildViewHolderSelectedListener(new OnChildViewHolderSelectedListener() {
            @Override
            public void onChildViewHolderSelected(RecyclerView parent, RecyclerView.ViewHolder child,
                                                  int position, int subposition) {
                if (position >= 0 && position < rowsAdapter.getItemCount()) {
                    lastFocusedRowIndex = position;
                    if (position != lastPreloadedRowIndex) {
                        lastPreloadedRowIndex = position;
                        HomeImages.preloadUpcomingRows(getContext(), rowsAdapter.getRows(), position);
                    }
                    if (overlayShown && position == pendingRowIdx && child instanceof RowsAdapter.RowVH) {
                        RowsAdapter.RowVH vh = (RowsAdapter.RowVH) child;
                        HomeModel.Row row = rowsAdapter.getRows().get(position);
                        int cIdx = getRememberedCardIndex(row);
                        vh.grid.setSelectedPosition(cIdx);
                        RecyclerView.ViewHolder cvh = vh.grid.findViewHolderForAdapterPosition(cIdx);
                        if (cvh != null) {
                            pendingRowIdx = -1;
                            cvh.itemView.requestFocus();
                        }
                    }
                }
            }
        });

        LayoutParams rowsLp = new LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT);
        rowsLp.topMargin = heroHeight;
        addView(rowsGrid, rowsLp);

        // 3. Side Rail on top of banner & rows at START side.
        railView = new RailView(activity);
        railView.setListener(new RailView.Listener() {
            @Override
            public void onRailFocusChanged(@Nullable View focusedItem, @Nullable String label) {
                if (focusedItem != null) pendingRowIdx = -1;
                updateRailBubble(focusedItem, label);
            }

            @Override
            public void onRailItemClicked(String href) {
                triggerRailItem(href);
            }

            @Override
            public void onAvatarClicked() {
                triggerProfile();
            }
        });
        LayoutParams railLp = new LayoutParams(Ui.px(148), LayoutParams.MATCH_PARENT);
        railLp.gravity = Gravity.START | Gravity.TOP;
        addView(railView, railLp);

        // 4. Floating label bubble beside focused rail item (never clipped by rail width).
        railBubble = new TextView(activity);
        railBubble.setTypeface(Ui.font(activity, 700));
        railBubble.setTextSize(TypedValue.COMPLEX_UNIT_PX, Ui.pxf(15));
        railBubble.setTextColor(Color.BLACK);
        railBubble.setSingleLine(true);
        railBubble.setFocusable(false);
        railBubble.setClickable(false);
        int bPadH = Ui.px(12);
        int bPadV = Ui.px(6);
        railBubble.setPadding(bPadH, bPadV, bPadH, bPadV);
        GradientDrawable bubbleBg = new GradientDrawable();
        bubbleBg.setColor(Color.WHITE);
        bubbleBg.setCornerRadius(Ui.pxf(10));
        railBubble.setBackground(bubbleBg);
        railBubble.setVisibility(GONE);
        LayoutParams bubbleLp = new LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT);
        bubbleLp.gravity = Gravity.START | Gravity.TOP;
        bubbleLp.setMarginStart(Ui.px(146));
        addView(railBubble, bubbleLp);
    }

    public boolean isOverlayVisible() {
        return overlayShown;
    }

    /** Called from CinemaNativePlugin.homeState (parses off UI thread). */
    public void postStateJson(@Nullable String json) {
        if (destroyed || json == null) return;
        final long seq = stateSeq.incrementAndGet();
        parseExecutor.execute(() -> {
            HomeModel.State parsed = HomeModel.parseState(json);
            if (parsed == null) return;
            mainHandler.post(() -> {
                if (destroyed || seq != stateSeq.get()) return;
                applyState(parsed);
            });
        });
    }

    /** Called from CinemaNativePlugin.homeHero (parses off UI thread). */
    public void postHeroJson(@Nullable String json) {
        if (destroyed) return;
        final long seq = heroSeq.incrementAndGet();
        parseExecutor.execute(() -> {
            HomeModel.Hero parsed = HomeModel.parseHero(json);
            mainHandler.post(() -> {
                if (destroyed || seq != heroSeq.get()) return;
                applyHeroOnly(parsed);
            });
        });
    }

    /** Called from CinemaNativePlugin.homeVisible on UI thread. */
    public void setRequestedVisible(boolean visible) {
        if (destroyed) return;
        requestedVisible = visible;
        mainHandler.removeCallbacks(autoHideRunnable);
        okBlockedUntilMs = 0L;
        if (visible) {
            if (hasRenderableState && !overlayShown) {
                showOverlayInternal();
            }
        } else {
            if (overlayShown) {
                hideOverlayInternal();
            }
        }
    }

    private void applyState(HomeModel.State state) {
        // Snapshot current focus before diffing rows so we can recover if a focused card was removed.
        View focusedBefore = overlayShown ? findFocus() : null;
        Zone focusedZone = detectZone(focusedBefore);
        String focusedRowKey = null;
        int focusedRowIdx = lastFocusedRowIndex;
        int focusedCardIdx = 0;
        String focusedCardId = null;
        if (focusedZone == Zone.ROWS) {
            CardFocusInfo info = findCardFocusInfo(focusedBefore);
            if (info != null) {
                focusedRowKey = info.rowKey;
                focusedRowIdx = info.rowIndex;
                focusedCardIdx = info.cardIndex;
                focusedCardId = info.cardId;
            }
        }

        currentState = state;
        rtl = state.rtl;
        exitText = state.exitText;
        hasRenderableState = state.hasContent();

        int dir = rtl ? LAYOUT_DIRECTION_RTL : LAYOUT_DIRECTION_LTR;
        if (getLayoutDirection() != dir) {
            setLayoutDirection(dir);
            rowsGrid.setLayoutDirection(dir);
        }

        railView.bind(state.rail, state.avatar, rtl);
        heroView.setRtl(rtl);
        heroView.bind(state.hero);
        rowsAdapter.update(state.rows, rtl);

        // Preload upcoming rows on first arrival of rows.
        if (lastPreloadedRowIndex < 0 && !state.rows.isEmpty()) {
            lastPreloadedRowIndex = 0;
            HomeImages.preloadUpcomingRows(getContext(), state.rows, 0);
        }

        if (requestedVisible && hasRenderableState && !overlayShown) {
            showOverlayInternal();
            return;
        }

        if (overlayShown && focusedZone == Zone.ROWS && focusedRowKey != null) {
            ensureCardFocusSurvivesUpdate(focusedRowKey, focusedRowIdx, focusedCardIdx, focusedCardId);
        } else if (overlayShown && findFocus() == null) {
            // Defensive recovery if focus was somehow dropped during a state update.
            focusInitialOrFallback();
        }
    }

    private void applyHeroOnly(@Nullable HomeModel.Hero hero) {
        if (hero != null) {
            hasRenderableState = true;
        }
        heroView.bind(hero);
        if (requestedVisible && hasRenderableState && !overlayShown) {
            showOverlayInternal();
        }
    }

    private void ensureCardFocusSurvivesUpdate(String prevRowKey, int prevRowIdx,
                                               int prevCardIdx, @Nullable String prevCardId) {
        List<HomeModel.Row> rows = rowsAdapter.getRows();
        int newRowIdx = rowsAdapter.findRowIndex(prevRowKey);

        if (newRowIdx >= 0) {
            HomeModel.Row row = rows.get(newRowIdx);
            if (prevCardId != null) {
                for (int i = 0; i < row.cards.size(); i++) {
                    if (prevCardId.equals(row.cards.get(i).id)) {
                        rowCardMemory.put(row.key, i);
                        // Card still exists; verify focus remains on it after DiffUtil layout.
                        final int keepRow = newRowIdx;
                        final int keepCard = i;
                        final int token = ++focusToken;
                        post(() -> {
                            if (overlayShown && token == focusToken && findFocus() == null) {
                                focusCardInRow(keepRow, keepCard, false);
                            }
                        });
                        return;
                    }
                }
            }
            // Card was removed from this row -> nearest card in same row.
            if (!row.cards.isEmpty()) {
                int nearestCard = Math.max(0, Math.min(prevCardIdx, row.cards.size() - 1));
                rowCardMemory.put(row.key, nearestCard);
                final int r = newRowIdx;
                final int c = nearestCard;
                final int token = ++focusToken;
                post(() -> {
                    if (overlayShown && token == focusToken) {
                        focusCardInRow(r, c, false);
                    }
                });
                return;
            }
        }

        // Whole row removed -> nearest remaining row, or hero.
        if (!rows.isEmpty()) {
            int nearestRow = Math.max(0, Math.min(prevRowIdx, rows.size() - 1));
            HomeModel.Row targetRow = rows.get(nearestRow);
            int targetCard = getRememberedCardIndex(targetRow);
            final int token = ++focusToken;
            post(() -> {
                if (overlayShown && token == focusToken) {
                    focusCardInRow(nearestRow, targetCard, false);
                }
            });
        } else {
            heroView.focusFirstEnabledButton();
        }
    }

    private void showOverlayInternal() {
        overlayShown = true;
        downKey = 0;
        okBlockedUntilMs = 0L;
        mainHandler.removeCallbacks(autoHideRunnable);

        if (activity.getWindow() != null) {
            activity.getWindow().setBackgroundDrawable(null);
        }
        if (webView != null) {
            webView.setAlpha(0f);
            webView.setFocusable(false);
            webView.setFocusableInTouchMode(false);
            webView.setDescendantFocusability(FOCUS_BLOCK_DESCENDANTS);
        }
        setVisibility(VISIBLE);
        bringToFront();

        if (!hasDoneInitialFocus) {
            hasDoneInitialFocus = true;
            final int token = ++focusToken;
            post(() -> {
                if (overlayShown && token == focusToken) {
                    focusInitialOrFallback();
                }
            });
        } else {
            final int token = ++focusToken;
            post(() -> {
                if (overlayShown && token == focusToken) {
                    restoreFocusAfterShow();
                }
            });
        }
    }

    private void hideOverlayInternal() {
        // Snapshot exact focus so returning to Home lands right where the user left off.
        View focused = findFocus();
        savedZoneOnHide = detectZone(focused);
        if (savedZoneOnHide == Zone.ROWS) {
            CardFocusInfo info = findCardFocusInfo(focused);
            if (info != null) {
                savedRowKeyOnHide = info.rowKey;
                savedCardIdxOnHide = info.cardIndex;
            } else {
                savedRowKeyOnHide = lastFocusedRowKey;
                savedCardIdxOnHide = savedRowKeyOnHide != null
                    ? (rowCardMemory.containsKey(savedRowKeyOnHide) ? rowCardMemory.get(savedRowKeyOnHide) : 0)
                    : 0;
            }
        } else if (savedZoneOnHide == Zone.RAIL) {
            savedAvatarOnHide = railView.isAvatarFocused();
            savedRailHrefOnHide = railView.getFocusedHref();
        }

        overlayShown = false;
        hideRailBubble();
        mainHandler.removeCallbacks(autoHideRunnable);
        okBlockedUntilMs = 0L;

        if (activity.getWindow() != null) {
            activity.getWindow().setBackgroundDrawable(new ColorDrawable(Color.BLACK));
        }
        if (webView != null) {
            webView.setAlpha(1f);
            webView.setFocusable(true);
            webView.setFocusableInTouchMode(true);
            webView.setDescendantFocusability(FOCUS_AFTER_DESCENDANTS);
        }
        setVisibility(GONE);
        if (webView != null) {
            webView.requestFocus();
        }
    }

    private void focusInitialOrFallback() {
        if (heroView.focusFirstEnabledButton()) return;
        if (!rowsAdapter.getRows().isEmpty()) {
            focusCardInRow(0, 0, false);
            return;
        }
        railView.focusActiveItem();
    }

    private void restoreFocusAfterShow() {
        if (savedZoneOnHide == Zone.ROWS) {
            List<HomeModel.Row> rows = rowsAdapter.getRows();
            if (!rows.isEmpty()) {
                int rIdx = savedRowKeyOnHide != null ? rowsAdapter.findRowIndex(savedRowKeyOnHide) : -1;
                if (rIdx < 0) rIdx = Math.max(0, Math.min(lastFocusedRowIndex, rows.size() - 1));
                HomeModel.Row row = rows.get(rIdx);
                int cIdx = Math.max(0, Math.min(savedCardIdxOnHide, row.cards.size() - 1));
                focusCardInRow(rIdx, cIdx, false);
                return;
            }
        } else if (savedZoneOnHide == Zone.HERO) {
            if (heroView.focusRememberedOrFirstButton()) return;
        } else if (savedZoneOnHide == Zone.RAIL) {
            if (railView.focusActiveItem()) return;
        }
        focusInitialOrFallback();
    }

    private void focusLastContent() {
        if (lastContentZone == Zone.ROWS && !rowsAdapter.getRows().isEmpty()) {
            List<HomeModel.Row> rows = rowsAdapter.getRows();
            int rIdx = lastFocusedRowKey != null ? rowsAdapter.findRowIndex(lastFocusedRowKey) : -1;
            if (rIdx < 0) rIdx = Math.max(0, Math.min(lastFocusedRowIndex, rows.size() - 1));
            int cIdx = getRememberedCardIndex(rows.get(rIdx));
            focusCardInRow(rIdx, cIdx, false);
            return;
        }
        if (heroView.focusRememberedOrFirstButton()) return;
        if (!rowsAdapter.getRows().isEmpty()) {
            focusCardInRow(0, getRememberedCardIndex(rowsAdapter.getRows().get(0)), false);
        }
    }

    private void focusCardInRow(int rowIndex, int cardIndex, boolean smoothVertical) {
        List<HomeModel.Row> rows = rowsAdapter.getRows();
        if (rowIndex < 0 || rowIndex >= rows.size()) return;
        HomeModel.Row row = rows.get(rowIndex);
        if (row.cards.isEmpty()) return;
        int clampedCard = Math.max(0, Math.min(cardIndex, row.cards.size() - 1));
        pendingRowIdx = rowIndex;

        RowsAdapter.RowVH existingVH = (RowsAdapter.RowVH) rowsGrid.findViewHolderForAdapterPosition(rowIndex);
        if (existingVH != null) {
            existingVH.grid.setSelectedPosition(clampedCard);
        }

        if (smoothVertical) {
            rowsGrid.setSelectedPositionSmooth(rowIndex);
        } else {
            rowsGrid.setSelectedPosition(rowIndex);
        }

        if (existingVH != null) {
            RecyclerView.ViewHolder cardVH = existingVH.grid.findViewHolderForAdapterPosition(clampedCard);
            if (cardVH != null && cardVH.itemView.requestFocus()) {
                return;
            }
        }

        final int token = ++focusToken;
        rowsGrid.post(() -> {
            if (!overlayShown || token != focusToken) return;
            RowsAdapter.RowVH vh = (RowsAdapter.RowVH) rowsGrid.findViewHolderForAdapterPosition(rowIndex);
            if (vh == null) return;
            vh.grid.setSelectedPosition(clampedCard);
            RecyclerView.ViewHolder cvh = vh.grid.findViewHolderForAdapterPosition(clampedCard);
            if (cvh != null) {
                cvh.itemView.requestFocus();
            } else {
                vh.grid.post(() -> {
                    if (!overlayShown || token != focusToken) return;
                    RecyclerView.ViewHolder retry = vh.grid.findViewHolderForAdapterPosition(clampedCard);
                    if (retry != null) {
                        retry.itemView.requestFocus();
                    } else {
                        vh.grid.requestFocus();
                    }
                });
            }
        });
    }

    private int getRememberedCardIndex(HomeModel.Row row) {
        if (row.cards.isEmpty()) return 0;
        Integer idx = rowCardMemory.get(row.key);
        if (idx == null || idx < 0) return 0;
        return Math.min(idx, row.cards.size() - 1);
    }

    // ==================== Back & Key Dispatch ====================

    public boolean handleBackPressed() {
        if (!overlayShown) return false;
        Zone zone = detectZone(findFocus());
        if (zone == Zone.ROWS) {
            rowsGrid.setSelectedPosition(0);
            if (!heroView.focusFirstEnabledButton()) {
                railView.focusActiveItem();
            }
            return true;
        }
        if (zone == Zone.RAIL) {
            focusLastContent();
            return true;
        }
        // In HERO (or fallback): double-press within 2.5s to move task to back.
        long now = SystemClock.uptimeMillis();
        if (now - lastBackToastMs <= EXIT_BACK_WINDOW_MS) {
            lastBackToastMs = 0L;
            activity.moveTaskToBack(true);
        } else {
            lastBackToastMs = now;
            Toast.makeText(activity, exitText, Toast.LENGTH_SHORT).show();
        }
        return true;
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        if (!overlayShown) return false;
        int keyCode = event.getKeyCode();
        int action = event.getAction();

        // a press that began on a web screen (OK on its Home icon, Back) ends here: its release is not ours
        if (action == KeyEvent.ACTION_DOWN && event.getRepeatCount() == 0) downKey = keyCode;
        if (action == KeyEvent.ACTION_UP) {
            boolean ours = downKey == keyCode;
            downKey = 0;
            if (!ours) return true;
        }

        // BACK / ESCAPE: act on ACTION_UP, consume both.
        if (keyCode == KeyEvent.KEYCODE_BACK || keyCode == KeyEvent.KEYCODE_ESCAPE) {
            if (action == KeyEvent.ACTION_UP && !event.isCanceled()) {
                handleBackPressed();
            }
            return true;
        }

        // OK / ENTER: act on ACTION_UP (ignore repeats), consume both so View.onClick never double-fires.
        if (keyCode == KeyEvent.KEYCODE_DPAD_CENTER
                || keyCode == KeyEvent.KEYCODE_ENTER
                || keyCode == KeyEvent.KEYCODE_NUMPAD_ENTER) {
            if (action == KeyEvent.ACTION_UP && !event.isCanceled() && event.getRepeatCount() == 0) {
                handleOkPressed();
            }
            return true;
        }

        // D-pad directional navigation.
        if (keyCode == KeyEvent.KEYCODE_DPAD_LEFT
                || keyCode == KeyEvent.KEYCODE_DPAD_RIGHT
                || keyCode == KeyEvent.KEYCODE_DPAD_UP
                || keyCode == KeyEvent.KEYCODE_DPAD_DOWN) {
            if (action != KeyEvent.ACTION_DOWN) {
                return true;
            }
            return handleDirectionKey(keyCode, event);
        }

        return super.dispatchKeyEvent(event);
    }

    private void handleOkPressed() {
        long now = SystemClock.uptimeMillis();
        if (now < okBlockedUntilMs) return;

        View focused = findFocus();
        Zone zone = detectZone(focused);
        if (zone == Zone.RAIL) {
            if (railView.isAvatarFocused()) {
                triggerProfile();
            } else {
                String href = railView.getFocusedHref();
                if (href != null) triggerRailItem(href);
            }
        } else if (zone == Zone.HERO) {
            HomeModel.HeroButton btn = heroView.getFocusedButton();
            if (btn != null && !btn.disabled) {
                triggerHeroButton(btn);
            }
        } else if (zone == Zone.ROWS) {
            CardFocusInfo info = findCardFocusInfo(focused);
            if (info != null) {
                triggerCardOpen(info.rowKey, info.cardIndex);
            }
        } else {
            focusInitialOrFallback();
        }
    }

    private boolean handleDirectionKey(int keyCode, KeyEvent event) {
        View focused = findFocus();
        if (focused == null) {
            focusInitialOrFallback();
            return true;
        }

        boolean toStart = rtl ? (keyCode == KeyEvent.KEYCODE_DPAD_RIGHT) : (keyCode == KeyEvent.KEYCODE_DPAD_LEFT);
        boolean toEnd = rtl ? (keyCode == KeyEvent.KEYCODE_DPAD_LEFT) : (keyCode == KeyEvent.KEYCODE_DPAD_RIGHT);

        Zone zone = detectZone(focused);
        if (zone == Zone.RAIL) {
            if (keyCode == KeyEvent.KEYCODE_DPAD_UP) {
                railView.moveVertical(-1);
                return true;
            }
            if (keyCode == KeyEvent.KEYCODE_DPAD_DOWN) {
                railView.moveVertical(1);
                return true;
            }
            if (toEnd) {
                focusLastContent();
                return true;
            }
            return true; // clamp toStart
        }

        if (zone == Zone.HERO) {
            if (keyCode == KeyEvent.KEYCODE_DPAD_UP) {
                return true; // clamp top
            }
            if (keyCode == KeyEvent.KEYCODE_DPAD_DOWN) {
                List<HomeModel.Row> rows = rowsAdapter.getRows();
                if (!rows.isEmpty()) {
                    focusCardInRow(0, getRememberedCardIndex(rows.get(0)), false);
                }
                return true;
            }
            if (toStart) {
                int res = heroView.moveHorizontal(-1);
                if (res == HeroView.MOVE_BEFORE_FIRST) {
                    railView.focusActiveItem();
                }
                return true;
            }
            if (toEnd) {
                int res = heroView.moveHorizontal(1);
                if (res == HeroView.MOVE_PAST_LAST) {
                    sendStep(1);
                }
                return true;
            }
            return true;
        }

        if (zone == Zone.ROWS) {
            CardFocusInfo info = findCardFocusInfo(focused);
            List<HomeModel.Row> rows = rowsAdapter.getRows();
            if (info == null || info.rowIndex < 0 || info.rowIndex >= rows.size()) {
                focusInitialOrFallback();
                return true;
            }
            HomeModel.Row row = rows.get(info.rowIndex);

            if (toStart) {
                pendingRowIdx = -1;
                if (info.cardIndex <= 0) {
                    railView.focusActiveItem();
                    return true;
                }
                // Let leanback HorizontalGridView handle in-row moves for smooth fast scrolling.
                moveInRow(focused, keyCode);
                return true;
            }

            if (toEnd) {
                pendingRowIdx = -1;
                if (info.cardIndex >= row.cards.size() - 1) {
                    return true; // clamp end of row, no wrap
                }
                moveInRow(focused, keyCode);
                return true;
            }

            if (keyCode == KeyEvent.KEYCODE_DPAD_UP) {
                int baseRow = (pendingRowIdx >= 0 && pendingRowIdx < rows.size()) ? pendingRowIdx : info.rowIndex;
                if (baseRow <= 0) {
                    pendingRowIdx = -1;
                    heroView.focusFirstEnabledButton();
                    return true;
                }
                int targetRowIdx = baseRow - 1;
                int targetCardIdx = getRememberedCardIndex(rows.get(targetRowIdx));
                focusCardInRow(targetRowIdx, targetCardIdx, true);
                return true;
            }

            if (keyCode == KeyEvent.KEYCODE_DPAD_DOWN) {
                int baseRow = (pendingRowIdx >= 0 && pendingRowIdx < rows.size()) ? pendingRowIdx : info.rowIndex;
                if (baseRow >= rows.size() - 1) {
                    return true; // clamp bottom row, no wrap
                }
                int targetRowIdx = baseRow + 1;
                int targetCardIdx = getRememberedCardIndex(rows.get(targetRowIdx));
                focusCardInRow(targetRowIdx, targetCardIdx, true);
                return true;
            }
        }

        focusInitialOrFallback();
        return true;
    }

    /** What Android does with an arrow nobody handled: the row picks the neighbour (and scrolls to it). */
    private void moveInRow(View focused, int keyCode) {
        int dir = keyCode == KeyEvent.KEYCODE_DPAD_LEFT ? View.FOCUS_LEFT : View.FOCUS_RIGHT;
        View next = focused.focusSearch(dir);
        if (next != null && next != focused && detectZone(next) == Zone.ROWS) next.requestFocus(dir);
    }

    // ==================== Actions & JS Bridge ====================

    private void triggerCardOpen(String rowKey, int cardIndex) {
        if (SystemClock.uptimeMillis() < okBlockedUntilMs) return;
        sendOpen(rowKey, cardIndex);
        startLeaveHomeGuard();
    }

    private void triggerHeroButton(HomeModel.HeroButton btn) {
        if (btn == null || btn.disabled) return;
        if (SystemClock.uptimeMillis() < okBlockedUntilMs) return;
        sendHero(btn.id);
        if ("play".equals(btn.id) || "info".equals(btn.id)) {
            startLeaveHomeGuard();
        }
    }

    private void triggerRailItem(String href) {
        if (href == null) return;
        if (SystemClock.uptimeMillis() < okBlockedUntilMs) return;
        if ("/".equals(href)) {
            if (!heroView.focusFirstEnabledButton()) {
                focusLastContent();
            }
            return;
        }
        sendRail(href);
        startLeaveHomeGuard();
    }

    private void triggerProfile() {
        if (SystemClock.uptimeMillis() < okBlockedUntilMs) return;
        sendProfile();
        startLeaveHomeGuard();
    }

    private void startLeaveHomeGuard() {
        okBlockedUntilMs = SystemClock.uptimeMillis() + LEAVE_GUARD_MS;
        mainHandler.removeCallbacks(autoHideRunnable);
        mainHandler.postDelayed(autoHideRunnable, LEAVE_GUARD_MS);
    }

    private void evalJs(String js) {
        if (destroyed || webView == null) return;
        try {
            webView.evaluateJavascript(js, null);
        } catch (Throwable ignored) {}
    }

    private void sendFocusCard(String rowKey, int index) {
        evalJs("window.__nativeHome && window.__nativeHome(\"focus\"," + JSONObject.quote(rowKey) + "," + index + ")");
    }

    private void sendFocusHero() {
        evalJs("window.__nativeHome && window.__nativeHome(\"focusHero\")");
    }

    private void sendStep(int dir) {
        evalJs("window.__nativeHome && window.__nativeHome(\"step\"," + dir + ")");
    }

    private void sendOpen(String rowKey, int index) {
        evalJs("window.__nativeHome && window.__nativeHome(\"open\"," + JSONObject.quote(rowKey) + "," + index + ")");
    }

    private void sendHero(String buttonId) {
        evalJs("window.__nativeHome && window.__nativeHome(\"hero\"," + JSONObject.quote(buttonId) + ")");
    }

    private void sendRail(String href) {
        evalJs("window.__nativeHome && window.__nativeHome(\"rail\"," + JSONObject.quote(href) + ")");
    }

    private void sendProfile() {
        evalJs("window.__nativeHome && window.__nativeHome(\"profile\")");
    }

    // ==================== Rail Label Bubble ====================

    private void updateRailBubble(@Nullable View focusedItem, @Nullable String label) {
        if (focusedItem == null || label == null || label.isEmpty()) {
            hideRailBubble();
            return;
        }
        railBubble.setText(label);
        railBubble.setVisibility(VISIBLE);
        if (focusedItem.getHeight() <= 0) {
            focusedItem.post(() -> {
                if (focusedItem.isFocused()) updateRailBubble(focusedItem, label);
            });
            return;
        }
        railBubble.measure(
            MeasureSpec.makeMeasureSpec(Ui.px(400), MeasureSpec.AT_MOST),
            MeasureSpec.makeMeasureSpec(Ui.px(100), MeasureSpec.AT_MOST)
        );
        int bh = railBubble.getMeasuredHeight();
        int topInOverlay = getTopRelativeToOverlay(focusedItem) + (focusedItem.getHeight() - bh) / 2;
        LayoutParams lp = (LayoutParams) railBubble.getLayoutParams();
        lp.topMargin = Math.max(0, topInOverlay);
        railBubble.setLayoutParams(lp);
    }

    private void hideRailBubble() {
        if (railBubble.getVisibility() != GONE) {
            railBubble.setVisibility(GONE);
        }
    }

    private int getTopRelativeToOverlay(View v) {
        int y = 0;
        View cur = v;
        while (cur != null && cur != this) {
            y += cur.getTop();
            ViewParent p = cur.getParent();
            cur = p instanceof View ? (View) p : null;
        }
        return y;
    }

    // ==================== Focus Inspection Helpers ====================

    @Nullable
    private Zone detectZone(@Nullable View v) {
        if (v == null) return null;
        if (v == railView) return Zone.RAIL;
        if (v == heroView) return Zone.HERO;
        if (v == rowsGrid) return Zone.ROWS;
        ViewParent p = v.getParent();
        while (p != null && p != this) {
            if (p == railView) return Zone.RAIL;
            if (p == heroView) return Zone.HERO;
            if (p == rowsGrid) return Zone.ROWS;
            p = p.getParent();
        }
        return null;
    }

    @Nullable
    private CardFocusInfo findCardFocusInfo(@Nullable View v) {
        if (v == null) return null;
        HorizontalGridView hGrid = null;
        View cardView = null;
        View cur = v;
        while (cur != null && cur != rowsGrid) {
            ViewParent p = cur.getParent();
            if (p instanceof HorizontalGridView) {
                cardView = cur;
                hGrid = (HorizontalGridView) p;
                break;
            }
            cur = p instanceof View ? (View) p : null;
        }
        if (hGrid == null || cardView == null) return null;

        RecyclerView.ViewHolder cardVH = hGrid.getChildViewHolder(cardView);
        if (!(cardVH instanceof CardsAdapter.CardVH)) return null;
        int cardIdx = cardVH.getBindingAdapterPosition();
        CardsAdapter.CardVH cvh = (CardsAdapter.CardVH) cardVH;

        // Walk up to find the row item view inside rowsGrid.
        View rowItem = hGrid;
        while (rowItem != null && rowItem.getParent() != rowsGrid) {
            ViewParent p = rowItem.getParent();
            rowItem = p instanceof View ? (View) p : null;
        }
        if (rowItem == null) return null;
        RecyclerView.ViewHolder rowVH = rowsGrid.getChildViewHolder(rowItem);
        int rowIdx = rowVH != null ? rowVH.getBindingAdapterPosition() : -1;
        if (rowIdx < 0 || cardIdx < 0) return null;

        String rk = cvh.boundRowKey;
        if (rk == null && rowIdx < rowsAdapter.getRows().size()) {
            rk = rowsAdapter.getRows().get(rowIdx).key;
        }
        String cid = cvh.boundCard != null ? cvh.boundCard.id : null;
        return new CardFocusInfo(rk, rowIdx, cardIdx, cid);
    }

    public void destroy() {
        destroyed = true;
        mainHandler.removeCallbacksAndMessages(null);
        parseExecutor.shutdownNow();
        heroView.cleanup();
    }

    private static final class CardFocusInfo {
        final String rowKey;
        final int rowIndex;
        final int cardIndex;
        final String cardId;

        CardFocusInfo(String rowKey, int rowIndex, int cardIndex, String cardId) {
            this.rowKey = rowKey;
            this.rowIndex = rowIndex;
            this.cardIndex = cardIndex;
            this.cardId = cardId;
        }
    }
}
