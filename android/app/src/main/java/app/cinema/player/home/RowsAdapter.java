package app.cinema.player.home;

import android.content.Context;
import android.text.TextUtils;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.LinearLayout;
import android.widget.TextView;
import androidx.annotation.NonNull;
import androidx.leanback.widget.BaseGridView;
import androidx.leanback.widget.HorizontalGridView;
import androidx.recyclerview.widget.DiffUtil;
import androidx.recyclerview.widget.RecyclerView;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;

/**
 * Vertical rows adapter. Persists CardsAdapters by row key, shares a RecycledViewPool per card kind,
 * and uses DiffUtil so card updates never disturb scroll or focus.
 */
public final class RowsAdapter extends RecyclerView.Adapter<RowsAdapter.RowVH> {

    private static final Object PAYLOAD_HEADER = new Object();

    private final CardsAdapter.Listener cardListener;
    private final Map<String, Integer> rowCardMemory;

    private final RecyclerView.RecycledViewPool posterPool = new RecyclerView.RecycledViewPool();
    private final RecyclerView.RecycledViewPool widePool = new RecyclerView.RecycledViewPool();
    private final RecyclerView.RecycledViewPool listPool = new RecyclerView.RecycledViewPool();

    private final Map<String, CardsAdapter> adaptersByKey = new HashMap<>();
    private final Map<String, Long> stableIds = new HashMap<>();
    private long nextStableId = 1L;

    private List<HomeModel.Row> rows = Collections.emptyList();
    private boolean rtl = true;

    public RowsAdapter(CardsAdapter.Listener cardListener, Map<String, Integer> rowCardMemory) {
        this.cardListener = cardListener;
        this.rowCardMemory = rowCardMemory;
        setHasStableIds(true);
        posterPool.setMaxRecycledViews(0, 28);
        widePool.setMaxRecycledViews(0, 16);
        listPool.setMaxRecycledViews(0, 16);
    }

    public List<HomeModel.Row> getRows() {
        return rows;
    }

    public int findRowIndex(String rowKey) {
        if (rowKey == null) return -1;
        for (int i = 0; i < rows.size(); i++) {
            if (rowKey.equals(rows.get(i).key)) return i;
        }
        return -1;
    }

    public void update(List<HomeModel.Row> newRows, boolean newRtl) {
        final List<HomeModel.Row> oldList = this.rows;
        final List<HomeModel.Row> nextList = newRows != null ? newRows : Collections.emptyList();
        boolean rtlChanged = this.rtl != newRtl;
        this.rtl = newRtl;

        // 1. Update or create persistent per-row CardsAdapters in place.
        Set<String> liveKeys = new HashSet<>(nextList.size() * 2);
        for (int i = 0; i < nextList.size(); i++) {
            HomeModel.Row row = nextList.get(i);
            liveKeys.add(row.key);
            CardsAdapter ca = adaptersByKey.get(row.key);
            if (ca == null || ca.getKind() != row.kind) {
                ca = new CardsAdapter(row.key, row.kind, newRtl, cardListener);
                adaptersByKey.put(row.key, ca);
            }
            ca.update(row.cards, newRtl);
        }

        // 2. Diff rows by key; header-only change rebinds header without touching HorizontalGridView.
        if (rtlChanged) {
            this.rows = nextList;
            notifyDataSetChanged();
        } else {
            DiffUtil.DiffResult diff = DiffUtil.calculateDiff(new DiffUtil.Callback() {
                @Override
                public int getOldListSize() {
                    return oldList.size();
                }

                @Override
                public int getNewListSize() {
                    return nextList.size();
                }

                @Override
                public boolean areItemsTheSame(int oldPos, int newPos) {
                    HomeModel.Row o = oldList.get(oldPos);
                    HomeModel.Row n = nextList.get(newPos);
                    return o.kind == n.kind && Objects.equals(o.key, n.key);
                }

                @Override
                public boolean areContentsTheSame(int oldPos, int newPos) {
                    return oldList.get(oldPos).sameHeader(nextList.get(newPos));
                }

                @Override
                public Object getChangePayload(int oldPos, int newPos) {
                    return PAYLOAD_HEADER;
                }
            }, false);

            this.rows = nextList;
            diff.dispatchUpdatesTo(this);
        }

        // 3. Drop adapters for removed row keys.
        adaptersByKey.keySet().retainAll(liveKeys);
    }

    @Override
    public int getItemCount() {
        return rows.size();
    }

    @Override
    public int getItemViewType(int position) {
        return rows.get(position).kind;
    }

    @Override
    public long getItemId(int position) {
        String key = rows.get(position).key;
        Long id = stableIds.get(key);
        if (id != null) return id;
        long created = nextStableId++;
        stableIds.put(key, created);
        return created;
    }

    private RecyclerView.RecycledViewPool poolForKind(int kind) {
        if (kind == HomeModel.KIND_WIDE) return widePool;
        if (kind == HomeModel.KIND_LIST) return listPool;
        return posterPool;
    }

