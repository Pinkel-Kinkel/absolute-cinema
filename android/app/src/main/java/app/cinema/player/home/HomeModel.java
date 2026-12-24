package app.cinema.player.home;

import android.graphics.Color;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Objects;
import org.json.JSONArray;
import org.json.JSONObject;

/** Immutable parsed model for the native Android TV Home screen. */
public final class HomeModel {

    public static final int KIND_POSTER = 0;
    public static final int KIND_WIDE = 1;
    public static final int KIND_LIST = 2;

    private HomeModel() {}

    public static final class State {
        public final int version;
        public final boolean rtl;
        public final String exitText;
        public final List<RailItem> rail;
        public final Avatar avatar;
        public final Hero hero;
        public final List<Row> rows;

        public State(int version, boolean rtl, String exitText, List<RailItem> rail,
                     Avatar avatar, Hero hero, List<Row> rows) {
            this.version = version;
            this.rtl = rtl;
            this.exitText = exitText;
            this.rail = rail;
            this.avatar = avatar;
            this.hero = hero;
            this.rows = rows;
        }

        public boolean hasContent() {
            return hero != null || !rows.isEmpty();
        }
    }

    public static final class RailItem {
        public final String href;
        public final String icon;
        public final String label;
        public final boolean active;

        public RailItem(String href, String icon, String label, boolean active) {
            this.href = href;
            this.icon = icon;
            this.label = label;
            this.active = active;
        }

        @Override
        public boolean equals(Object o) {
            if (this == o) return true;
            if (!(o instanceof RailItem)) return false;
            RailItem that = (RailItem) o;
            return active == that.active
                && Objects.equals(href, that.href)
                && Objects.equals(icon, that.icon)
                && Objects.equals(label, that.label);
        }

        @Override
        public int hashCode() {
            return Objects.hash(href, icon, label, active);
        }
    }

    public static final class Avatar {
        public final String text;
        public final int color;
        public final String img;

        public Avatar(String text, int color, String img) {
            this.text = text;
            this.color = color;
            this.img = img;
        }

        @Override
        public boolean equals(Object o) {
            if (this == o) return true;
            if (!(o instanceof Avatar)) return false;
            Avatar that = (Avatar) o;
            return color == that.color
                && Objects.equals(text, that.text)
                && Objects.equals(img, that.img);
        }

        @Override
        public int hashCode() {
            return Objects.hash(text, color, img);
        }
    }

    public static final class HeroButton {
        public final String id;
        public final String label;
        public final boolean disabled;

        public HeroButton(String id, String label, boolean disabled) {
            this.id = id;
            this.label = label;
            this.disabled = disabled;
        }

        @Override
        public boolean equals(Object o) {
            if (this == o) return true;
            if (!(o instanceof HeroButton)) return false;
            HeroButton that = (HeroButton) o;
            return disabled == that.disabled
                && Objects.equals(id, that.id)
                && Objects.equals(label, that.label);
        }

        @Override
        public int hashCode() {
            return Objects.hash(id, label, disabled);
        }
    }

    public static final class Hero {
        public final String id;
        public final String title;
        public final String logo;
        public final String bg;
        public final String match;
        public final String imdb;
        public final String rt;
        public final String facts;
        public final String desc;
        public final List<HeroButton> buttons;

        public Hero(String id, String title, String logo, String bg, String match,
                    String imdb, String rt, String facts, String desc, List<HeroButton> buttons) {
            this.id = id;
            this.title = title;
            this.logo = logo;
            this.bg = bg;
            this.match = match;
            this.imdb = imdb;
            this.rt = rt;
            this.facts = facts;
            this.desc = desc;
            this.buttons = buttons;
        }

        @Override
        public boolean equals(Object o) {
            if (this == o) return true;
            if (!(o instanceof Hero)) return false;
            Hero that = (Hero) o;
            return Objects.equals(id, that.id)
                && Objects.equals(title, that.title)
                && Objects.equals(logo, that.logo)
                && Objects.equals(bg, that.bg)
                && Objects.equals(match, that.match)
                && Objects.equals(imdb, that.imdb)
                && Objects.equals(rt, that.rt)
                && Objects.equals(facts, that.facts)
                && Objects.equals(desc, that.desc)
                && Objects.equals(buttons, that.buttons);
        }

        @Override
        public int hashCode() {
            return Objects.hash(id, title, logo, bg, match, imdb, rt, facts, desc, buttons);
        }
    }

