// Film series (the next film) and franchises (spin-off shows shown as extra "seasons").
import { api } from './backendClient';
import { getState } from '../store';
import { tmdbCollectionByImdb } from './tmdb';
import type { Episode, Item, Kind, Lang } from '../types';

export interface FItem { imdb: string; type: Kind; he: string | null; en: string | null; year: string | null; date?: string | null; special?: boolean }
export interface Franchise { collection: FItem[]; related: FItem[]; films?: FItem[]; next: FItem | null; prev: FItem | null }

const cache = new Map<string, Promise<Franchise>>();
export function getFranchise(imdb: string, type: Kind): Promise<Franchise> {
  const { lang, tmdbKey } = getState().settings;
  const k = `${lang}|${tmdbKey}|${type}|${imdb}`;
  if (!cache.has(k)) {
    const none: Franchise = { collection: [], related: [], next: null, prev: null };
    const wiki: Promise<Franchise> = api(`/api/franchise?imdb=${imdb}&type=${type}`).then((r) => r.json()).then((j) => ({ ...none, ...j }));
    // Wikidata can take a minute; TMDB alone already knows a film's series
    const p = type !== 'movie' || !tmdbKey ? wiki : tmdbCollectionByImdb(tmdbKey, lang, imdb).catch(() => []).then(async (parts) => {
      if (parts.length < 2) return wiki;
      const extra = await Promise.race([wiki.catch(() => none), new Promise<Franchise>((r) => setTimeout(() => r(none), 2500))]);
      return withTmdbCollection(extra, imdb, parts, lang);
    });
    cache.set(k, p);
    p.then((f: any) => { if (f.error) setTimeout(() => cache.delete(k), 60000); }, () => cache.delete(k));
  }
  return cache.get(k)!;
}

/** With a TMDB key, a movie's film series is its TMDB collection; Wikidata's answer stays only when TMDB has none. */
function withTmdbCollection(f: Franchise, imdb: string, parts: Awaited<ReturnType<typeof tmdbCollectionByImdb>>, lang: Lang): Franchise {
  const collection: FItem[] = parts.map((p) => ({
    imdb: p.imdb, type: 'movie' as Kind, date: p.date, year: p.date.slice(0, 4) || null,
    he: lang === 'he' ? p.title : null, en: lang === 'he' ? p.original : p.title,
  }));
  const i = collection.findIndex((c) => c.imdb === imdb);
  return { ...f, collection, prev: i > 0 ? collection[i - 1] : null, next: i >= 0 ? collection[i + 1] || null : f.next };
}

export function fItemName(f: FItem, lang: Lang) { return (lang === 'he' ? f.he || f.en : f.en) || f.imdb; }

export function fToItem(f: FItem, lang: Lang): Item {
  if (f.imdb.startsWith('tmdb:')) return { id: f.imdb, tmdbId: Number(f.imdb.split(':')[2]), type: f.type, name: fItemName(f, lang), year: f.year || undefined };
  return {
    id: f.imdb, imdbId: f.imdb, type: f.type, name: fItemName(f, lang), year: f.year || undefined,
    originalName: lang === 'he' && f.he && f.en && f.he !== f.en ? f.en : undefined,
    poster: `https://images.metahub.space/poster/medium/${f.imdb}/img`,
    background: `https://images.metahub.space/background/medium/${f.imdb}/img`,
  };
}

// ---------- Season-0 spin-off detection ----------

export interface DetectedSpinoff {
  key: string;
  name: string;
  episodeCount: number;
  thumbnail?: string;
  year?: string;
  related?: FItem;
}

export interface SpecialsPartition {
  realSpecials: Episode[];
  spinoffs: DetectedSpinoff[];
}

const normTitle = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

const GENERIC_EXACT = /^(?:specials?|ova|oad|recaps?|summary|digest|episodes?|ep\.?|parts?|pt\.?|behind\s+the\s+scenes?|making\s+of|inside\s+the\s+episode|inside\s+the|deleted\s+scenes?|bloopers?|gag\s+reel|previews?|trailers?|teasers?|promos?|shorts?|minisodes?|webisodes?|extras?|bonus|featurettes?|interviews?|documentary|commentary|histories?\s*(?:&|and)\s*lore|chronicles?|opening|ending|music\s+video|finale|pilot|מיוחד(?:ים)?|פרק(?:ים)?|חלק(?:ים)?|מאחורי\s+הקלעים|תקציר)$/i;
const GENERIC_TAIL = /(?:^|\s)(?:specials?|recaps?|digest|behind\s+the\s+scenes?|making\s+of|deleted\s+scenes?|bloopers?|minisodes?|webisodes?|previews?|teasers?|trailers?|featurettes?|interviews?|commentary|מיוחד(?:ים)?|תקציר)$/i;

