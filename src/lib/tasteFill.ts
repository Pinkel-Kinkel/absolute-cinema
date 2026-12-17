// Titles you rated, watched or saved often arrive without genres or credits (imports, catalog cards),
// and the match percentage can only learn from what it knows. Fill them quietly from Cinemeta.
import type { AppState, Item, Kind } from '../types';

const DONE_KEY = 'ac-taste-fill-v1';

/** Signal titles (rated, watched, saved) that have no genres yet, by IMDb id. */
export function titlesMissingTaste(s: Pick<AppState, 'ratings' | 'items' | 'history' | 'myList'>, skip: ReadonlySet<string> = new Set()) {
  const out = new Map<string, { id: string; imdb: string; type: Kind }>();
  const add = (it: Item | undefined) => {
    if (!it || it.genres?.length) return;
    const imdb = it.imdbId || it.id;
    if (!/^tt\d+$/.test(imdb) || skip.has(imdb) || out.has(it.id)) return;
    out.set(it.id, { id: it.id, imdb, type: it.type });
  };
  for (const id of Object.keys(s.ratings)) add(s.items[id]);
  for (const h of Object.values(s.history)) add(s.items[h.item.id]?.genres?.length ? s.items[h.item.id] : h.item);
  for (const it of s.myList) add(it);
  return [...out.values()];
}

/** Only fill what is missing: never overwrite what the title already has. */
export function mergeTaste(it: Item, m: Partial<Item>): Item {
  return {
    ...it,
    genres: it.genres?.length ? it.genres : m.genres,
    director: it.director?.length ? it.director : m.director,
    cast: it.cast?.length ? it.cast : m.cast?.slice(0, 6),
    year: it.year || m.year,
    imdbRating: it.imdbRating || m.imdbRating,
    country: it.country || m.country,
    anime: it.anime ?? m.anime,
  };
}

/** A few at a time, when the app is idle; titles Cinemeta doesn't know are not asked again. */
export async function fillTaste(max = 120) {
  const [{ getState, setState }, { cinemetaMeta }] = await Promise.all([import('../store'), import('../api/cinemeta')]);
  let skip: Set<string>;
  try { skip = new Set(JSON.parse(localStorage.getItem(DONE_KEY) || '[]')); } catch { skip = new Set(); }
  const todo = titlesMissingTaste(getState(), skip).slice(0, max);
  if (!todo.length) return 0;
  const found = new Map<string, Partial<Item>>();
  for (let i = 0; i < todo.length; i += 4) {
    await Promise.all(todo.slice(i, i + 4).map(async (t) => {
      for (const type of [t.type, t.type === 'movie' ? 'series' : 'movie'] as Kind[]) {
        try {
          const m = await cinemetaMeta(type, t.imdb);
          if (m.genres?.length) { found.set(t.id, m); return; }
        } catch { /* try the other type */ }
      }
      skip.add(t.imdb);
    }));
    await new Promise((r) => setTimeout(r, 400));
  }
  try { localStorage.setItem(DONE_KEY, JSON.stringify([...skip].slice(-2000))); } catch { /* storage full */ }
  if (!found.size) return 0;
  setState((s) => {
    const items = { ...s.items };
    for (const [id, m] of found) if (items[id]) items[id] = mergeTaste(items[id], m);
    const history = { ...s.history };
    for (const [id, h] of Object.entries(history)) {
      const m = found.get(h.item.id);
      if (m) history[id] = { ...h, item: mergeTaste(h.item, m) };
    }
    const myList = s.myList.map((it) => (found.has(it.id) ? mergeTaste(it, found.get(it.id)!) : it));
    return { ...s, items, history, myList };
  });
  return found.size;
}