    public static final class Row {
        public final String key;
        public final String title;
        public final String sub;
        public final int kind;
        public final List<Card> cards;

        public Row(String key, String title, String sub, int kind, List<Card> cards) {
            this.key = key;
            this.title = title;
            this.sub = sub;
            this.kind = kind;
            this.cards = cards;
        }

        public boolean sameHeader(Row other) {
            return other != null
                && kind == other.kind
                && Objects.equals(title, other.title)
                && Objects.equals(sub, other.sub);
        }
    }

    public static final class Card {
        public final String id;
        public final String title;
        public final String sub;
        public final String img;
        public final List<String> alt;
        public final String badge;
        public final boolean low;
        public final String imdb;
        public final String star;
        public final float progress;
        public final boolean check;
        public final String note;
        public final String logo;
        public final String newEp;
        public final boolean top;

        public Card(String id, String title, String sub, String img, List<String> alt,
                    String badge, boolean low, String imdb, String star, float progress,
                    boolean check, String note, String logo, String newEp, boolean top) {
            this.id = id;
            this.title = title;
            this.sub = sub;
            this.img = img;
            this.alt = alt;
            this.badge = badge;
            this.low = low;
            this.imdb = imdb;
            this.star = star;
            this.progress = progress;
            this.check = check;
            this.note = note;
            this.logo = logo;
            this.newEp = newEp;
            this.top = top;
        }

        public boolean sameImage(Card other) {
            return other != null
                && top == other.top
                && Objects.equals(img, other.img)
                && Objects.equals(alt, other.alt)
                && Objects.equals(logo, other.logo);
        }

        @Override
        public boolean equals(Object o) {
            if (this == o) return true;
            if (!(o instanceof Card)) return false;
            Card that = (Card) o;
            return low == that.low
                && Float.compare(that.progress, progress) == 0
                && check == that.check
                && top == that.top
                && Objects.equals(id, that.id)
                && Objects.equals(title, that.title)
                && Objects.equals(sub, that.sub)
                && Objects.equals(img, that.img)
                && Objects.equals(alt, that.alt)
                && Objects.equals(badge, that.badge)
                && Objects.equals(imdb, that.imdb)
                && Objects.equals(star, that.star)
                && Objects.equals(note, that.note)
                && Objects.equals(logo, that.logo)
                && Objects.equals(newEp, that.newEp);
        }

        @Override
        public int hashCode() {
            return Objects.hash(id, title, sub, img, alt, badge, low, imdb, star, progress, check, note, logo, newEp, top);
        }
    }

    public static State parseState(String json) {
        if (json == null || json.isEmpty()) return null;
        try {
            JSONObject root = new JSONObject(json);
            int version = root.optInt("v", 1);
            boolean rtl = root.optBoolean("rtl", true);
            String exitText = optNonEmpty(root, "exitText");
            if (exitText == null) exitText = "Press Back again to exit";

            List<RailItem> rail = new ArrayList<>();
            JSONArray railArr = root.optJSONArray("rail");
            if (railArr != null) {
                for (int i = 0; i < railArr.length(); i++) {
                    JSONObject item = railArr.optJSONObject(i);
                    if (item == null) continue;
                    String href = optStr(item, "href", "/");
                    String icon = optStr(item, "icon", "home");
                    String label = optStr(item, "label", "");
                    boolean active = item.optBoolean("active", false);
                    rail.add(new RailItem(href, icon, label, active));
                }
            }

            Avatar avatar = null;
            JSONObject avObj = root.optJSONObject("avatar");
            if (avObj != null) {
                String text = optStr(avObj, "text", "");
                int color = parseColor(optNonEmpty(avObj, "color"), 0xFF7A5CFF);
                String img = optNonEmpty(avObj, "img");
                avatar = new Avatar(text, color, img);
            }

            Hero hero = parseHeroObject(root.optJSONObject("hero"));

            List<Row> rows = new ArrayList<>();
            JSONArray rowsArr = root.optJSONArray("rows");
            if (rowsArr != null) {
                for (int i = 0; i < rowsArr.length(); i++) {
                    JSONObject r = rowsArr.optJSONObject(i);
                    if (r == null) continue;
                    String key = optNonEmpty(r, "key");
                    if (key == null) key = "row_" + i;
                    String title = optStr(r, "title", "");
                    String sub = optNonEmpty(r, "sub");
                    int kind = parseKind(optStr(r, "kind", "poster"));
                    List<Card> cards = new ArrayList<>();
                    JSONArray cardsArr = r.optJSONArray("cards");
                    if (cardsArr != null) {
                        for (int j = 0; j < cardsArr.length(); j++) {
                            JSONObject c = cardsArr.optJSONObject(j);
                            if (c == null) continue;
                            String cid = optNonEmpty(c, "id");
                            if (cid == null) cid = key + ":" + j;
                            String ctitle = optStr(c, "title", "");
                            String csub = optNonEmpty(c, "sub");
                            String img = optNonEmpty(c, "img");
                            List<String> alt = parseStringList(c.optJSONArray("alt"));
                            String badge = optNonEmpty(c, "badge");
                            boolean low = c.optBoolean("low", false);
                            String imdb = optNonEmpty(c, "imdb");
                            String star = optNonEmpty(c, "star");
                            double progRaw = c.optDouble("progress", 0.0);
                            float progress = Double.isNaN(progRaw) ? 0f : (float) Math.max(0.0, Math.min(1.0, progRaw));
                            boolean check = c.optBoolean("check", false);
                            String note = optNonEmpty(c, "note");
                            String logo = optNonEmpty(c, "logo");
                            String newEp = optNonEmpty(c, "newEp");
                            boolean top = c.optBoolean("top", false);
                            cards.add(new Card(cid, ctitle, csub, img, alt, badge, low, imdb, star, progress, check, note, logo, newEp, top));
                        }
                    }
                    if (!cards.isEmpty()) {
                        rows.add(new Row(key, title, sub, kind, Collections.unmodifiableList(cards)));
                    }
                }
            }

            return new State(
                version,
                rtl,
                exitText,
                Collections.unmodifiableList(rail),
                avatar,
                hero,
                Collections.unmodifiableList(rows)
            );
        } catch (Throwable ignored) {
            return null;
        }
    }

