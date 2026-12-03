// Turns imported rows into titles from the catalog and writes them into history, the diary and likes.
import { getMeta, searchTitles } from './meta';
import { applyImport, setState, type ImportedWatch } from '../store';
import { similarity } from '../lib/fuzzy';
import type { ParsedImport, RawWatch } from '../lib/importers';
import type { Item, Kind } from '../types';

export interface ImportSummary { watches: number; titles: number; ratings: number; saved: number; unmatched: string[] }

function itemSnapshot(item: Item): Item {
  const { id, type, name, poster, background, year, genres, imdbRating, imdbId, tmdbId, cast, director, country, anime, logo, heArticle } = item;
  return { id, type, name, poster, background, year, genres, imdbRating, imdbId, tmdbId, cast: cast?.slice(0, 6), director, country, anime, logo, heArticle };
}

/** Adds items to My List without toggling off or duplicating items already in the list. */
export function addToMyList(itemsToAdd: Item[]): number {
  if (!itemsToAdd.length) return 0;
  let added = 0;
  setState((s) => {
    const existingIds = new Set(s.myList.map((x) => x.id));
    const existingImdb = new Set(s.myList.map((x) => x.imdbId).filter(Boolean));
    const fresh: Item[] = [];
    const items = { ...s.items };
    for (const raw of itemsToAdd) {
      const snap = itemSnapshot(raw);
      items[raw.id] = items[raw.id] || snap;
      if (existingIds.has(raw.id) || (raw.imdbId && existingImdb.has(raw.imdbId))) continue;
      existingIds.add(raw.id);
      if (raw.imdbId) existingImdb.add(raw.imdbId);
      fresh.push(snap);
    }
    added = fresh.length;
    if (!fresh.length) return s;
    return { ...s, myList: [...fresh, ...s.myList], items };
  });
  return added;
}

async function pool<T>(items: T[], n: number, fn: (x: T) => Promise<void>) {
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) await fn(items[i++]); }));
}

/** The catalog title an imported name stands for, or null when nothing is close enough. */
async function findTitle(name: string, kind: RawWatch['kind']): Promise<Item | null> {
  const results = await searchTitles(name).catch(() => [] as Item[]);
  let best: Item | null = null;
  let bestScore = 0;
  for (const it of results) {
    let s = Math.max(similarity(name, it.name), it.originalName ? similarity(name, it.originalName) : 0);
    if (kind === 'series' && it.type === 'series') s += 0.08;
    if (kind === 'series' && it.type === 'movie') s -= 0.3;
    if (s > bestScore) { bestScore = s; best = it; }
  }
  return bestScore >= 0.82 ? best : null;
}

export async function runImport(parsed: ParsedImport[], onProgress: (pct: number) => void): Promise<ImportSummary> {
  const watches = parsed.flatMap((p) => p.watches);
  const ratings = parsed.flatMap((p) => p.ratings);
  const saved = parsed.flatMap((p) => p.saved || []);

  // 1. which titles: Stremio already knows the IMDb id, Netflix only the name
  const byName = new Map<string, { name: string; kind: RawWatch['kind'] }>();
  for (const w of watches) if (!w.imdbId) byName.set(w.title.toLowerCase(), { name: w.title, kind: w.kind === 'series' ? 'series' : byName.get(w.title.toLowerCase())?.kind || w.kind });
  for (const r of ratings) if (!r.imdbId && !byName.has(r.title.toLowerCase())) byName.set(r.title.toLowerCase(), { name: r.title, kind: r.kind || 'unknown' });
  const names = [...byName.values()];
  const found = new Map<string, Item | null>();
  let done = 0;
  const total = names.length + 1;
  await pool(names, 4, async (n) => {
    found.set(n.name.toLowerCase(), await findTitle(n.name, n.kind));
    onProgress(Math.round((++done / total) * 80));
  });

  // 2. episodes: match the episode name (or number) inside the season
  const metaCache = new Map<string, Promise<any>>();
  const meta = (it: Item) => {
    const k = it.type + it.id;
    if (!metaCache.has(k)) metaCache.set(k, getMeta(it.type, it.id).catch(() => null));
    return metaCache.get(k)!;
  };
  const out: ImportedWatch[] = [];
  const unmatched = new Set<string>();
  const titles = new Set<string>();
  let k = 0;
  await pool(watches, 4, async (w) => {
    k++;
    if (k % 20 === 0) onProgress(80 + Math.round((k / watches.length) * 19));
    let item: Item | null;
    if (w.imdbId) {
      item = { id: w.imdbId, imdbId: w.imdbId, type: w.kind as Kind, name: w.title, poster: `https://images.metahub.space/poster/medium/${w.imdbId}/img` };
    } else {
      item = found.get(w.title.toLowerCase()) || null;
    }
    if (!item) { unmatched.add(w.title); return; }
    titles.add(item.id);
    if (item.type === 'movie') {
      out.push({ item, videoId: item.imdbId || item.id, at: w.at, finished: w.finished, playable: true });
      return;
    }
    if (w.videoId) {
      out.push({ item, videoId: w.videoId, season: w.season, episode: w.episode, at: w.at, finished: w.finished, playable: true });
      return;
    }
    const m = await meta(item);
    const eps: any[] = (m?.episodes || []).filter((e: any) => w.season === undefined || e.season === w.season);
    let ep = w.episode ? eps.find((e) => e.episode === w.episode) : undefined;
    if (!ep && w.episodeTitle) {
      let best = 0;
      for (const e of eps) {
        const s = similarity(w.episodeTitle, e.title || '');
        if (s > best) { best = s; ep = s >= 0.7 ? e : ep; }
      }
    }
    const base = m?.imdbId || item.imdbId || item.id;
    if (ep) out.push({ item: m ? { ...item, imdbId: m.imdbId } : item, videoId: ep.id, season: ep.season, episode: ep.episode, at: w.at, finished: w.finished, playable: true });
    else out.push({ item, videoId: `${base}:${w.season ?? 0}:?${(w.episodeTitle || '').slice(0, 40)}`, season: w.season, at: w.at, finished: w.finished, playable: false });
  });

  const savedItems: Item[] = [];
  const seenSaved = new Set<string>();
  for (const s of saved) {
    if (seenSaved.has(s.imdbId)) continue;
    seenSaved.add(s.imdbId);
    const item: Item = {
      id: s.imdbId,
      imdbId: s.imdbId,
      type: s.kind,
      name: s.title,
      poster: s.poster || `https://images.metahub.space/poster/medium/${s.imdbId}/img`,
      background: s.background,
      logo: s.logo,
      year: s.year,
    };
    savedItems.push(item);
    titles.add(item.id);
  }

  const rated: { item: Item; value: 1 | -1 | 2 }[] = [];
  for (const r of ratings) {
    const it: Item | null = r.imdbId && r.kind
      ? { id: r.imdbId, imdbId: r.imdbId, type: r.kind, name: r.title, poster: `https://images.metahub.space/poster/medium/${r.imdbId}/img` }
      : found.get(r.title.toLowerCase()) || null;
    if (it) rated.push({ item: it, value: r.value }); else unmatched.add(r.title);
  }
  applyImport(out, rated);
  addToMyList(savedItems);
  onProgress(100);
  return { watches: out.length, titles: titles.size, ratings: rated.length, saved: savedItems.length, unmatched: [...unmatched].sort() };
}