    @NonNull
    @Override
    public RowVH onCreateViewHolder(@NonNull ViewGroup parent, int viewType) {
        Context ctx = parent.getContext();
        LinearLayout container = new LinearLayout(ctx);
        container.setOrientation(LinearLayout.VERTICAL);
        container.setClipChildren(false);
        container.setClipToPadding(false);
        // plain params: the grid turns them into its own kind (RecyclerView.LayoutParams would pass its check and crash later)
        container.setLayoutParams(new ViewGroup.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ));

        LinearLayout header = new LinearLayout(ctx);
        header.setOrientation(LinearLayout.HORIZONTAL);
        header.setGravity(Gravity.BOTTOM);
        header.setPaddingRelative(Ui.px(172), 0, Ui.px(48), 0);
        LinearLayout.LayoutParams headerLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        );
        headerLp.bottomMargin = Ui.px(12);
        container.addView(header, headerLp);

        TextView titleView = new TextView(ctx);
        titleView.setTypeface(Ui.font(ctx, 700));
        titleView.setTextSize(TypedValue.COMPLEX_UNIT_PX, Ui.pxf(20));
        titleView.setTextColor(Ui.COLOR_TEXT);
        titleView.setSingleLine(true);
        titleView.setEllipsize(TextUtils.TruncateAt.END);
        header.addView(titleView, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ));

        TextView subView = new TextView(ctx);
        subView.setTypeface(Ui.font(ctx, 400));
        subView.setTextSize(TypedValue.COMPLEX_UNIT_PX, Ui.pxf(13));
        subView.setTextColor(Ui.COLOR_FAINT);
        subView.setSingleLine(true);
        subView.setEllipsize(TextUtils.TruncateAt.END);
        LinearLayout.LayoutParams subLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        );
        subLp.setMarginStart(Ui.px(10));
        header.addView(subView, subLp);

        HorizontalGridView grid = new HorizontalGridView(ctx);
        grid.setRecycledViewPool(poolForKind(viewType));
        grid.setInitialPrefetchItemCount(8);
        grid.setItemAnimator(null);
        grid.setHasFixedSize(true);
        grid.setAnimateChildLayout(false);
        grid.setClipChildren(false);
        grid.setClipToPadding(false);
        int startPad = Ui.px(172);
        int endPad = Ui.px(48);
        grid.setPaddingRelative(startPad, 0, endPad, 0);
        grid.setHorizontalSpacing(Ui.px(14));
        grid.setWindowAlignment(BaseGridView.WINDOW_ALIGN_BOTH_EDGE);
        grid.setWindowAlignmentOffset(startPad);
        grid.setWindowAlignmentOffsetPercent(BaseGridView.WINDOW_ALIGN_OFFSET_PERCENT_DISABLED);
        grid.setItemAlignmentOffset(0);
        grid.setItemAlignmentOffsetPercent(0f);

        int gridHeight = HomeCardView.viewHeightForKind(viewType);
        container.addView(grid, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            gridHeight
        ));

        return new RowVH(container, titleView, subView, grid);
    }

    @Override
    public void onBindViewHolder(@NonNull RowVH holder, int position) {
        HomeModel.Row row = rows.get(position);
        bindHeader(holder, row);

        int dir = rtl ? View.LAYOUT_DIRECTION_RTL : View.LAYOUT_DIRECTION_LTR;
        if (holder.itemView.getLayoutDirection() != dir) {
            holder.itemView.setLayoutDirection(dir);
            holder.grid.setLayoutDirection(dir);
        }

        CardsAdapter adapter = adaptersByKey.get(row.key);
        if (adapter == null) {
            adapter = new CardsAdapter(row.key, row.kind, rtl, cardListener);
            adapter.update(row.cards, rtl);
            adaptersByKey.put(row.key, adapter);
        }

        holder.boundRowKey = row.key;
        if (holder.grid.getAdapter() != adapter) {
            holder.grid.setAdapter(adapter);
            int remembered = getRememberedIndex(row.key, row.cards.size());
            holder.grid.setSelectedPosition(remembered);
        }
    }

    @Override
    public void onBindViewHolder(@NonNull RowVH holder, int position, @NonNull List<Object> payloads) {
        if (!payloads.isEmpty() && payloads.get(0) == PAYLOAD_HEADER) {
            bindHeader(holder, rows.get(position));
            return;
        }
        onBindViewHolder(holder, position);
    }

    private void bindHeader(RowVH holder, HomeModel.Row row) {
        holder.titleView.setText(row.title);
        if (row.sub != null && !row.sub.isEmpty()) {
            holder.subView.setText(row.sub);
            holder.subView.setVisibility(View.VISIBLE);
        } else {
            holder.subView.setVisibility(View.GONE);
        }
    }

    private int getRememberedIndex(String rowKey, int count) {
        if (count <= 0) return 0;
        Integer idx = rowCardMemory.get(rowKey);
        if (idx == null || idx < 0) return 0;
        return Math.min(idx, count - 1);
    }

    public static final class RowVH extends RecyclerView.ViewHolder {
        public final TextView titleView;
        public final TextView subView;
        public final HorizontalGridView grid;
        public String boundRowKey;

        RowVH(@NonNull View itemView, TextView titleView, TextView subView, HorizontalGridView grid) {
            super(itemView);
            this.titleView = titleView;
            this.subView = subView;
            this.grid = grid;
        }
    }
}