    public static Hero parseHero(String json) {
        if (json == null || json.isEmpty() || "null".equals(json.trim())) return null;
        try {
            return parseHeroObject(new JSONObject(json));
        } catch (Throwable ignored) {
            return null;
        }
    }

    private static Hero parseHeroObject(JSONObject h) {
        if (h == null) return null;
        String id = optStr(h, "id", "");
        String title = optStr(h, "title", "");
        String logo = optNonEmpty(h, "logo");
        String bg = optNonEmpty(h, "bg");
        String match = optNonEmpty(h, "match");
        String imdb = optNonEmpty(h, "imdb");
        String rt = optNonEmpty(h, "rt");
        String facts = optNonEmpty(h, "facts");
        String desc = optNonEmpty(h, "desc");
        List<HeroButton> buttons = new ArrayList<>();
        JSONArray btnArr = h.optJSONArray("buttons");
        if (btnArr != null) {
            for (int i = 0; i < btnArr.length(); i++) {
                JSONObject b = btnArr.optJSONObject(i);
                if (b == null) continue;
                String bid = optStr(b, "id", "");
                String label = optStr(b, "label", "");
                boolean disabled = b.optBoolean("disabled", false);
                buttons.add(new HeroButton(bid, label, disabled));
            }
        }
        return new Hero(id, title, logo, bg, match, imdb, rt, facts, desc, Collections.unmodifiableList(buttons));
    }

    private static int parseKind(String kind) {
        if ("wide".equals(kind)) return KIND_WIDE;
        if ("list".equals(kind)) return KIND_LIST;
        return KIND_POSTER;
    }

    private static List<String> parseStringList(JSONArray arr) {
        if (arr == null || arr.length() == 0) return Collections.emptyList();
        List<String> out = new ArrayList<>(arr.length());
        for (int i = 0; i < arr.length(); i++) {
            if (arr.isNull(i)) continue;
            String s = arr.optString(i, null);
            if (s != null && !s.isEmpty()) out.add(s);
        }
        return out.isEmpty() ? Collections.emptyList() : Collections.unmodifiableList(out);
    }

    private static String optStr(JSONObject o, String key, String def) {
        if (o == null || o.isNull(key)) return def;
        String v = o.optString(key, def);
        return v == null ? def : v;
    }

    private static String optNonEmpty(JSONObject o, String key) {
        if (o == null || o.isNull(key)) return null;
        String v = o.optString(key, null);
        return (v == null || v.isEmpty()) ? null : v;
    }

    private static int parseColor(String hex, int fallback) {
        if (hex == null || hex.isEmpty()) return fallback;
        try {
            return Color.parseColor(hex);
        } catch (Throwable ignored) {
            return fallback;
        }
    }
}
