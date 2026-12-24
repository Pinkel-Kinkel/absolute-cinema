package app.cinema.player.home;

import android.view.ViewGroup;
import androidx.annotation.NonNull;
import androidx.recyclerview.widget.DiffUtil;
import androidx.recyclerview.widget.RecyclerView;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;

/** Per-row card adapter with stable IDs and DiffUtil payload rebinds (no image flicker on rating updates). */
public final class CardsAdapter extends RecyclerView.Adapter<CardsAdapter.CardVH> {

    private static final Object PAYLOAD_META = new Object();

    public interface Listener {
        void onCardFocused(String rowKey, int cardIndex, HomeModel.Card card);
        void onCardClicked(String rowKey, int cardIndex, HomeModel.Card card);
    }

    private final String rowKey;
    private final int kind;
    private final Listener listener;
    private final Map<String, Long> stableIds = new HashMap<>();
    private long nextStableId = 1L;

    private List<HomeModel.Card> cards = Collections.emptyList();
    private boolean rtl = true;

    public CardsAdapter(String rowKey, int kind, boolean rtl, Listener listener) {
        this.rowKey = rowKey;
        this.kind = kind;
        this.rtl = rtl;
        this.listener = listener;
        setHasStableIds(true);
    }

    public String getRowKey() {
        return rowKey;
    }

    public int getKind() {
        return kind;
    }

    public List<HomeModel.Card> getCards() {
        return cards;
    }

    public void update(List<HomeModel.Card> newCards, boolean newRtl) {
        final List<HomeModel.Card> oldList = this.cards;
        final List<HomeModel.Card> nextList = newCards != null ? newCards : Collections.emptyList();

        if (this.rtl != newRtl) {
            this.rtl = newRtl;
            this.cards = nextList;
            notifyDataSetChanged();
            return;
        }
        if (oldList == nextList) return;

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
            public boolean areItemsTheSame(int oldItemPosition, int newItemPosition) {
                return Objects.equals(oldList.get(oldItemPosition).id, nextList.get(newItemPosition).id);
            }

            @Override
            public boolean areContentsTheSame(int oldItemPosition, int newItemPosition) {
                return oldList.get(oldItemPosition).equals(nextList.get(newItemPosition));
            }

            @Override
            public Object getChangePayload(int oldItemPosition, int newItemPosition) {
                if (oldList.get(oldItemPosition).sameImage(nextList.get(newItemPosition))) {
                    return PAYLOAD_META;
                }
                return null;
            }
        }, false);

        this.cards = nextList;
        diff.dispatchUpdatesTo(this);
    }

    @Override
    public int getItemCount() {
        return cards.size();
    }

    @Override
    public long getItemId(int position) {
        String id = cards.get(position).id;
        Long existing = stableIds.get(id);
        if (existing != null) return existing;
        long created = nextStableId++;
        stableIds.put(id, created);
        return created;
    }

    @NonNull
    @Override
    public CardVH onCreateViewHolder(@NonNull ViewGroup parent, int viewType) {
        HomeCardView view = new HomeCardView(parent.getContext(), kind);
        return new CardVH(view);
    }

    @Override
    public void onBindViewHolder(@NonNull CardVH holder, int position) {
        bindInternal(holder, position, false);
    }

    @Override
    public void onBindViewHolder(@NonNull CardVH holder, int position, @NonNull List<Object> payloads) {
        boolean metaOnly = !payloads.isEmpty();
        for (int i = 0; i < payloads.size(); i++) {
            if (payloads.get(i) != PAYLOAD_META) {
                metaOnly = false;
                break;
            }
        }
        bindInternal(holder, position, metaOnly);
    }

    private void bindInternal(CardVH holder, int position, boolean metaOnly) {
        HomeModel.Card card = cards.get(position);
        holder.boundRowKey = rowKey;
        holder.boundCard = card;
        holder.cardView.bind(card, rtl, metaOnly);
        holder.cardView.setOnFocusChangeListener((v, hasFocus) -> {
            ((HomeCardView) v).animateFocus(hasFocus);
            if (hasFocus && listener != null) {
                int pos = holder.getBindingAdapterPosition();
                if (pos >= 0 && pos < cards.size()) {
                    listener.onCardFocused(rowKey, pos, cards.get(pos));
                }
            }
        });
        holder.cardView.setOnClickListener(v -> {
            if (listener != null) {
                int pos = holder.getBindingAdapterPosition();
                if (pos >= 0 && pos < cards.size()) {
                    listener.onCardClicked(rowKey, pos, cards.get(pos));
                }
            }
        });
    }

    @Override
    public void onViewRecycled(@NonNull CardVH holder) {
        holder.cardView.setOnFocusChangeListener(null);
        holder.cardView.setOnClickListener(null);
        holder.cardView.unbind();
        holder.boundCard = null;
        holder.boundRowKey = null;
    }

    public static final class CardVH extends RecyclerView.ViewHolder {
        public final HomeCardView cardView;
        public String boundRowKey;
        public HomeModel.Card boundCard;

        CardVH(@NonNull HomeCardView itemView) {
            super(itemView);
            this.cardView = itemView;
        }
    }
}