function isParentOrGeneric(cand: string, showNorms: string[]): boolean {
  const trimmed = cand.trim();
  const n = normTitle(trimmed);
  if (n.length < 4) return true;
  if (GENERIC_EXACT.test(trimmed) || GENERIC_TAIL.test(trimmed)) return true;
  for (const s of showNorms) {
    if (s === n) return true;
    if (s.length >= 4 && s.includes(n)) return true;
    if (n.length >= 4 && n.startsWith(s) && n.length - s.length <= 4) return true;
  }
  return false;
}

function extractSpinoffPrefix(title: string): string | null {
  const orig = title.trim();
  if (!orig) return null;
  let cur = orig;
  const sep = /^(.{3,}?)\s*(?::\s+|\s+[-–—|/]\s+)/.exec(cur);
  if (sep) cur = sep[1].trim();
  for (let i = 0; i < 3; i++) {
    const next = cur
      .replace(/\s*#\s*\d+\s*$/i, '')
      .replace(/\s*\(\s*(?:ep\.?|episode|part|pt\.?|ova|oad|vol\.?|#)?\s*\d+\s*\)\s*$/i, '')
      .replace(/\s*\(\s*(?:ova|oad|special)\s*\)\s*$/i, '')
      .replace(/\s+(?:episode|ep\.?|part|pt\.?|ova|oad|special|vol\.?|chapter|ch\.?|no\.?|פרק|חלק)\s*#?\s*\d+\s*$/i, '')
      .replace(/\s+\d{1,3}\s*$/i, '')
      .replace(/[\s:;,\-–—.|/]+$/g, '')
      .trim();
    if (next === cur) break;
    cur = next;
  }
  if (!cur) return null;
  return cur;
}

function pickGroupMeta(eps: Episode[]): { thumbnail?: string; year?: string } {
  let thumbnail: string | undefined;
  let year: string | undefined;
  for (const e of eps) {
    if (!thumbnail && e.thumbnail) thumbnail = e.thumbnail;
    const y = e.released?.slice(0, 4);
    if (y && /^\d{4}$/.test(y) && (!year || y < year)) year = y;
  }
  return { thumbnail, year };
}

function mostCommonLabel(labels: string[]): string {
  const counts = new Map<string, number>();
  for (const l of labels) counts.set(l, (counts.get(l) || 0) + 1);
  let best = labels[0];
  let bestCount = 0;
  for (const [l, c] of counts) {
    if (c > bestCount) { best = l; bestCount = c; }
  }
  return best;
}

/**
 * Splits Season 0 ("Specials") into genuine specials (OVAs, recaps, standalone episodes)
 * and separate spin-off series stuffed into Season 0 (e.g. JoJo's "Thus Spoke Kishibe Rohan #N").
 */
export function partitionSpecials(
  episodes: Episode[],
  opts: { showNames: (string | undefined)[]; related?: FItem[] },
): SpecialsPartition {
  const specials = episodes.filter((e) => e.season === 0);
  if (!specials.length) return { realSpecials: [], spinoffs: [] };

  const showNorms = opts.showNames.map((x) => (x ? normTitle(x) : '')).filter((x) => x.length >= 3);
  const claimed = new Set<string>();
  const spinoffs: DetectedSpinoff[] = [];

  // Pass 1: match against known franchise spin-offs (fr.related)
  for (const f of opts.related || []) {
    const names = [f.en, f.he].filter((x): x is string => !!x && !isParentOrGeneric(x, showNorms));
    const norms = names.map(normTitle).filter((n) => n.length >= 4);
    if (!norms.length) continue;
    const matched = specials.filter((e) => {
      if (claimed.has(e.id) || !e.title) return false;
      const en = normTitle(e.title);
      return norms.some((n) => en.startsWith(n) || en.includes(n));
    });
    if (matched.length >= 1) {
      for (const e of matched) claimed.add(e.id);
      const { thumbnail, year } = pickGroupMeta(matched);
      spinoffs.push({
        key: f.imdb,
        name: f.en || f.he || f.imdb,
        episodeCount: matched.length,
        thumbnail,
        year: f.year || year,
        related: f,
      });
    }
  }

  // Pass 2: group remaining specials by shared spin-off title prefix
  const remaining = specials.filter((e) => !claimed.has(e.id));
  const groups = new Map<string, { labels: string[]; eps: Episode[] }>();
  for (const e of remaining) {
    const pref = extractSpinoffPrefix(e.title || '');
    if (!pref || isParentOrGeneric(pref, showNorms)) continue;
    const k = normTitle(pref);
    const g = groups.get(k) || { labels: [], eps: [] };
    g.labels.push(pref);
    g.eps.push(e);
    groups.set(k, g);
  }

  const totalSpecials = specials.length;
  for (const [k, g] of groups) {
    const label = mostCommonLabel(g.labels);
    const wordCount = label.split(/\s+/).filter(Boolean).length;
    const qualifies =
      g.eps.length >= 3 ||
      (g.eps.length >= 2 && g.eps.length / totalSpecials >= 0.6 && wordCount >= 2);
    if (!qualifies) continue;
    for (const e of g.eps) claimed.add(e.id);
    const { thumbnail, year } = pickGroupMeta(g.eps);
    spinoffs.push({
      key: `prefix:${k}`,
      name: label,
      episodeCount: g.eps.length,
      thumbnail,
      year,
    });
  }

  // Pass 2b: fallback longest common word prefix (2+ words, >=3 episodes) for delimiter-less titles
  const leftover = specials.filter((e) => !claimed.has(e.id) && e.title);
  if (leftover.length >= 3) {
    const wordMap = new Map<string, { label: string; eps: Episode[] }>();
    for (const e of leftover) {
      const words = e.title.trim().split(/\s+/);
      const maxLen = Math.min(words.length - 1, 6);
      for (let len = 2; len <= maxLen; len++) {
        const cand = words.slice(0, len).join(' ').replace(/[\s:;,\-–—.|/]+$/g, '').trim();
        if (!cand || isParentOrGeneric(cand, showNorms)) continue;
        const k = normTitle(cand);
        const entry = wordMap.get(k) || { label: cand, eps: [] };
        if (!entry.eps.includes(e)) entry.eps.push(e);
        wordMap.set(k, entry);
      }
    }
    const candidates = [...wordMap.entries()]
      .filter(([, v]) => v.eps.length >= 3)
      .sort((a, b) => b[1].eps.length - a[1].eps.length || b[0].length - a[0].length);
    for (const [k, v] of candidates) {
      const fresh = v.eps.filter((e) => !claimed.has(e.id));
      if (fresh.length < 3) continue;
      for (const e of fresh) claimed.add(e.id);
      const { thumbnail, year } = pickGroupMeta(fresh);
      spinoffs.push({
        key: `prefix:${k}`,
        name: v.label,
        episodeCount: fresh.length,
        thumbnail,
        year,
      });
    }
  }

  const realSpecials = specials.filter((e) => !claimed.has(e.id));
  return { realSpecials, spinoffs };
}

/** Picks the best catalog Item matching a detected spin-off title (excluding the parent show). */
export function matchSpinoffSearchResult(
  spinoffName: string,
  items: Item[],
  excludeIds: (string | undefined)[],
): Item | null {
  const want = normTitle(spinoffName);
  if (!want) return null;
  const skip = new Set(excludeIds.filter(Boolean));
  const score = (it: Item) => {
    if (skip.has(it.id) || (it.imdbId && skip.has(it.imdbId))) return -1;
    const cands = [it.name, it.originalName, it.searchName].filter((x): x is string => !!x).map(normTitle);
    let best = -1;
    for (const c of cands) {
      if (!c) continue;
      if (c === want) best = Math.max(best, 100);
      else if (c.includes(want) || want.includes(c)) {
        const ratio = Math.min(c.length, want.length) / Math.max(c.length, want.length);
        if (ratio >= 0.55) best = Math.max(best, Math.round(ratio * 80));
      }
    }
    if (best < 0) return -1;
    return best + (it.type === 'series' ? 15 : 0);
  };
  let bestItem: Item | null = null;
  let bestScore = -1;
  for (const it of items) {
    const s = score(it);
    if (s > bestScore) { bestScore = s; bestItem = it; }
  }
  return bestItem;
}
