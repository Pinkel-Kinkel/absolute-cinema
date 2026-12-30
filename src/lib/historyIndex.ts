// One title can be saved under two ids (IMDb and TMDB): its history is one history.
import type { HistoryEntry, Item } from '../types';
import { savedKeys } from './savedDedupe.ts';

type Named = Pick<Item, 'id' | 'type'> & Partial<Pick<Item, 'imdbId' | 'tmdbId' | 'name' | 'originalName' | 'year'>>;
/** The app's IMDb -> "tmdb:type:id" table, handed in at start-up (this file stays free of the network code). */
let tmdbOf: (imdb: string) => string | undefined = () => undefined;
export function setTmdbLookup(fn: (imdb: string) => string | undefined) { tmdbOf = fn; }

const norm = (s?: string) => (s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
// a screen full of posters asks this on every change of the store: the names are cleaned once per title
const ownKeys = new WeakMap<object, string[]>();
export function historyKeys(it: Named): string[] {
  let own = ownKeys.get(it);
  if (!own) { own = staticKeys(it); ownKeys.set(it, own); }
  const imdb = it.imdbId || (/^tt\d+$/.test(it.id) ? it.id : undefined);
  const mapped = imdb ? tmdbOf(imdb) : undefined;
  return mapped ? [...own, mapped] : own;
}
function staticKeys(it: Named): string[] {
  const keys = savedKeys(it as Item);
  // the same name, kind and year: the ids were simply never connected
  const year = /\d{4}/.exec(String(it.year || ''))?.[0];
  const name = norm(it.originalName || it.name);
  if (year && name.length > 1) keys.push(`name:${it.type}:${name}:${year}`);
  return keys;
}

/** The same title, whichever of its ids each copy was saved under. */
export function sameTitle(a: Named, b: Named): boolean {
  if (a.id === b.id) return true;
  if (a.type !== b.type) return false;
  const keys = historyKeys(b);
  return historyKeys(a).some((k) => keys.includes(k));
}

function merge(a: HistoryEntry, b: HistoryEntry): HistoryEntry {
  const [neu, old] = a.updatedAt >= b.updatedAt ? [a, b] : [b, a];
  const videos = { ...old.videos };
  for (const [k, v] of Object.entries(neu.videos || {})) videos[k] = videos[k]?.finished && !v.finished ? { ...v, finished: true } : v;
  return { ...neu, videos, finished: neu.finished || (neu.item.type === 'movie' && old.finished) };
}

interface Index { groups: { ids: string[]; entry: HistoryEntry }[]; byKey: Map<string, number> }
const cache = new WeakMap<object, Index>();
function indexOf(history: Record<string, HistoryEntry>): Index {
  const hit = cache.get(history);
  if (hit) return hit;
  const groups: Index['groups'] = [];
  const byKey = new Map<string, number>();
  for (const [id, h] of Object.entries(history)) {
    if (!h?.item) continue;
    const keys = [id, ...historyKeys(h.item)];
    const at = keys.map((k) => byKey.get(k)).find((x) => x !== undefined);
    const i = at ?? groups.length;
    if (at === undefined) groups.push({ ids: [id], entry: h });
    else { groups[i].ids.push(id); groups[i].entry = merge(groups[i].entry, h); }
    for (const k of keys) if (!byKey.has(k)) byKey.set(k, i);
  }
  const idx = { groups, byKey };
  cache.set(history, idx);
  return idx;
}

function groupOf(history: Record<string, HistoryEntry>, it: Named) {
  const { groups, byKey } = indexOf(history);
  for (const k of historyKeys(it)) {
    const i = byKey.get(k);
    if (i !== undefined && groups[i].entry.item.type === it.type) return groups[i];
  }
  return undefined;
}
/** The title's history under any of its ids (the same object until the history changes). */
export function historyFor(history: Record<string, HistoryEntry>, it: Named): HistoryEntry | undefined {
  return groupOf(history, it)?.entry;
}
/** Every id the title's history is kept under. */
export function historyIds(history: Record<string, HistoryEntry>, it: Named): string[] {
  return groupOf(history, it)?.ids || [];
}
/** Each title once. */
export function historyEntries(history: Record<string, HistoryEntry>): HistoryEntry[] {
  return indexOf(history).groups.map((g) => g.entry);
}

/** Marked as watched by hand (seen in a cinema, on TV...), not played here. */
export function markedByHand(h: HistoryEntry | undefined): boolean {
  if (!h?.finished) return false;
  return Object.values(h.videos || {}).some((v) => v.finished && !v.duration && !v.position);
}
